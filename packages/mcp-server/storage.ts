import {
  constants,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { isUtf8 } from "node:buffer";
import { dirname, isAbsolute, join } from "node:path";
import {
  MAX_PROJECT_BYTES,
  identifier,
  initial,
  project,
  type Project,
  type ProjectSummary,
} from "../contracts";
import { checkpoint, history, preserveDamaged, serialize } from "./checkpoints";
import {
  absent,
  atomicWrite,
  directory,
  info,
  withLock,
  type Rollback,
} from "./local-files";

type Loaded = { data: Project; raw?: Buffer; damaged?: boolean };

async function projectsRoot(root: string, create: boolean) {
  if (!isAbsolute(root) || (await realpath(root)) !== root)
    throw Error("INVALID_WORKSPACE");
  const canvas = await directory(join(root, ".design-canvas"), create);
  return directory(join(canvas, "projects"), create);
}

// Copy detached pages and whole design sets too. Keep editor state, generated
// files and lock files out of the new project, including nested caches.
async function copyFiles(source: string, target: string) {
  let bytes = 0,
    entries = 0;
  async function copy(relative: string, depth: number) {
    const from = join(source, relative),
      to = join(target, relative);
    const stat = depth === 0 ? await info(from) : await lstat(from);
    if (!stat) return;
    if (++entries > 4096 || depth > 32) throw Error("TOO_MANY_FILES");
    if (stat.isSymbolicLink() || (await realpath(from)) !== from)
      throw Error("INVALID_PATH");
    if (
      depth === 0 &&
      (relative === "DESIGN.md" ? !stat.isFile() : !stat.isDirectory())
    )
      throw Error("INVALID_PATH");
    if (stat.isDirectory()) {
      await mkdir(to);
      for (const name of await readdir(from)) {
        if (
          name.startsWith(".") ||
          /\.(tmp|lock)$/i.test(name) ||
          (relative !== join("src", "sets") &&
            /^(node_modules|cache|history|snapshots|dist|build)$/i.test(name))
        )
          continue;
        await copy(join(relative, name), depth + 1);
      }
      return;
    }
    if (!stat.isFile() || stat.nlink !== 1) throw Error("INVALID_FILE");
    bytes += stat.size;
    if (
      bytes > 64 * 1024 * 1024 ||
      (relative === "DESIGN.md" && stat.size > 200000) ||
      (/\.(tsx?|css)$/i.test(relative) && stat.size > 440000)
    )
      throw Error("SOURCE_TOO_LARGE");
    await copyFile(from, to, constants.COPYFILE_EXCL);
  }
  for (const path of ["src", "assets", "DESIGN.md"]) await copy(path, 0);
}

export class Store {
  constructor(
    private root: string,
    readonly id = "nexus",
  ) {
    identifier.parse(id);
    if (!isAbsolute(root)) throw Error("INVALID_WORKSPACE");
  }
  static async list(root: string): Promise<ProjectSummary[]> {
    const projects: ProjectSummary[] = [];
    const parent = await projectsRoot(root, false).catch((e) => {
      if (!absent(e)) throw e;
    });
    if (!parent) return projects;
    for (const id of (await readdir(parent)).sort()) {
      if (!identifier.safeParse(id).success) continue;
      try {
        const store = new Store(root, id);
        const {
          data: { name, brief, revision, layout },
        } = await store.load(await store.manifest(parent, false));
        projects.push({
          id,
          name: name ?? id,
          brief,
          revision,
          boardCount: layout.boards.length,
          boards: layout.boards,
        });
      } catch {
        // One missing, corrupt or unsafe manifest must not hide other projects.
      }
    }
    return projects;
  }
  private async manifest(parent: string, create: boolean) {
    const dir = await directory(join(parent, this.id), create);
    const path = join(dir, "project.json");
    const stat = await info(path);
    if (
      stat &&
      (!stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        stat.size > MAX_PROJECT_BYTES ||
        (await realpath(path)) !== path)
    )
      throw Error("INVALID_PROJECT");
    return path;
  }
  async path(create = true) {
    try {
      return await this.manifest(await projectsRoot(this.root, create), create);
    } catch (e) {
      if (absent(e) && !create) throw Error("NOT_FOUND");
      throw e;
    }
  }
  private async load(path: string, allowInitial = false): Promise<Loaded> {
    const raw = await readFile(path).catch((e) => {
      if (!absent(e)) throw e;
      return undefined;
    });
    if (raw && isUtf8(raw)) {
      let value;
      try {
        value = JSON.parse(raw.toString("utf8"));
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
      }
      // Never replace another project or downgrade a newer schema.
      if (
        (typeof value?.id === "string" && value.id !== this.id) ||
        (typeof value?.schemaVersion === "number" && value.schemaVersion > 1)
      )
        throw Error("INVALID_PROJECT");
      const parsed = project.safeParse(value);
      if (parsed.success) return { data: parsed.data, raw };
    }
    // Opening a project is read-only. Preserve damaged bytes on the next
    // successful write, and never apply snapshot sources without confirmation.
    const { latest } = await history(dirname(path), this.id);
    if (latest) return { data: latest, raw, damaged: !!raw };
    if (raw) throw Error("INVALID_PROJECT");
    if (allowInitial && this.id === "nexus")
      return { data: structuredClone(initial) };
    throw Error("NOT_FOUND");
  }
  async read(): Promise<Project> {
    const path = await this.path(this.id === "nexus");
    return (await this.load(path, true)).data;
  }
  private async locked(
    expected: number,
    create: boolean,
    run: (current: Loaded, path: string) => Promise<Project>,
  ) {
    const path = await this.path(create || this.id === "nexus");
    return withLock(path + ".lock", async () => {
      if (
        create &&
        ((await info(path)) || (await history(dirname(path), this.id)).latest)
      )
        throw Error("CONFLICT: exists");
      const current = create
        ? { data: { ...initial, id: this.id } }
        : await this.load(await this.path(false), true);
      if (current.data.revision !== expected)
        throw Error("CONFLICT: revision " + current.data.revision);
      return run(current, path);
    });
  }
  async update(
    expected: number,
    patch: Partial<Pick<Project, "name" | "brief" | "layout">>,
    create = false,
    beforeCommit?: (data: Project) => Promise<void | Rollback>,
  ) {
    return this.locked(
      expected,
      create,
      async ({ data, raw, damaged }, path) => {
        const next = project.parse({
          ...data,
          ...patch,
          revision: expected + 1,
        });
        const text = serialize(next),
          root = dirname(path);
        if (raw || data.revision > 0) await checkpoint(root, data);
        await atomicWrite(path, text, async () => {
          if (damaged && raw) await preserveDamaged(root, raw);
          const rollback = await beforeCommit?.(data);
          try {
            // External edits are not covered by the MCP writer lock.
            await this.path(false);
            const current = await readFile(path).catch((e) => {
              if (!absent(e)) throw e;
              return undefined;
            });
            if (raw ? !current?.equals(raw) : current)
              throw Error("CONFLICT: manifest changed");
          } catch (e) {
            await rollback?.();
            throw e;
          }
          return rollback;
        });
        // The rename is the commit point. Never publish an uncommitted revision
        // as a recovery candidate or report a committed source edit as failed.
        await checkpoint(root, next).catch(() => {});
        return next;
      },
    );
  }
  async duplicate(expected: number, newProjectId: string, name: string) {
    return this.locked(expected, false, async ({ data }, path) => {
      const next = project.parse({
        ...data,
        id: newProjectId,
        name,
        revision: 1,
      });
      const serialized = serialize(next);
      const source = dirname(path),
        parent = dirname(source),
        target = join(parent, next.id);
      if (await info(target)) throw Error("CONFLICT: exists");
      // Publish a complete directory in one rename. Competing creators leave a
      // lock or manifest in the destination, so it cannot be replaced.
      const stage = await mkdtemp(join(parent, ".duplicate-"));
      try {
        await copyFiles(source, stage);
        await atomicWrite(join(stage, "project.json"), serialized);
        await checkpoint(stage, next);
        if (await info(target)) throw Error("CONFLICT: exists");
        await rename(stage, target).catch(async (e) => {
          if (await info(target)) throw Error("CONFLICT: exists");
          throw e;
        });
        return next;
      } catch (e) {
        await rm(stage, { recursive: true, force: true });
        throw e;
      }
    });
  }
}
