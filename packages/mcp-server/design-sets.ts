import { lstat, mkdir, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Layout, Project } from "../contracts";
import { source, type Previews } from "../preview-runtime/compiler";
import { digest } from "../preview-runtime/markup";
import type { Store } from "./storage";

type Boards = Layout["boards"];
type DesignSet = { prefix: string; boards: Boards; files: Map<string, string> };
export const filePath =
  /^(?:[A-Za-z0-9_-]{1,60}\/){0,6}[A-Za-z0-9_-]{1,60}\.(?:tsx?|css)$/;
export const scope = (path: string) =>
  path.match(/^src\/sets\/[^/]+\//)?.[0] ?? "src/";
export const rightOf = (boards: Boards) =>
  Math.max(0, ...boards.map((b) => b.x + b.w + 120));

export function selectedScope(data: Project, artboardId: string) {
  const entry = data.layout.boards.find((b) => b.id === artboardId)?.entry;
  if (!entry) throw Error("NOT_FOUND");
  return scope(entry);
}

async function checkBuild(
  previews: Previews,
  root: string,
  data: Project,
  boards: Boards,
) {
  const built = await previews.state(root, {
    ...data,
    layout: { ...data.layout, boards },
  });
  const broken = built.previews.find((p) => p.error);
  if (broken) throw Error(broken.error);
}

// Snapshot the compiler's dependency closure once, including shared components
// and styles. Other sets and detached files are never inputs to a copy.
export async function readSet(
  previews: Previews,
  root: string,
  data: Project,
  prefix: string,
): Promise<DesignSet> {
  const boards = data.layout.boards.filter(
    (b) => b.entry && scope(b.entry) === prefix,
  );
  await checkBuild(previews, root, data, boards);
  const files = new Map<string, string>();
  for (const entry of new Set(boards.map((b) => b.entry!))) {
    for (const [path, sum] of previews.dependencies(root, entry)) {
      const key = path.slice(prefix.length);
      if (!path.startsWith(prefix) || !filePath.test(key))
        throw Error("STALE_SELECTION");
      if (files.has(key)) continue;
      const code = await source(root, path);
      if (digest(code) !== sum) throw Error("STALE_SELECTION");
      files.set(key, code);
    }
  }
  return { prefix, boards, files };
}

export function copyBoards(
  base: DesignSet,
  id: string,
  right: number,
  direction?: string,
) {
  const prefix = `src/sets/${id}/`;
  const ids = new Map(base.boards.map((b, i) => [b.id, id + "-" + i]));
  const left = Math.min(...base.boards.map((b) => b.x));
  const boards = base.boards.map((b) => {
    const label = b.name ?? b.id;
    const board = {
      ...b,
      id: ids.get(b.id)!,
      name: (direction
        ? direction + " · " + label
        : label + " · " + id.slice(-4)
      ).slice(0, 64),
      entry: prefix + b.entry!.slice(base.prefix.length),
      x: right + b.x - left,
    };
    // An explicit frame background overrides the page CSS in the preview.
    if (direction) delete board.background;
    return board;
  });
  return { prefix, boards, ids };
}

async function ensure(path: string) {
  const created = await mkdir(path).then(
    () => true,
    (e) => {
      if (e.code !== "EEXIST") throw e;
      return false;
    },
  );
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (await realpath(path)) !== path
  )
    throw Error("INVALID_PATH");
  return created;
}

// Store.update holds the project lock until every new entry builds and the
// manifest is renamed. Only directories created by this request can be removed.
export async function publishSets(
  store: Store,
  previews: Previews,
  root: string,
  data: Project,
  sets: DesignSet[],
) {
  const boards = sets.flatMap((set) => set.boards);
  if (!boards.length)
    throw Error("Нужен src/App.tsx или src/pages/Name.tsx с default export");
  if (boards.length + data.layout.boards.length > 40)
    throw Error("Не более 40 рамок");
  for (const { files } of sets) {
    let bytes = 0;
    for (const text of files.values()) {
      const size = Buffer.byteLength(text);
      bytes += size;
      if (size > 440000 || bytes > 3000000) throw Error("SOURCE_TOO_LARGE");
    }
  }
  const layout = { ...data.layout, boards: [...data.layout.boards, ...boards] };
  const parent = join(root, "src", "sets");
  const state = await store.update(
    data.revision,
    { layout },
    false,
    async (current) => {
      const parents: string[] = [],
        created: string[] = [];
      const rollback = async () => {
        for (const dir of created)
          if ((await realpath(dir).catch(() => null)) === dir)
            await rm(dir, { recursive: true, force: true, maxRetries: 3 });
        for (const path of parents.reverse()) await rmdir(path).catch(() => {}); // Leave nonempty parent directories alone.
      };
      try {
        for (const path of [join(root, "src"), parent])
          if (await ensure(path)) parents.push(path);
        for (const { prefix, files } of sets) {
          const dir = join(root, prefix.slice(0, -1));
          if (dirname(dir) !== parent) throw Error("INVALID_PATH");
          await mkdir(dir);
          created.push(dir);
          for (const [file, text] of files) {
            const path = join(dir, file);
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, text, { flag: "wx" });
          }
        }
        await checkBuild(previews, root, current, boards);
        return rollback;
      } catch (e) {
        await rollback();
        throw e;
      }
    },
  );
  return { revision: state.revision, boards };
}
