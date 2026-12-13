import { it, expect } from "vitest";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../packages/mcp-server/storage";
import { startLayout, MAX_PROJECT_BYTES } from "../packages/contracts";
const annotations = (text: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: "t" + i,
    kind: "text" as const,
    x: 0,
    y: i,
    w: 120,
    h: 40,
    text,
  }));
it("reopens large UTF-8 layouts and rejects oversize writes before side effects", async () => {
  const root = await mkdtemp(join(tmpdir(), "Canvas 3.5 "));
  try {
    const s = new Store(root);
    const layout = {
      ...startLayout,
      annotations: annotations("А".repeat(3500), 5),
    };
    const first = await s.update(0, { layout });
    const path = await s.path();
    expect((await stat(path)).size).toBeGreaterThan(32768);
    expect(await new Store(root).read()).toEqual(first);
    const prior = await readFile(path);
    let committed = false;
    const huge = {
      ...layout,
      annotations: annotations("\u0001".repeat(4000), 200),
    };
    expect(Buffer.byteLength(JSON.stringify(huge))).toBeGreaterThan(
      MAX_PROJECT_BYTES,
    );
    await expect(
      s.update(1, { layout: huge }, false, async () => {
        committed = true;
      }),
    ).rejects.toThrow("PROJECT_TOO_LARGE");
    expect(committed).toBe(false);
    expect((await readFile(path)).equals(prior)).toBe(true);
    expect((await s.update(1, { layout: startLayout })).revision).toBe(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
