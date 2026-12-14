import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  globSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const pluginId = "ai-design-canvas@canvas-local";

export function install(base) {
  const desktop = JSON.parse(
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-AppxPackage OpenAI.Codex | Select-Object InstallLocation,Version | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", windowsHide: true },
    ),
  );
  const bin = join(desktop.InstallLocation, "app/resources/codex.exe");
  const cwd = join(base, "Рабочая папка");
  const home = join(base, "Профиль Codex");
  mkdirSync(home);
  const temp = join(base, "Temp");
  mkdirSync(temp);
  // Only pass Windows runtime paths. Do not inherit a Codex session or credentials.
  const env = {
    PATH: [
      dirname(process.execPath),
      join(process.env.SystemRoot, "System32"),
      process.env.SystemRoot,
    ].join(";"),
    HOME: base,
    USERPROFILE: base,
    CODEX_HOME: home,
    APPDATA: join(base, "Roaming"),
    TMP: temp,
    TEMP: temp,
  };
  for (const key of [
    "SystemRoot",
    "SystemDrive",
    "WINDIR",
    "ComSpec",
    "PATHEXT",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "LOCALAPPDATA",
  ])
    env[key] = process.env[key];
  writeFileSync(
    join(home, "config.toml"),
    "check_for_update_on_startup = false\n[analytics]\nenabled = false\n",
  );
  for (const name of [
    ".agents/plugins/marketplace.json",
    "plugin/.codex-plugin/plugin.json",
    "plugin/.mcp.json",
    "plugin/skills",
    "plugin/dist/server.cjs",
    "plugin/dist/runtime.js",
    "plugin/dist/preview.cjs",
    "plugin/dist/host.js",
    "plugin/dist/app.html",
    "plugin/dist/LICENSE",
    "plugin/dist/OPEN-CANVAS-LICENSE",
  ])
    cpSync(name, join(cwd, name), { recursive: true });
  const { version } = JSON.parse(
    readFileSync(join(cwd, "plugin/.codex-plugin/plugin.json"), "utf8"),
  );
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const workspace = JSON.stringify({
    root: cwd,
    compiler: require.resolve("esbuild"),
    playwright: require.resolve("playwright-core"),
  });
  writeFileSync(join(cwd, "plugin/dist/workspace.json"), workspace, {
    flag: "wx",
  });
  const cli = (...args) =>
    execFileSync(bin, args, {
      cwd,
      env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 45000,
    }).trim();
  const versions = {
    desktop: desktop.Version,
    codex: cli("--version"),
    plugin: version,
    node: process.version,
  };
  cli("plugin", "marketplace", "add", cwd);
  const { marketplaces } = JSON.parse(
    cli("plugin", "marketplace", "list", "--json"),
  );
  const local = marketplaces.find((m) => m.name === "canvas-local");
  assert.equal(realpathSync(local.root), cwd);
  cli("plugin", "add", pluginId);
  assert.equal(
    readFileSync(
      join(
        home,
        "plugins/cache/canvas-local/ai-design-canvas",
        version,
        "dist/workspace.json",
      ),
      "utf8",
    ),
    workspace,
  );
  return { bin, cwd, env, versions };
}

// Each invocation owns one stdio app-server and an in-memory thread. No turns.
export async function withServer({ bin, cwd, env, versions }, run) {
  const child = spawn(bin, ["app-server"], {
    cwd,
    env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const pending = new Map();
  let failure;
  const fail = (error) => {
    failure = error;
    for (const { reject } of pending.values()) reject(error);
  };
  child.on("error", fail);
  child.stdin.on("error", fail);
  const closed = new Promise((resolve) =>
    child.once("close", (code) => {
      fail(Error(`Codex app-server exited (${code})`));
      resolve();
    }),
  );
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const { id, method, result, error } = JSON.parse(line);
      if (method) return;
      if (error) pending.get(id)?.reject(Error(error.message));
      else pending.get(id)?.resolve(result);
    } catch (error) {
      fail(error);
    }
  });
  let seq = 0;
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  async function request(method, params) {
    if (failure) throw failure;
    const id = ++seq;
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    const timeout = setTimeout(
      () => reply.reject(Error(`${params.tool ?? method} timeout`)),
      45000,
    );
    try {
      send({ id, method, params });
      return await reply.promise;
    } finally {
      clearTimeout(timeout);
      pending.delete(id);
    }
  }
  try {
    const info = await request("initialize", {
      clientInfo: { name: "design-canvas_workflow", version: versions.plugin },
      capabilities: { experimentalApi: true },
    });
    assert.equal(realpathSync(info.codexHome), env.CODEX_HOME);
    send({ method: "initialized", params: {} });
    const { thread } = await request("thread/start", { ephemeral: true, cwd });
    assert.equal(thread.ephemeral, true);
    const target = { threadId: thread.id, server: "design-canvas" };
    const skills = await request("skills/list", {
      cwds: [cwd],
      forceReload: true,
    });
    assert.ok(
      skills.data.some((s) =>
        s.skills.some((item) => item.enabled && item.pluginId === pluginId),
      ),
      pluginId,
    );
    const status = await request("mcpServerStatus/list", {
      threadId: thread.id,
      serverName: target.server,
    });
    const tools = status.data.find((s) => s.name === target.server)?.tools;
    // Verify the actual binding before making any calls that could write a project.
    assert.ok(
      tools?.canvas_open?.description.includes(cwd),
      "Expected isolated workspace",
    );
    const meta = tools.canvas_open._meta;
    assert.ok(meta["openai/ui"].entrypoints.some((e) => e.type === "thread"));
    const uri = meta.ui.resourceUri;
    const { contents } = await request("mcpServer/resource/read", {
      ...target,
      uri,
    });
    const resource = contents.find((r) => r.uri === uri);
    assert.equal(resource.mimeType, "text/html;profile=mcp-app");
    assert.ok(
      resource.text === readFileSync(join(cwd, "plugin/dist/app.html"), "utf8"),
    );
    const call = (tool, args) =>
      request("mcpServer/tool/call", { ...target, tool, arguments: args });
    return await run({ call, resource });
  } finally {
    child.stdin.end();
    const kill = setTimeout(() => child.kill(), 5000);
    await closed;
    clearTimeout(kill);
  }
}

// UI tool calls use this Codex thread. Host messages terminate at the SDK
// bridge in the test process. No network listener or Desktop UI.
export async function withCanvas({ env }, { call, resource }, projectId, run, chat) {
  const cache = join(env.LOCALAPPDATA, "ms-playwright");
  const shell = globSync(
    "chromium_headless_shell-*/chrome-headless-shell-win64/chrome-headless-shell.exe",
    { cwd: cache },
  ).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
  const browser = await chromium.launch({
    ...(shell ? { executablePath: join(cache, shell) } : { channel: "msedge" }),
    env,
    headless: true,
    chromiumSandbox: true,
  });
  const bridge = new AppBridge(
    null,
    { name: "Workflow test", version: "1" },
    {
      serverTools: {},
      ...(chat && { message: { text: {} }, updateModelContext: { text: {} } }),
    },
    { hostContext: { displayMode: chat ? "fullscreen" : "inline" } },
  );
  if (chat) {
    bridge.onmessage = chat.onmessage;
    bridge.onupdatemodelcontext = chat.onupdatemodelcontext;
  }
  try {
    const page = await browser.newPage({
      viewport: { width: 1080, height: 865 },
      offline: true,
      serviceWorkers: "block",
    });
    page.setDefaultTimeout(12000);
    const url = "https://canvas.test/";
    await page.route("**/*", (r) =>
      r.request().url() === url
        ? r.fulfill({
            contentType: "text/html",
            body: '<!doctype html><style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:none}</style><iframe sandbox="allow-scripts"></iframe>',
          })
        : r.abort(),
    );
    await page.goto(url);
    const transport = {
      async start() {
        await page.exposeBinding("receive", ({ frame }, data) => {
          if (frame === page.mainFrame()) transport.onmessage(data);
        });
        await page.evaluate(() =>
          window.addEventListener("message", (e) => {
            if (
              e.source === frames[0] &&
              e.origin === "null" &&
              e.data?.jsonrpc === "2.0"
            )
              window.receive(e.data);
          }),
        );
      },
      send: (data) =>
        page.evaluate((message) => frames[0].postMessage(message, "*"), data),
      async close() {
        transport.onclose?.();
      },
    };
    const uiCalls = new Set();
    bridge.oncalltool = async ({ name, arguments: args }) => {
      assert.equal(args.projectId, projectId);
      const { content, structuredContent, isError } = await call(name, args);
      if (!isError) uiCalls.add(name);
      return { content, structuredContent, isError: !!isError };
    };
    const ready = Promise.withResolvers();
    bridge.oninitialized = ready.resolve;
    await bridge.connect(transport);
    const timeout = setTimeout(
      () => ready.reject(Error("MCP Apps initialization timeout")),
      12000,
    );
    try {
      await page.locator("iframe").evaluate((el, html) => {
        el.srcdoc = html;
      }, resource.text);
      await ready.promise;
    } finally {
      clearTimeout(timeout);
    }
    assert.deepEqual(bridge.getAppCapabilities()?.availableDisplayModes, ["inline", "fullscreen"]);
    await bridge.sendToolInput({ arguments: { projectId } });
    const { content, structuredContent } = await call("canvas_open", {
      projectId,
    });
    assert.equal(structuredContent?.id, projectId);
    await bridge.sendToolResult({ content, structuredContent });
    return await run({ page, ui: page.frameLocator("iframe"), uiCalls, bridge });
  } finally {
    try {
      await bridge.close();
    } finally {
      await browser.close();
    }
  }
}
