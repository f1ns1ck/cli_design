import { it, expect } from "vitest";
import { Previews } from "../packages/preview-runtime/compiler";
import { build } from "esbuild";
import { initial } from "../packages/contracts";
import { cp, mkdtemp, writeFile, rm, symlink, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("watches dependencies, keeps prior output and blocks imports outside src", async () => {
  const root = await mkdtemp(join(tmpdir(), "Canvas "));
  try {
    await cp("examples/nexus/src", join(root, "src"), { recursive: true });
    const project = structuredClone(initial);
    project.layout.boards[0].entry = "src/pages/Home.tsx";
    project.layout.boards[1].entry = "src/pages/Pricing.tsx";
    const p = new Previews(build);
    const read = async () => (await p.state(root, project)).previews;
    const start = await read();
    expect(start.every((item) => item.revision && !item.error)).toBe(true);
    await writeFile(join(root, "src/tokens.css"), "body{color:red}");
    const changed = await read();
    expect(
      changed.every((item, i) => item.revision !== start[i].revision),
    ).toBe(true);
    const file = join(root, "src/pages/Home.tsx");
    for (const path of [
      "node:fs",
      "../../private.ts",
      "https://invalid.test/a.ts",
      "/foo.ts",
    ]) {
      await writeFile(file, 'import "' + path + '"; export default ()=>null');
      const [home, pricing] = await read();
      expect(home.error).toContain("BUILD_FAILED");
      expect(home.revision).toBe(changed[0].revision);
      expect(pricing).toEqual(changed[1]);
    }
    await rename(join(root, "src/pages"), join(root, "other"));
    await symlink(join(root, "other"), join(root, "src/pages"), "junction");
    expect((await read())[1].error).toContain("BUILD_FAILED");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
