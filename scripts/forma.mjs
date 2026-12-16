import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(process.argv[2] || ".");
const client = new Client({ name: "forma-example", version: "1.0.0" });
async function call(name, args = {}) {
  const result = await client.callTool({
    name,
    arguments: { projectId: "forma", ...args },
  });
  if (result.isError) throw Error(result.content[0].text);
  return result.structuredContent;
}

const files = await Promise.all(
  ["pages/Event.tsx", "tokens.css"].map(async (path) => ({
    path,
    text: await readFile(resolve("examples/forma/src", path), "utf8"),
  })),
);
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [resolve("plugin/dist/server.cjs"), "--workspace", root],
  }),
);
try {
  // Create only. An existing Forma project must never be replaced.
  const project = await call("canvas_create_project", {
    name: "Forma Week",
    brief: {
      prompt: "Design a two-day festival program.",
      style: "minimal",
      theme: "light",
      variants: 1,
    },
  });
  await call("canvas_add_set", { files, expectedRevision: project.revision });
  const imported = await call("canvas_open");
  const [event] = imported.layout.boards;
  const boards = [
    {
      ...event,
      id: "desktop",
      name: "Festival / Desktop",
      x: 0,
      y: 0,
      w: 960,
      h: 800,
    },
    {
      ...event,
      id: "mobile",
      name: "Festival / Mobile",
      x: 1016,
      y: 0,
      w: 390,
      h: 800,
    },
  ];
  await call("canvas_set_layout", {
    expectedRevision: imported.revision,
    layout: { boards, camera: null },
  });
  const { previews } = await call("canvas_refresh");
  if (previews.some((p) => p.error)) throw Error(JSON.stringify(previews));
  console.log("Forma Week is ready. Open the preview URL with #forma.");
} finally {
  await client.close();
}
