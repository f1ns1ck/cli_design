import { afterEach, beforeEach, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { execFileSync, spawnSync } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { initial } from "../packages/contracts";
import { registerEditor, save } from "../packages/mcp-server/editor";
import { registerRecovery } from "../packages/mcp-server/recovery";
import { Store } from "../packages/mcp-server/storage";
import { Previews } from "../packages/preview-runtime/compiler";
import { digest } from "../packages/preview-runtime/markup";

let root: string,
  dir: string,
  manifest: string,
  editor: string,
  recovery: string;
let store: Store, client: Client;
const projectId = "example";
const page = "src/pages/Home.tsx";
type Item = {
  id: string;
  kind: string;
  revision: number;
  createdAt: string;
  fileCount: number;
};

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "Canvas recovery ")));
  store = new Store(root, projectId);
  manifest = await store.path();
  dir = dirname(manifest);
  editor = join(dir, ".editor");
  recovery = join(dir, ".recovery");
  const server = new McpServer({ name: "recovery", version: "test" });
  registerRecovery(server, root);
  registerEditor(server, (id) => new Store(root, id), new Previews(build));
  client = new Client({ name: "test", version: "test" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
});
afterEach(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
});

async function list() {
  const result = await client.callTool({
    name: "canvas_list_recovery",
    arguments: { projectId },
  });
  expect(result.isError).toBeFalsy();
  return (result.structuredContent as { items: Item[] }).items;
}
const restore = (id: string, expectedRevision: number) =>
  client.callTool({
    name: "canvas_restore_recovery",
    arguments: { projectId, id, expectedRevision },
  });

it("rotates 20 manifests, restores the selected metadata at a new revision and retains displaced data", async () => {
  expect(await list()).toEqual([]);
  expect(await readdir(dir)).toEqual([]);
  await store.update(0, { name: "First" }, true);
  const original = join(recovery, "manifest-77-aaaaaaaaaaaaaaaaaaaa.json");
  await writeFile(original, "unrelated");
  await mkdir(editor);
  await writeFile(join(editor, "selection.json"), "kept");
  await writeFile(join(dir, "DESIGN.md"), "kept");
  for (let i = 1; i < 23; i++)
    await store.update(i, { name: `Version ${i + 1}` });
  const items = await list();
  expect(items.map((i) => i.revision)).toEqual(
    Array.from({ length: 20 }, (_, i) => 23 - i),
  );
  expect(await readdir(recovery)).toHaveLength(21);
  expect(new Date(items[0].createdAt).toISOString()).toBe(items[0].createdAt);
  expect(items[0]).toMatchObject({ kind: "manifest", fileCount: 0 });
  expect((await restore(items[19].id, 22)).isError).toBe(true);
  expect((await restore(items[19].id, 23)).structuredContent).toMatchObject({
    revision: 24,
    fileCount: 0,
  });
  expect((await store.read()).name).toBe("Version 4");
  expect((await list()).some((i) => i.id === items[0].id)).toBe(true);
  expect(await readFile(original, "utf8")).toBe("unrelated");
  expect(await readFile(join(editor, "selection.json"), "utf8")).toBe("kept");
  expect(await readFile(join(dir, "DESIGN.md"), "utf8")).toBe("kept");
});

it("opens damaged and missing manifests from verified history without overwriting on read or create", async () => {
  const first = await store.update(0, { name: "First" }, true);
  const second = await store.update(1, { name: "Second" });
  const [current, prior] = await list();
  const damaged = Buffer.from([0xff, 0, 0x7b]);
  await writeFile(manifest, damaged);
  expect(await new Store(root, projectId).read()).toEqual(second);
  expect(await Store.list(root)).toMatchObject([
    { id: projectId, revision: 2 },
  ]);
  expect(await readFile(manifest)).toEqual(damaged);
  await writeFile(join(recovery, current.id + ".json"), JSON.stringify(first));
  expect(await store.read()).toEqual(first);
  expect(await list()).toEqual([prior]);
  expect((await restore(current.id, 1)).isError).toBe(true);
  expect((await restore(prior.id, 1)).structuredContent).toMatchObject({
    revision: 2,
  });
  const saved = (await readdir(recovery)).find((name) =>
    name.startsWith("damaged-"),
  );
  expect(await readFile(join(recovery, saved!))).toEqual(damaged);
  const repaired = await store.read();
  expect(repaired).toEqual({ ...first, revision: 2 });
  await rm(manifest);
  await expect(store.update(0, {}, true)).rejects.toThrow("CONFLICT");
  expect(await store.read()).toEqual(repaired);
  expect((await store.update(2, {})).revision).toBe(3);
  const duplicate = await store.duplicate(3, "copy", "Copy");
  const copy = new Store(root, "copy");
  await rm(await copy.path());
  expect(await copy.read()).toEqual(duplicate);
});

it("recovers a previous edit using an editor preimage and produces an undo ID usable by canvas_restore", async () => {
  const data = await store.update(0, {}, true);
  const file = join(dir, page),
    detached = join(dir, "src/Detached.tsx");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "before");
  await writeFile(detached, "other");
  let undo = "";
  await expect(
    store.update(1, { name: "Uncommitted" }, false, async (current) => {
      undo = await save(dir, current, { [page]: "before" });
      await writeFile(file, "interrupted");
      throw Error("interrupted");
    }),
  ).rejects.toThrow("interrupted");
  expect(await store.read()).toEqual(data);
  expect(
    (await list()).map(({ kind, revision, fileCount }) => [
      kind,
      revision,
      fileCount,
    ]),
  ).toContainEqual(["snapshot", 1, 1]);
  expect((await list()).some((i) => i.revision === 2)).toBe(false);
  expect((await restore(undo, 0)).isError).toBe(true);
  expect(await readFile(file, "utf8")).toBe("interrupted");
  const result = await restore(undo, 1);
  expect(result.structuredContent).toMatchObject({
    revision: 2,
    fileCount: 1,
    recreatedCount: 0,
  });
  expect(await readFile(file, "utf8")).toBe("before");
  const redo = await client.callTool({
    name: "canvas_restore",
    arguments: {
      projectId,
      expectedRevision: 2,
      snapshotId: (result.structuredContent as { undo: string }).undo,
    },
  });
  expect(redo.structuredContent).toMatchObject({ revision: 3 });
  expect(await readFile(file, "utf8")).toBe("interrupted");
  expect(await readFile(detached, "utf8")).toBe("other");
});

it("can reopen from a legacy snapshot alone, and writes its source files only after explicit restore", async () => {
  const data = { ...initial, id: projectId, revision: 9 };
  const id = await save(dir, data, {
    [page]: "restored",
    "src/theme.css": "old",
  });
  await mkdir(join(dir, "src"));
  await writeFile(join(dir, "src/theme.css"), "new");
  expect(await store.read()).toEqual(data);
  expect(await readFile(join(dir, "src/theme.css"), "utf8")).toBe("new");
  await expect(readFile(join(dir, page))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect((await restore(id, 9)).structuredContent).toMatchObject({
    revision: 10,
    fileCount: 2,
    recreatedCount: 1,
  });
  expect(await readFile(join(dir, page), "utf8")).toBe("restored");
  expect(await readFile(join(dir, "src/theme.css"), "utf8")).toBe("old");
  expect(await store.read()).toEqual({ ...data, revision: 10 });
});

it("recovers an editor write when the process exits inside beforeCommit with the lock and staged manifest still on disk", async () => {
  const data = await store.update(0, { name: "Committed" }, true);
  const file = join(dir, page);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "original");
  const child = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { Store } from "./packages/mcp-server/storage";
        import { save, atomic } from "./packages/mcp-server/editor";
        import { readFile } from "node:fs/promises";
        import { join, dirname } from "node:path";
        const store = new Store(process.argv[2], "example");
        store.update(1, { name: "Uncommitted" }, false, async current => {
          const root = dirname(await store.path());
          const page = "src/pages/Home.tsx", path = join(root, page);
          await save(root, current, { [page]: await readFile(path, "utf8") });
          await atomic(path, "changed");
          process.exit(42);
        });`,
    },
    bundle: true,
    write: false,
    platform: "node",
    packages: "external",
  });
  const exited = spawnSync(process.execPath, ["-", root], {
    input: child.outputFiles[0].text,
    encoding: "utf8",
  });
  expect(exited.status, exited.stderr).toBe(42);
  expect(await readFile(manifest + ".lock", "utf8")).toBe(String(exited.pid));
  expect(await store.read()).toEqual(data);
  const items = await list();
  expect(items.every((i) => i.revision === 1)).toBe(true);
  expect(await readFile(file, "utf8")).toBe("changed");
  expect(
    (await restore(items.find((i) => i.kind === "snapshot")!.id, 1))
      .structuredContent,
  ).toMatchObject({ revision: 2 });
  expect(await readFile(file, "utf8")).toBe("original");
  await expect(readFile(manifest + ".lock")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("keeps a healthy project writable after backup corruption and preserves the corrupt copy", async () => {
  const data = await store.update(0, {}, true);
  const bad = join(recovery, (await list())[0].id + ".json");
  await writeFile(bad, "truncated");
  await store.update(1, { name: "After damage" });
  expect(await readFile(bad, "utf8")).toBe("truncated");
  const prior = (await list()).find(({ revision }) => revision === 1)!;
  expect((await restore(prior.id, 2)).structuredContent).toMatchObject({
    revision: 3,
  });
  expect(await store.read()).toEqual({ ...data, revision: 3 });
});

it("rotates redo snapshots separately without touching unrelated files that resemble snapshot IDs", async () => {
  const data = await store.update(0, {}, true);
  const file = join(dir, page);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "original");
  const id = await save(dir, data, { [page]: "recovered" });
  for (let n = 1; n < 20; n++)
    await save(dir, data, { [page]: `revision ${n}` });
  const foreign = join(editor, "aaaaaaaaaaaaaaaaaaaa.json");
  await writeFile(foreign, "unrelated");
  expect((await restore(id, 1)).structuredContent).toMatchObject({
    revision: 2,
  });
  expect(await readFile(foreign, "utf8")).toBe("unrelated");
  expect((await list()).filter((i) => i.kind === "snapshot")).toHaveLength(20);
  expect(await readdir(editor)).toHaveLength(21);
});

it("preserves external changes at commit time, rolls back staged changes and cleans up its temps", async () => {
  const data = await store.update(0, {}, true);
  const file = join(dir, "synthetic");
  const external = { ...data, name: "External" };
  await expect(
    store.update(1, { name: "Mine" }, false, async () => {
      await writeFile(file, "staged");
      await writeFile(manifest, JSON.stringify(external));
      return () => rm(file);
    }),
  ).rejects.toThrow("CONFLICT");
  expect(await store.read()).toEqual(external);
  expect((await readdir(dir)).sort()).toEqual([".recovery", "project.json"]);
  expect(await list()).toHaveLength(1);
});

it("only reaps a confirmed exited owner, even when multiple writers encounter the abandoned lock", async () => {
  const lock = manifest + ".lock";
  await store.update(0, {}, true);
  for (const text of [String(process.pid), "", "0", "1x", "-1", "4294967297"]) {
    await writeFile(lock, text);
    await expect(store.update(1, {})).rejects.toThrow("CONFLICT: busy");
    expect(await readFile(lock, "utf8")).toBe(text);
  }
  execFileSync(process.execPath, [
    "-e",
    `require('node:fs').writeFileSync(process.argv[1],String(process.pid))`,
    lock,
  ]);
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, () => store.update(1, {})),
  );
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect((await store.read()).revision).toBe(2);
  expect((await readdir(dir)).sort()).toEqual([".recovery", "project.json"]);
});

it("rejects foreign, oversized, tampered or unsafe checkpoint records and preflights every source", async () => {
  const data = await store.update(0, {}, true);
  const file = join(dir, page);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "intact");
  const outside = join(root, "outside");
  await writeFile(outside, "kept");
  await link(outside, join(dir, "src/theme.css"));
  const invalid = [
    await save(dir, { ...data, id: "other" }, {}),
    await save(dir, data, { "src/../project.json": "bad" }),
    await save(dir, data, { [page]: "ж".repeat(220001) }),
    "00000000000000000000",
  ];
  await writeFile(
    join(editor, invalid[3] + ".json"),
    JSON.stringify({ data, files: {} }),
  );
  const raw = JSON.stringify({ data, files: { [page]: "changed" } });
  await writeFile(join(root, "external.json"), raw);
  await link(join(root, "external.json"), join(editor, digest(raw) + ".json"));
  for (const id of [
    ...invalid,
    digest(raw),
    "../../other",
    "manifest-0-11111111111111111111",
  ])
    expect((await restore(id, 1)).isError).toBe(true);
  expect((await list()).map((i) => i.kind)).toEqual(["manifest"]);
  const id = await save(dir, data, { [page]: "new", "src/theme.css": "bad" });
  expect((await restore(id, 1)).isError).toBe(true);
  expect(await readFile(file, "utf8")).toBe("intact");
  expect(await readFile(outside, "utf8")).toBe("kept");
  expect(await store.read()).toEqual(data);
});

it("fails closed on linked recovery directories, foreign project manifests and future schemas", async () => {
  const data = await store.update(0, {}, true);
  for (const wrong of [
    { ...data, id: "other" },
    { ...data, schemaVersion: 2 },
  ]) {
    await writeFile(manifest, JSON.stringify(wrong));
    await expect(store.update(1, {})).rejects.toThrow("INVALID_PROJECT");
    expect(JSON.parse(await readFile(manifest, "utf8"))).toEqual(wrong);
  }
  await writeFile(manifest, JSON.stringify(data));
  await rm(recovery, { recursive: true });
  const outside = join(root, "outside");
  await mkdir(outside);
  await symlink(outside, recovery, "junction");
  await expect(store.update(1, {})).rejects.toThrow("INVALID_DIRECTORY");
  expect(await readdir(outside)).toEqual([]);
  expect(await store.read()).toEqual(data);
});
