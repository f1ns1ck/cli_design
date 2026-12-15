import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";

const { version } = JSON.parse(readFileSync("plugin/.codex-plugin/plugin.json", "utf8"));

const child = spawn(process.argv[2] || "codex", ["app-server"], {
  windowsHide: true,
  stdio: ["pipe", "pipe", "ignore"],
});
const pending = new Map();
let id = 0;
const send = (data) => child.stdin.write(JSON.stringify(data) + "\n");
createInterface({ input: child.stdout }).on("line", (line) => {
  const data = JSON.parse(line);
  if (data.method) return;
  pending.get(data.id)?.(data);
  pending.delete(data.id);
});
function request(method, params) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error(method + " timeout")), 35000);
    pending.set(++id, (response) => {
      clearTimeout(timeout);
      if (response.error) reject(Error(response.error.message));
      else resolve(response.result);
    });
    send({ id, method, params });
  });
}
try {
  await request("initialize", {
    clientInfo: { name: "design-canvas_check", version: "0.0.1" },
    capabilities: { experimentalApi: true },
  });
  send({ method: "initialized", params: {} });
  const { thread } = await request("thread/start", {
    ephemeral: true,
    cwd: process.cwd(),
  });
  const target = { threadId: thread.id, server: "design-canvas" };
  const inventory = await request("mcpServerStatus/list", {
    threadId: thread.id,
    serverName: target.server,
  });
  const plugin = inventory.data.find((item) => item.name === target.server);
  const tools = plugin?.tools;
  assert.ok(tools?.canvas_open, "The design-canvas server is unavailable");
  // Codex may append plugin attribution after the server's tool description.
  const binding = tools.canvas_open.description.split("Workspace: ")[1];
  const root = realpathSync(".");
  assert.ok(binding === root || binding?.startsWith(root + ". "), "Wrong canvas workspace");
  assert.equal(plugin.serverInfo?.version, version, "Wrong canvas server version");
  const meta = tools.canvas_open._meta;
  assert.ok(meta["openai/ui"].entrypoints.some((entry) => entry.type === "thread"));
  const uri = meta.ui.resourceUri;
  assert.equal(uri, "ui://design-canvas/app.html");
  const resource = await request("mcpServer/resource/read", { ...target, uri });
  const ui = resource.contents.find((item) => item.uri === uri);
  assert.equal(ui?.mimeType, "text/html;profile=mcp-app");
  assert.ok(ui.text === readFileSync("plugin/dist/app.html", "utf8"), "Wrong canvas UI build");
  assert.equal(ui._meta["openai/ui"].preferredDisplayMode, "fullscreen");
  assert.deepEqual(ui._meta.ui.csp, { resourceDomains: [], connectDomains: [], frameDomains: [] });
  const skills = await request("skills/list", {
    cwds: [process.cwd()],
    forceReload: true,
  });
  const local = skills.data
    .flatMap((x) => x.skills)
    .filter((s) => s.name.includes("design-canvas"));
  console.log(
    "skills",
    local.map((s) => [s.name, s.enabled, s.pluginId]),
  );
  const result = await request("mcpServer/tool/call", {
    ...target,
    tool: "canvas_open",
    arguments: {},
  });
  assert.equal(result.structuredContent?.id, "nexus");
  const ping = await request("mcpServer/tool/call", {
    ...target,
    tool: "canvas_ping",
    arguments: {},
  });
  assert.equal(ping.structuredContent?.pong, true);
  assert.equal(
    ping.structuredContent.revision,
    result.structuredContent.revision,
  );
  const refresh = await request("mcpServer/tool/call", {
    ...target,
    tool: "canvas_refresh",
    arguments: { projectId: "nexus" },
  });
  const previews = refresh.structuredContent.previews;
  console.log("canvas_refresh", previews);
  assert.ok(previews.every((p) => p.revision && !p.error));
  assert.equal(
    previews.length,
    result.structuredContent.layout.boards.filter((b) => b.entry).length,
  );
  for (const name of [
    "canvas_create_project",
    "canvas_set_brief",
    "canvas_get_state",
    "canvas_add_artboard",
    "canvas_update_artboard",
    "canvas_get_preview",
    "canvas_inspect",
    "canvas_set_selection",
    "canvas_get_comments",
    "canvas_add_comment",
    "canvas_resolve_comment",
    "canvas_generate_variants",
    "canvas_list_projects",
    "canvas_duplicate_project",
    "canvas_rename_project",
    "canvas_export_html",
    "canvas_export_component",
    "canvas_get_selection",
    "canvas_edit_element",
    "canvas_edit_elements",
    "canvas_get_screenshot",
    "canvas_export_frame",
    "canvas_tokens",
    "canvas_add_set",
    "canvas_export",
    "canvas_restore",
    "canvas_snapshot",
  ])
    assert.ok(tools[name], name);
  assert.equal(tools.canvas_get_selection.annotations?.readOnlyHint, true);
  const picked = await request("mcpServer/tool/call", {
    ...target,
    tool: "canvas_get_selection",
    arguments: { projectId: "nexus" },
  });
  assert.ok("selection" in picked.structuredContent);
  const board =
    result.structuredContent.layout.boards.find(
      (b) => b.id === "home-mobile" && b.entry,
    ) ?? result.structuredContent.layout.boards.find((b) => b.entry);
  if (board) {
    const shot = await request("mcpServer/tool/call", {
      ...target,
      tool: "canvas_get_screenshot",
      arguments: { projectId: "nexus", artboardId: board.id },
    });
    const image = shot.content.find((i) => i.type === "image");
    assert.equal(image?.mimeType, "image/png");
    const png = Buffer.from(image.data, "base64");
    assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), board.w);
    assert.equal(png.readUInt32BE(20), board.h);
    console.log("MCP PNG", board.w, board.h, png.length);
  }
  console.log(
    `Canvas ${version}, ${Object.keys(tools).length} tools, thread entrypoint, preferred ${ui._meta["openai/ui"].preferredDisplayMode}`,
    uri,
    ui.text.length,
    ping.structuredContent.revision,
  );
  assert.ok(
    local.some(
      (s) => s.enabled && s.pluginId === "ai-design-canvas@canvas-local",
    ),
  );
} finally {
  child.stdin.end();
  child.stdout.destroy();
  child.kill();
}
