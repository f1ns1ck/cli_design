import { createHash } from "node:crypto";
import { readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { MAX_PROJECT_BYTES, project, type Project } from "../contracts";
import { absent, atomicWrite, directory, info, regular } from "./local-files";

const KEEP = 20;
export const MAX_SNAPSHOT_BYTES = 4800000;
const snapshotId = /^[a-f0-9]{20}$/;
const manifestId = /^manifest-(?:0|[1-9]\d{0,15})-[a-f0-9]{20}$/;
export const recoveryId = z.union([
  z.string().regex(manifestId),
  z.string().regex(snapshotId),
]);
const digest = (raw: string | Buffer) =>
  createHash("sha256").update(raw).digest("hex").slice(0, 20);
type Kind = "manifest" | "snapshot";
type Files = Record<string, string>;

export function serialize(data: Project) {
  const text = JSON.stringify(data, null, 2) + "\n";
  if (Buffer.byteLength(text) > MAX_PROJECT_BYTES)
    throw Error("PROJECT_TOO_LARGE: 4 MiB");
  return text;
}

async function folder(root: string, kind: Kind, create: boolean) {
  return directory(
    join(root, kind === "manifest" ? ".recovery" : ".editor"),
    create,
  );
}

// The editor uses the same content-addressed format for explicit snapshots
// and undo records containing only the files touched by one edit.
const snapshot = z.strictObject({
  data: project,
  files: z.record(z.string(), z.string()),
});
function validateFiles(files: Files) {
  const seen = new Set<string>();
  for (const [file, text] of Object.entries(files)) {
    const lower = file.toLowerCase();
    if (
      !/^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:tsx?|css)$/.test(file) ||
      /(?:^|\/)(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|\/|$)/i.test(file) ||
      seen.size >= 40 * 48 ||
      seen.has(lower) ||
      Buffer.byteLength(text) > 440000
    )
      throw Error("INVALID_SNAPSHOT");
    seen.add(lower);
  }
}

async function load(dir: string, projectId: string, id: string) {
  const kind: Kind = manifestId.test(id) ? "manifest" : "snapshot";
  const path = join(dir, id + ".json");
  const { mtime } = await regular(
    path,
    kind === "manifest" ? MAX_PROJECT_BYTES : MAX_SNAPSHOT_BYTES,
  );
  const bytes = await readFile(path);
  const checksum = digest(bytes);
  if (!id.endsWith(checksum)) throw Error("INVALID_RECOVERY");
  const raw = bytes.toString("utf8");
  const { data, files } =
    kind === "manifest"
      ? { data: project.parse(JSON.parse(raw)), files: {} as Files }
      : snapshot.parse(JSON.parse(raw));
  if (
    data.id !== projectId ||
    (kind === "manifest" && id !== `manifest-${data.revision}-${checksum}`)
  )
    throw Error("INVALID_RECOVERY");
  validateFiles(files);
  serialize(data);
  const item = {
    id,
    kind,
    revision: data.revision,
    createdAt: mtime.toISOString(),
    fileCount: Object.keys(files).length,
  };
  return { item, data, files };
}

export async function readCheckpoint(
  root: string,
  projectId: string,
  id: string,
) {
  recoveryId.parse(id);
  const kind = manifestId.test(id) ? "manifest" : "snapshot";
  return load(await folder(root, kind, false), projectId, id);
}

async function ids(dir: string, kind: Kind) {
  const pattern = kind === "manifest" ? manifestId : snapshotId;
  return (await readdir(dir))
    .filter((name) => name.endsWith(".json") && pattern.test(name.slice(0, -5)))
    .map((name) => name.slice(0, -5));
}

type Item = Awaited<ReturnType<typeof load>>["item"];
const newest = (a: Item, b: Item) =>
  b.createdAt.localeCompare(a.createdAt) || b.revision - a.revision;

// Read one bounded file at a time. Never retain an entire history of source
// strings in memory, and never let a single bad file hide the remaining ones.
async function* valid(dir: string, projectId: string, names: string[]) {
  for (const id of names) {
    try {
      yield await load(dir, projectId, id);
    } catch {
      // Corrupt, foreign, linked or concurrently rotated checkpoint.
    }
  }
}

export async function history(root: string, projectId: string) {
  const items: Item[] = [];
  let latest: Project | undefined;
  let newestDate = "";
  for (const kind of ["manifest", "snapshot"] as const) {
    const dir = await folder(root, kind, false).catch((e) => {
      if (!absent(e) && !(kind === "snapshot" && latest)) throw e;
    });
    if (!dir) continue;
    const group: Item[] = [];
    for await (const { item, data } of valid(
      dir,
      projectId,
      await ids(dir, kind),
    )) {
      group.push(item);
      if (
        !latest ||
        data.revision > latest.revision ||
        (data.revision === latest.revision && item.createdAt > newestDate)
      ) {
        latest = data;
        newestDate = item.createdAt;
      }
    }
    items.push(...group.sort(newest).slice(0, KEEP));
  }
  return { items: items.sort(newest), latest };
}

export async function preserveDamaged(root: string, raw: Buffer) {
  const dir = await folder(root, "manifest", true);
  const path = join(dir, `damaged-${digest(raw)}.json`);
  if (!(await info(path))) return atomicWrite(path, raw);
  await regular(path, MAX_PROJECT_BYTES);
  if (!(await readFile(path)).equals(raw)) throw Error("INVALID_RECOVERY");
}

// Cache only the metadata used to decide which files to keep during rotation.
// Opening, restoring and deleting a record always verify the actual contents.
const recent = new Map<string, Item>();
async function prune(
  dir: string,
  projectId: string,
  kind: Kind,
  keepId: string,
) {
  const names = await ids(dir, kind);
  if (names.length <= KEEP) return;
  const items: Item[] = [];
  for (const id of names) {
    if (id === keepId) continue;
    try {
      const path = join(dir, id + ".json");
      const { ino, ctimeMs, mtimeMs, size } = await regular(
        path,
        MAX_SNAPSHOT_BYTES,
      );
      const key = JSON.stringify([
        path,
        projectId,
        ino,
        ctimeMs,
        mtimeMs,
        size,
      ]);
      let item = recent.get(key);
      if (!item) {
        item = (await load(dir, projectId, id)).item;
        if (recent.size >= 128) recent.delete(recent.keys().next().value!);
        recent.set(key, item);
      }
      items.push(item);
    } catch {
      // Only count valid files for this project toward the limit.
    }
  }
  const expired = items
    .sort(newest)
    .slice(KEEP - 1)
    .map(({ id }) => id);
  for await (const { item } of valid(dir, projectId, expired))
    await unlink(join(dir, item.id + ".json")).catch(() => {});
}

export async function checkpoint(root: string, data: Project, files?: Files) {
  const kind = files ? "snapshot" : "manifest";
  if (files) validateFiles(files);
  let raw = files ? JSON.stringify({ data, files }) : serialize(data);
  if (Buffer.byteLength(raw) > MAX_SNAPSHOT_BYTES)
    throw Error("SNAPSHOT_TOO_LARGE");
  const dir = await folder(root, kind, true);
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = files ? digest(raw) : `manifest-${data.revision}-${digest(raw)}`;
    const path = join(dir, id + ".json");
    if (!(await info(path))) {
      await atomicWrite(path, raw);
      await prune(dir, data.id, kind, id);
      return id;
    }
    await regular(path, MAX_SNAPSHOT_BYTES);
    if ((await readFile(path, "utf8")) === raw) return id;
    if (files) break;
    // A corrupt copy must not prevent a healthy primary from being saved.
    // Compact JSON gets a different content ID and leaves the bad copy intact.
    raw = JSON.stringify(data);
  }
  throw Error("INVALID_RECOVERY");
}
