import { build } from "esbuild";
import { link, mkdir, mkdtemp, readFile, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { initial } from "../packages/contracts";
import { Previews } from "../packages/preview-runtime/compiler";
import { digest } from "../packages/preview-runtime/markup";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, readFile: vi.fn(fs.readFile) };
});

it("checks each shared file once per poll, including same-size edits with restored timestamps", async () => {
  const root = await mkdtemp(join(tmpdir(), "Canvas shared "));
  const project = structuredClone(initial);
  const [desktop, other] = project.layout.boards;
  desktop.entry = "src/pages/Main.tsx";
  other.entry = "src/pages/Other.tsx";
  project.layout.boards.push({ ...desktop, id: "mobile", w: 390 });
  const path = "src/Shared.tsx", file = join(root, path);
  const shared = "export default () => <h1>First</h1>";
  const timestamp = new Date("2024-01-01");
  const compile = vi.fn(build);
  const previews = new Previews(compile as typeof build);
  const poll = async (force = false) => {
    vi.mocked(readFile).mockClear();
    const { previews: items } = await previews.state(root, project, force);
    expect(items.map((p) => p.id)).toEqual(["home", "pricing", "mobile"]);
    expect(items[2].revision).toBe(items[0].revision);
    expect(readFile).toHaveBeenCalledTimes(3);
    return items;
  };
  try {
    await mkdir(join(root, "src/pages"), { recursive: true });
    for (const entry of [desktop.entry, other.entry])
      await writeFile(join(root, entry), "export { default } from '../Shared'");
    await writeFile(file, shared);
    await utimes(file, timestamp, timestamp);
    const first = await poll();
    expect(first.every((p) => p.revision && !p.error)).toBe(true);
    expect(await poll()).toEqual(first);
    expect(compile).toHaveBeenCalledTimes(2);
    const edited = shared.replace("First", "Later");
    await writeFile(file, edited);
    await utimes(file, timestamp, timestamp);
    const next = await poll();
    expect(next.every((p, i) => p.revision !== first[i].revision)).toBe(true);
    expect(previews.dependencies(root, other.entry).get(path)).toBe(digest(edited));
    expect(() => previews.get(root, desktop.entry!, first[0].revision!)).toThrow("CONFLICT");
    expect(previews.get(root, desktop.entry, next[0].revision!).js).toContain("Later");
    expect(await poll(true)).toEqual(next);
    expect(compile).toHaveBeenCalledTimes(6);
    await writeFile(file, shared);
    expect(await poll()).toEqual(first);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects a newly hard-linked dependency and recovers after it becomes safe again", async () => {
  const root = await mkdtemp(join(tmpdir(), "Canvas safety "));
  const project = structuredClone(initial);
  const entry = "src/pages/Home.tsx";
  project.layout.boards[0].entry = entry;
  const file = join(root, "src/label.ts"), alias = join(root, "copy.ts");
  const previews = new Previews(build);
  const poll = async () => (await previews.state(root, project)).previews[0];
  try {
    await mkdir(join(root, "src/pages"), { recursive: true });
    await writeFile(join(root, entry), "import label from '../label.ts'; export default () => label");
    await writeFile(file, "export default 'ok'");
    const first = await poll();
    expect(first.revision).toBeTruthy();
    await link(file, alias);
    const failed = await poll();
    expect(failed.error).toContain("BUILD_FAILED");
    expect(failed.revision).toBe(first.revision);
    expect(() => previews.dependencies(root, entry)).toThrow("BUILD_FAILED");
    await unlink(alias);
    expect(await poll()).toEqual(first);
    await unlink(file);
    expect((await poll()).error).toContain("BUILD_FAILED");
    await writeFile(file, "export default 'new'");
    const recovered = await poll();
    expect(recovered.error).toBeUndefined();
    expect(recovered.revision).not.toBe(first.revision);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not satisfy a post-edit poll with an earlier in-flight build", async () => {
  const root = await mkdtemp(join(tmpdir(), "Canvas concurrent "));
  const project = structuredClone(initial);
  const entry = "src/pages/Home.tsx";
  project.layout.boards[0].entry = entry;
  const file = join(root, entry);
  let release!: () => void, built!: () => void;
  const ready = new Promise<void>((resolve) => { built = resolve; });
  const paused = new Promise<void>((resolve) => { release = resolve; });
  const compile = vi.fn(build).mockImplementationOnce(async (options) => {
    const result = await build(options);
    built();
    await paused;
    return result;
  });
  const previews = new Previews(compile as typeof build);
  try {
    await mkdir(join(root, "src/pages"), { recursive: true });
    await writeFile(file, "export default () => 'before'");
    const original = previews.state(root, project);
    await ready;
    await writeFile(file, "export default () => 'after'");
    const edited = previews.state(root, project);
    release();
    const [before, after] = await Promise.all([original, edited]);
    const revision = after.previews[0].revision!;
    expect(revision).not.toBe(before.previews[0].revision);
    expect(previews.get(root, entry, revision).js).toContain("after");
  } finally {
    release();
    await rm(root, { recursive: true, force: true });
  }
});
