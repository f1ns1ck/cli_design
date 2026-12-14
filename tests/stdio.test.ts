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
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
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
  expect(data._meta).toMatchObject({
    "openai/ui": {
      availableDisplayModes: ["inline", "fullscreen"],
      preferredDisplayMode: "fullscreen",
    },
    ui: { csp: { connectDomains: [], resourceDomains: [], frameDomains: [] } },
  });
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
  { variants: 5 },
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
it("shares only explicit IDs and rejects stale or unknown objects", async () => {
  const data = (await call("canvas_ping")).structuredContent!;
  const projectId = "nexus";
  const annotation = {
    id: "note",
    kind: "text",
    x: 1,
    y: 2,
    w: 120,
    h: 40,
    text: "я".repeat(3500),
  };
  const layout = {
    ...initial.layout,
    annotations: Array.from({ length: 6 }, (_, i) => ({
      ...annotation,
      id: "note" + i,
    })),
  };
  const revision = Number((data as typeof initial).revision);
  expect(
    (await call("canvas_set_layout", { layout, expectedRevision: revision }))
      .isError,
  ).not.toBe(true);
  await client.close();
  client = await connect();
  expect((await call("canvas_ping")).structuredContent).toMatchObject({
    layout,
  });
  const selection = { boardIds: [], annotationIds: ["note3"] };
  expect(
    (await call("canvas_set_selection", { projectId, selection })).isError,
  ).not.toBe(true);
  expect((await call("canvas_get_selection")).structuredContent).toMatchObject({
    selection: null,
    canvas: selection,
    stale: false,
  });
  expect(
    (
      await call("canvas_set_selection", {
        selection: { ...selection, annotationIds: ["missing"] },
      })
    ).isError,
  ).toBe(true);
  await call("canvas_set_layout", {
    layout: initial.layout,
    expectedRevision: revision + 1,
  });
  expect((await call("canvas_get_selection")).structuredContent).toMatchObject({
    selection: null,
    stale: true,
  });
});
it("isolates variants, edits tokens with checksums and restores shared CSS", async () => {
  const projectId = "sets-test",
    brief = { ...initial.brief, variants: 3 };
  const run = async (name: string, args: Record<string, unknown>) => {
    const r = await call(name, { projectId, ...args });
    expect(r.isError, JSON.stringify(r.content).slice(0, 200)).not.toBe(true);
    return r.structuredContent as any;
  };
  const state = await run("canvas_create_project", { brief });
  const files = [
    {
      path: "App.tsx",
      text: 'import "./tokens.css"; export default function App(){return <button>Click</button>}',
    },
    {
      path: "tokens.css",
      text: "/* --bg: #000000; */ :root {--bg:#abcdef; --space: 12px;}",
    },
  ];
  const start = await run("canvas_add_set", {
    expectedRevision: state.revision,
    files,
  });
  const artboardId = start.boards[0].id;
  const clone = await run("canvas_add_set", {
    artboardId,
    expectedRevision: start.revision,
  });
  const args = {
    artboardId: clone.boards[0].id,
    expectedRevision: clone.revision,
  };
  const t = await run("canvas_tokens", args);
  expect(t.items).toEqual([
    { name: "--bg", value: "#abcdef" },
    { name: "--space", value: "12px" },
  ]);
  const patch = { name: "--space", value: "2rem", checksum: t.checksum };
  const edit = await run("canvas_tokens", { ...args, patch });
  const readArgs = { ...args, expectedRevision: edit.revision };
  expect((await run("canvas_tokens", readArgs)).items[1].value).toBe("2rem");
  expect(
    (await run("canvas_tokens", { ...readArgs, artboardId })).items[1].value,
  ).toBe("12px");
  expect(
    (await call("canvas_tokens", { projectId, ...readArgs, patch })).isError,
  ).toBe(true);
  expect(
    (
      await call("canvas_tokens", {
        projectId,
        ...readArgs,
        patch: { ...patch, value: "url(http://example.com)" },
      })
    ).isError,
  ).toBe(true);
  const restored = await run("canvas_restore", {
    expectedRevision: edit.revision,
    snapshotId: edit.undo,
  });
  expect(
    (
      await run("canvas_tokens", {
        ...args,
        expectedRevision: restored.revision,
      })
    ).items[1].value,
  ).toBe("12px");
});
it("binds the starter boards once and exposes the linked screens to text-only clients", async () => {
  const rootProject = join(root, ".design-canvas/projects/nexus");
  await cp("examples/nexus/src", join(rootProject, "src"), { recursive: true });
  const original = (await call("canvas_open")).structuredContent as typeof initial;
  const layout = structuredClone(original.layout);
  layout.camera = { x: 83, y: 22, zoom: 0.35 };
  layout.boards[0].x = -188;
  let revision = original.revision;
  const write = async (name: string, args: object) => {
    const response = await call(name, { expectedRevision: revision, ...args });
    expect(response.isError).toBeFalsy();
    revision = (response.structuredContent as typeof initial).revision;
  };
  await write("canvas_set_layout", { layout });
  for (const [artboardId, page] of [["home", "Home"], ["pricing", "Pricing"]])
    await write("canvas_update_artboard", { artboardId, patch: { entry: `src/pages/${page}.tsx` } });
  await write("canvas_add_artboard", { artboard: {
    id: "dashboard", entry: "src/pages/Dashboard.tsx", x: -188, y: 880, w: 1020, h: 743,
  }});
  await write("canvas_add_artboard", { artboard: {
    id: "home-mobile", entry: "src/pages/Home.tsx", x: 1080, y: 880, w: 390, h: 844,
  }});
  const result = CallToolResultSchema.parse(await call("canvas_get_state"));
  const data = result.structuredContent as typeof initial;
  expect(data.layout.camera).toEqual(layout.camera);
  expect(data.layout.boards.slice(0, 2)).toMatchObject(layout.boards);
  if (result.content[0].type !== "text") throw Error("Missing text state");
  const summary = JSON.parse(result.content[0].text);
  expect(summary).toMatchObject({ projectId: "nexus", revision, brief: original.brief, boards: data.layout.boards });
  expect(summary.previews.map((p: {id: string}) => p.id)).toEqual(["home", "pricing", "dashboard", "home-mobile"]);
  expect(summary.previews[0].revision).toBeTruthy();
  expect(summary.previews[3].revision).toBe(summary.previews[0].revision);
  expect(summary.previews).not.toContainEqual(expect.objectContaining({ error: expect.any(String) }));
});

it("rejects junction at the project boundary", async () => {
  const path = join(root, ".design-canvas");
  await rename(path, path + "-old");
  await mkdir(join(root, "other"));
  await symlink(join(root, "other"), path, "junction");
  expect((await call("canvas_open")).isError).toBe(true);
});
