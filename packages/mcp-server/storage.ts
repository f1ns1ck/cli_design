import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import {
  MAX_PROJECT_BYTES,
  identifier,
  initial,
  project,
  type Project,
} from "../contracts";

const absent = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

export class Store {
  constructor(
    private root: string,
    readonly id = "nexus",
  ) {
    identifier.parse(id);
    if (!isAbsolute(root)) throw Error("INVALID_WORKSPACE");
  }
  async path() {
    let dir = this.root;
    if ((await realpath(dir)) !== dir) throw Error("INVALID_WORKSPACE");
    for (const segment of [".design-canvas", "projects", this.id]) {
      dir = join(dir, segment);
      await mkdir(dir).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
      const stat = await lstat(dir);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (await realpath(dir)) !== dir
      )
        throw Error("INVALID_DIRECTORY");
    }
    const path = join(dir, "project.json");
    const info = await lstat(path).catch((e) => {
      if (!absent(e)) throw e;
    });
    if (
      info &&
      (!info.isFile() ||
        info.isSymbolicLink() ||
        info.nlink !== 1 ||
        info.size > MAX_PROJECT_BYTES ||
        (await realpath(path)) !== path)
    )
      throw Error("INVALID_PROJECT");
    return path;
  }
  async read(): Promise<Project> {
    const path = await this.path();
    try {
      const data = project.parse(JSON.parse(await readFile(path, "utf8")));
      if (data.id !== this.id) throw Error("INVALID_PROJECT");
      return data;
    } catch (e) {
      if (absent(e) && this.id === "nexus") return structuredClone(initial);
      if (absent(e)) throw Error("NOT_FOUND");
      throw e;
    }
  }
  async update(
    expected: number,
    patch: Partial<Pick<Project, "brief" | "layout">>,
    create = false,
    beforeCommit?: (data: Project) => Promise<void>,
  ) {
    const path = await this.path();
    const lock = path + ".lock";
    const tmp = path + "." + randomUUID() + ".tmp";
    await writeFile(lock, String(process.pid), { flag: "wx" }).catch(() => {
      throw Error("CONFLICT: busy");
    });
    try {
      if (
        create &&
        (await lstat(path).catch((e) => {
          if (!absent(e)) throw e;
        }))
      )
        throw Error("CONFLICT: exists");
      const data = create ? { ...initial, id: this.id } : await this.read();
      if (data.revision !== expected)
        throw Error("CONFLICT: revision " + data.revision);
      const next = project.parse({ ...data, ...patch, revision: expected + 1 });
      const serialized = JSON.stringify(next, null, 2) + "\n";
      if (Buffer.byteLength(serialized) > MAX_PROJECT_BYTES)
        throw Error("PROJECT_TOO_LARGE: 4 MiB");
      await writeFile(tmp, serialized, {
        flag: "wx",
      });
      await beforeCommit?.(data);
      await rename(tmp, path);
      return next;
    } finally {
      await rm(lock, { force: true });
      await rm(tmp, { force: true });
    }
  }
}
