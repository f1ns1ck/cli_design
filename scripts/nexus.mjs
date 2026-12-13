import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { join, resolve } from "node:path";
import { cp, access } from "node:fs/promises";
import { constants } from "node:fs";
const root = resolve(process.argv[2] || ".");
const client = new Client({ name: "nexus-example", version: "0.2.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [resolve("plugin/dist/server.cjs"), "--workspace", root],
  }),
);
async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw Error(result.content[0].text);
  return result.structuredContent;
}
try {
  const state = await call("canvas_open");
  const dir = join(root, ".design-canvas/projects/nexus");
  for (const part of ["src", "DESIGN.md"]) {
    try {
      await access(join(dir, part), constants.F_OK);
      throw Error("Existing " + part);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  for (const part of ["src", "DESIGN.md"])
    await cp(join("examples/nexus", part), join(dir, part), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  const { layout } = state;
  for (const [id, name, x, y, w, h] of [
    ["home", "Home", 0, 0, 960, 700],
    ["pricing", "Pricing", 1080, 0, 390, 760],
    ["dashboard", "Dashboard", 0, 896, 1020, 743],
    ["home-mobile", "Home", 1080, 896, 390, 844],
  ]) {
    let b = layout.boards.find((b) => b.id === id);
    if (!b) {
      b = { id, x, y, w, h };
      layout.boards.push(b);
    }
    b.entry = "src/pages/" + name + ".tsx";
    if (id === "home-mobile") b.name = "Home / Mobile";
  }
  await call("canvas_set_layout", { expectedRevision: state.revision, layout });
  const { revision, previews } = await call("canvas_refresh");
  console.log(revision, previews);
  if (previews.some((p) => p.error)) throw Error("Build failed");
} finally {
  await client.close();
}
