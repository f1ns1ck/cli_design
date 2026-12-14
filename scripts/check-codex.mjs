import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";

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
  const inventory = await request("mcpServerStatus/list", {
    threadId: thread.id,
    serverName: target.server,
  });
  const tools = inventory.data.find(
    (item) => item.name === target.server,
  )?.tools;
  for (const name of [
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
    console.log("MCP PNG", Buffer.from(image.data, "base64").length);
  }
  const uri = tools.canvas_open._meta.ui.resourceUri;
  const resource = await request("mcpServer/resource/read", { ...target, uri });
  assert.equal(resource.contents[0].mimeType, "text/html;profile=mcp-app");
  console.log(
    Object.keys(tools),
    uri,
    resource.contents[0].text.length,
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
