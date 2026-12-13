import { beforeAll, afterAll, it, expect } from "vitest";
import {
  cp,
  mkdtemp,
  readFile,
  rm,
  rename,
  symlink,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { initial, uri } from "../packages/contracts";
let root: string, client: Client;
async function connect() {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["./dist/server.cjs", "--workspace", root],
      cwd: join(root, "Плагин с пробелами"),
    }),
  );
  return c;
}
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "Холст MCP "));
  await cp("plugin", join(root, "Плагин с пробелами"), { recursive: true });
  client = await connect();
});
afterAll(async () => {
  await client?.close();
  if (root) await rm(root, { recursive: true, force: true });
});
const call = (name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ name, arguments: args });
it("lists a real MCP app and isolated fixtures", async () => {
  const tools = (await client.listTools()).tools;
  expect(tools.find((t) => t.name === "canvas_open")?._meta).toMatchObject({
    ui: { resourceUri: uri },
    "openai/ui": { entrypoints: [{ type: "thread" }] },
  });
  expect((await client.listResources()).resources[0].uri).toBe(uri);
  const data = (await client.readResource({ uri })).contents[0];
  expect(data.mimeType).toBe("text/html;profile=mcp-app");
  if (!("text" in data)) throw Error("missing UI");
  expect(data.text).toContain("allow-scripts");
  expect(data.text).not.toContain("allow-same-origin");
  expect(data.text).toContain("connect-src 'none'");
  expect(data.text).not.toContain("unsafe-eval");
  expect(data.text.length).toBeLessThan(900000);
});
it("opens and answers ping", async () => {
  expect((await call("canvas_open")).structuredContent).toEqual(initial);
  expect((await call("canvas_ping")).structuredContent).toMatchObject({
    pong: true,
    revision: 0,
  });
});
it.each([
  { path: "../private" },
  { path: "C:\\Users" },
  { prompt: "x".repeat(181) },
  { variants: 2 },
])("rejects unknown paths or invalid input %#", async (patch) => {
  expect(
    (
      await call("canvas_set_brief", {
        expectedRevision: 0,
        brief: { ...initial.brief, ...patch },
      })
    ).isError,
  ).toBe(true);
});
it("serializes competing writes without clobbering and reopens layout after restart", async () => {
  const brief = { ...initial.brief, prompt: "Проверка сохранения" };
  const write = () => call("canvas_set_brief", { brief, expectedRevision: 0 });
  const results = await Promise.all([write(), write()]);
  expect(results.filter((x) => x.isError)).toHaveLength(1);
  const layout = structuredClone(initial.layout);
  layout.boards[0].x = -654;
  layout.camera = { x: 34, y: -8, zoom: 0.42 };
  expect(
    (await call("canvas_set_layout", { expectedRevision: 1, layout }))
      .structuredContent,
  ).toMatchObject({ revision: 2 });
  expect((await write()).isError).toBe(true);
  await client.close();
  client = await connect();
  const state = (await call("canvas_ping")).structuredContent;
  expect(state).toMatchObject({ revision: 2, brief, layout });
  expect(
    JSON.parse(
      await readFile(
        join(root, ".design-canvas/projects/nexus/project.json"),
        "utf8",
      ),
    ),
  ).toMatchObject({ brief, layout });
});
it("creates separate projects and adds, resizes and detaches responsive frames with CAS", async () => {
  const projectId = "studio";
  expect(
    (await call("canvas_create_project", { projectId, brief: initial.brief }))
      .structuredContent,
  ).toMatchObject({ revision: 1, layout: { boards: [] } });
  expect(
    (await call("canvas_create_project", { projectId, brief: initial.brief }))
      .isError,
  ).toBe(true);
  const artboard = { ...initial.layout.boards[0], entry: "src/pages/Home.tsx" };
  for (const entry of ["../Home.tsx", "src/pages/../Home.tsx", "C:/Home.tsx"]) {
    expect(
      (
        await call("canvas_add_artboard", {
          projectId,
          expectedRevision: 1,
          artboard: { ...artboard, entry },
        })
      ).isError,
    ).toBe(true);
  }
  expect(
    (
      await call("canvas_add_artboard", {
        projectId,
        expectedRevision: 1,
        artboard,
      })
    ).structuredContent,
  ).toMatchObject({ revision: 2 });
  const args = { projectId, artboardId: "home", patch: { w: 390 } };
  expect(
    (await call("canvas_update_artboard", { ...args, expectedRevision: 1 }))
      .isError,
  ).toBe(true);
  expect(
    (await call("canvas_update_artboard", { ...args, expectedRevision: 2 }))
      .structuredContent,
  ).toMatchObject({ layout: { boards: [{ w: 390 }] } });
  expect(
    (
      await call("canvas_remove_artboard", {
        projectId,
        artboardId: "home",
        expectedRevision: 3,
      })
    ).structuredContent,
  ).toMatchObject({ revision: 4, layout: { boards: [] } });
  expect((await call("canvas_open", { projectId: "../studio" })).isError).toBe(
    true,
  );
});
it("rejects junction at the project boundary", async () => {
  const path = join(root, ".design-canvas");
  await rename(path, path + "-old");
  await mkdir(join(root, "other"));
  await symlink(join(root, "other"), path, "junction");
  expect((await call("canvas_open")).isError).toBe(true);
});
