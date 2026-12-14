import { randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import { dirname } from "node:path";

export const absent = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

export async function info(path: string) {
  return lstat(path).catch((e) => {
    if (!absent(e)) throw e;
  });
}

export async function directory(path: string, create: boolean) {
  if (create)
    await mkdir(path).catch((e) => {
      if (e.code !== "EEXIST") throw e;
    });
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (await realpath(path)) !== path
  )
    throw Error("INVALID_DIRECTORY");
  return path;
}

export async function regular(path: string, limit: number) {
  const stat = await lstat(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > limit ||
    (await realpath(path)) !== path
  )
    throw Error("INVALID_FILE");
  return stat;
}

export type Rollback = () => Promise<void>;

// Flush a complete sibling first. The optional callback can stage source changes
// under the project lock and supply compensation if manifest publication fails.
export async function atomicWrite(
  path: string,
  contents: string | Buffer,
  beforePublish?: () => Promise<void | Rollback>,
  exclusive = false,
) {
  const tmp = path + "." + randomUUID() + ".tmp";
  const file = await open(tmp, "wx");
  try {
    try {
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    const rollback = await beforePublish?.();
    try {
      if (exclusive) await link(tmp, path);
      else await rename(tmp, path);
    } catch (e) {
      await rollback?.();
      throw e;
    }
  } finally {
    // Never fail a published commit because of cleanup.
    await unlink(tmp).catch(() => {});
  }
  if (process.platform !== "win32") {
    const parent = await open(dirname(path), "r").catch(() => undefined);
    if (parent) {
      await parent.sync().catch(() => {});
      await parent.close().catch(() => {});
    }
  }
}

async function deadOwner(lock: string) {
  try {
    await regular(lock, 32);
    const text = (await readFile(lock, "utf8")).trim();
    if (!/^[1-9]\d{0,9}$/.test(text) || Number(text) > 0x7fffffff) return false;
    process.kill(Number(text), 0);
    return false;
  } catch (e) {
    // Unknown, malformed, inaccessible and live locks all fail closed.
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export async function withLock<T>(
  lock: string,
  run: () => Promise<T>,
  depth = 0,
): Promise<T> {
  const busy = () => {
    throw Error("CONFLICT: busy");
  };
  const claim = () => open(lock, "wx");
  const handle = await claim().catch(async (e) => {
    if (e.code !== "EEXIST") throw e;
    if (depth >= 2 || !(await deadOwner(lock))) return busy();
    // Serialize competing reapers and re-check the owner under that guard.
    // Otherwise a second reaper could unlink the first one's fresh lock.
    await withLock(
      lock + ".reap",
      async () => {
        if (!(await deadOwner(lock))) return busy();
        await unlink(lock);
      },
      depth + 1,
    );
    return claim().catch(busy);
  });
  const owned = await handle.stat();
  try {
    await handle.writeFile(String(process.pid));
    return await run();
  } finally {
    await handle.close();
    const current = await info(lock);
    if (current?.dev === owned.dev && current.ino === owned.ino)
      await unlink(lock);
  }
}
