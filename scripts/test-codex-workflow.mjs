// Windows: node scripts/test-codex-workflow.mjs (uses the existing plugin/dist).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { install, withCanvas, withServer } from "./codex-workflow-host.mjs";
import { checkTeardown } from "./test-codex-teardown.mjs";

const projectId = "workflow";
const brief = {
  prompt: "Nexus · Главная, тарифы, аналитика и мобильная версия",
  style: "tech",
  theme: "dark",
  variants: 1,
};
const boards = [
  ["home", "Home", -60, 0, 960, 700],
  ["pricing", "Pricing", 1080, 0, 390, 760],
  ["dashboard", "Dashboard", -60, 880, 1020, 743],
  ["home-mobile", "Home", 1080, 880, 390, 844],
].map(([id, name, x, y, w, h]) => ({
  id,
  name: id === "home-mobile" ? "Home / Mobile" : name,
  entry: `src/pages/${name}.tsx`,
  x,
  y,
  w,
  h,
}));
const layout = { boards, camera: { x: 285, y: 105, zoom: 0.35 } };
const edited = "Запустить демо";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function tools(call) {
  return async (name, args = {}) => {
    const result = await call(name, { projectId, ...args });
    if (result.isError) throw Error(`${name} ${result.content[0].text}`);
    if (name === "canvas_get_screenshot") {
      const image = result.content.find((c) => c.type === "image");
      assert.equal(image?.mimeType, "image/png");
      const bytes = Buffer.from(image.data, "base64");
      const board = boards.find((b) => b.id === args.artboardId);
      assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
      assert.equal(bytes.readUInt32BE(16), board.w);
      assert.equal(bytes.readUInt32BE(20), board.h);
      return bytes;
    }
    assert.ok(result.structuredContent, name);
    return result.structuredContent;
  };
}

async function changedPixels(page, before, after) {
  // Decode both MCP PNGs, so a metadata or compression change can't pass.
  const count = await page.evaluate(
    async (images) => {
      const pixels = [];
      for (const b64 of images) {
        const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const image = await createImageBitmap(
          new Blob([data], { type: "image/png" }),
        );
        const { width, height } = image;
        const ctx = new OffscreenCanvas(width, height).getContext("2d");
        ctx.drawImage(image, 0, 0);
        pixels.push(
          new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer),
        );
      }
      return pixels[0].reduce((n, v, i) => n + Number(v !== pixels[1][i]), 0);
    },
    [before, after].map((b) => b.toString("base64")),
  );
  assert.ok(
    count > 500,
    `Expected visible CTA edit, got ${count} changed pixels`,
  );
  return count;
}

function checkState(state) {
  assert.equal(state.id, projectId);
  assert.deepEqual(state.brief, brief);
  assert.deepEqual(state.layout, layout);
  assert.deepEqual(
    state.previews.map((p) => p.id),
    boards.map((b) => b.id),
  );
  for (const p of state.previews)
    assert.ok(p.revision && !p.error, p.error ?? p.id);
  const revisions = Object.fromEntries(
    state.previews.map((p) => [p.id, p.revision]),
  );
  assert.equal(revisions.home, revisions["home-mobile"]);
  assert.equal(new Set(Object.values(revisions)).size, 3);
  return revisions;
}

async function workflow(host, server) {
  const tool = tools(server.call);
  const { structuredContent: initial } = await server.call("canvas_open", {});
  assert.equal(initial?.id, "nexus");
  const partial = { prompt: "Сайт для команды с ИИ" };
  // The MCP brief schema requires all four fields. Start with the host defaults
  // for omitted fields, then confirm the short request in the actual form.
  const created = await tool("canvas_create_project", {
    name: "Проверка Nexus",
    brief: { ...initial.brief, ...partial },
  });
  assert.deepEqual(created.layout.boards, []);
  const project = join(host.cwd, ".design-canvas/projects", projectId);
  const file = join(project, boards[0].entry);
  return withCanvas(host, server, projectId, async ({ page, ui, uiCalls }) => {
    const field = (id) => ui.locator("#" + id);
    const board = (id) => ui.frameLocator(`[data-id="${id}"] iframe`);
    const cta = (id) => board(id).locator('button[data-design-id="home-demo"]');
    await field("empty-brief").click();
    assert.equal(await field("prompt").inputValue(), partial.prompt);
    await field("prompt").fill(brief.prompt);
    for (const id of ["style", "theme", "variants"])
      await field(id).selectOption(String(brief[id]));
    assert.ok(await field("send").isHidden());
    await field("save").click();
    await field("status")
      .filter({ hasText: `Продолжай проект ${projectId}` })
      .waitFor({ state: "attached" });
    assert.ok(uiCalls.has("canvas_set_brief"));
    await field("menu").click();
    let state = await tool("canvas_get_state");
    assert.deepEqual(state.brief, brief);
    assert.equal(state.revision, created.revision + 1);
    const savedBriefRevision = state.revision;

    // As in the plugin skill, source files live in the bound project. Only
    // fixture sources are copied. Codex MCP creates all project metadata.
    for (const name of ["DESIGN.md", "src"])
      cpSync(join("examples/nexus", name), join(project, name), {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    for (const artboard of boards) {
      state = await tool("canvas_add_artboard", {
        expectedRevision: state.revision,
        artboard,
      });
      assert.deepEqual(state.layout.boards.at(-1), artboard);
    }
    assert.deepEqual(state.layout.boards, boards);
    await tool("canvas_set_layout", {
      expectedRevision: state.revision,
      layout: { ...state.layout, camera: layout.camera },
    });
    const beforeState = await tool("canvas_refresh");
    const revisions = checkState(beforeState);
    await field("isolation")
      .filter({ hasText: "4 / 4" })
      .waitFor({ state: "attached" });
    await board("pricing").getByText("Начните с малого.").waitFor();
    await board("dashboard").getByText("Обзор моделей").waitFor();
    for (const id of ["home", "home-mobile"]) {
      const button = cta(id);
      await button.waitFor();
      assert.equal(await button.textContent(), "Открыть демо ↗");
      assert.equal(
        await button.evaluate(() => innerWidth),
        boards.find((b) => b.id === id).w,
      );
    }
    await field("zoom").filter({ hasText: "35%" }).waitFor();
    assert.equal(
      await field("world").evaluate(
        (el) => new DOMMatrix(getComputedStyle(el).transform).a,
      ),
      layout.camera.zoom,
    );
    const overview = await page.screenshot();
    assert.equal((await tool("canvas_get_selection")).selection, null);
    await cta("home").click();
    await field("share").click();
    await field("status")
      .filter({ hasText: "Выбор сохранён" })
      .waitFor({ state: "attached" });
    assert.ok(uiCalls.has("canvas_set_selection"));
    const { selection, selectionHash, hint, stale, revision } = await tool(
      "canvas_get_selection",
    );
    assert.equal(stale, false);
    assert.ok(selectionHash);
    assert.equal(selection.artboardId, "home");
    assert.equal(selection.previewRevision, revisions.home);
    assert.equal(hint.path, boards[0].entry);
    assert.equal(hint.tag, "button");
    assert.equal(hint.id, "home-demo");
    assert.equal(hint.text, "Открыть демо ↗");
    assert.match(
      readFileSync(file, "utf8").split("\n")[hint.line - 1],
      /data-design-id="home-demo"/,
    );
    const before = await tool("canvas_get_screenshot", {
      artboardId: "home",
      previewRevision: revisions.home,
    });
    const change = {
      action: "edit",
      text: edited,
      style: { fontSize: 22, padding: 22 },
    };
    const result = await tool("canvas_edit_element", {
      selection,
      expectedSelectionHash: selectionHash,
      expectedRevision: revision,
      change,
    });
    assert.equal(result.revision, revision + 1);
    assert.equal((await tool("canvas_get_selection")).stale, true);
    await assert.rejects(
      tool("canvas_edit_element", {
        selection,
        expectedRevision: result.revision,
        change,
      }),
      /STALE_SELECTION/,
    );
    const finalState = await tool("canvas_refresh");
    const next = checkState(finalState);
    assert.notEqual(revisions.home, next.home);
    assert.equal(revisions.pricing, next.pricing);
    assert.equal(revisions.dashboard, next.dashboard);
    const source = readFileSync(file, "utf8");
    assert.ok(source.includes(edited));
    for (const id of ["home", "home-mobile"]) {
      const button = cta(id).filter({ hasText: edited });
      await button.waitFor();
      assert.equal(
        await button.evaluate((el) => getComputedStyle(el).fontSize),
        "22px",
      );
    }
    const after = await tool("canvas_get_screenshot", {
      artboardId: "home",
      previewRevision: next.home,
    });
    const pixels = await changedPixels(page, before, after);

    writeFileSync(file, source + "\nexport const broken = <;\n");
    const broken = await tool("canvas_refresh");
    assert.deepEqual(
      broken.previews.map((p) => p.id),
      boards.map((b) => b.id),
    );
    for (const p of broken.previews) {
      assert.equal(p.revision, next[p.id]);
      if (p.id.startsWith("home")) assert.match(p.error, /BUILD_FAILED/);
      else assert.ok(!p.error);
    }
    await field("diagnostics").filter({ hasText: "BUILD_FAILED" }).waitFor();
    for (const id of ["home", "home-mobile"])
      assert.equal(await cta(id).textContent(), edited);
    await assert.rejects(
      tool("canvas_get_screenshot", { artboardId: "home" }),
      /BUILD_FAILED/,
    );
    writeFileSync(file, source);
    assert.deepEqual(await tool("canvas_refresh"), finalState);
    await field("diagnostics").waitFor({ state: "hidden" });
    return {
      finalState,
      source,
      before,
      after,
      overview,
      evidence: {
        browser: page.context().browser().version(),
        resource: server.resource.uri,
        entrypoint: "thread",
        host: "headless MCP Apps SDK, serverTools only",
        briefContinuation: "manual chat prompt shown",
        uiCalls: [...uiCalls].sort(),
        partial,
        savedBriefRevision,
        brief,
        layout,
        selection: { id: hint.id, path: hint.path, line: hint.line },
        edit: { from: hint.text, ...change, revision: result.revision },
        previewRevisions: { before: revisions, after: next },
        png: {
          before: sha256(before),
          after: sha256(after),
          changedPixels: pixels,
        },
        recovery: [
          "stale edit rejected",
          "BUILD_FAILED on both Home frames",
          "last good preview retained",
          "repair verified",
        ],
      },
    };
  });
}

async function checkMessaging(host, server) {
  const contexts = [], messages = [];
  let delivery = "accept";
  const chat = {
    async onupdatemodelcontext({ content }) {
      contexts.push(JSON.parse(content[0].text));
      return {};
    },
    async onmessage({ role, content }) {
      messages.push({ role, text: content[0].text });
      if (delivery === "error") throw Error("Test host unavailable");
      return { isError: delivery === "reject" };
    },
  };
  return withCanvas(host, server, projectId, async (view) => {
    const { ui, bridge } = view;
    const field = (selector) => ui.locator("#" + selector);
    const waitStatus = (text) => field("status").filter({ hasText: text }).waitFor({ state: "attached" });
    await field("isolation").filter({ hasText: "4 / 4" }).waitFor({ state: "attached" });
    await field("menu").click();
    assert.match(await field("host-info").innerText(), /fullscreen.*отправка в чат.*контекст доступен/);
    await field("ping").click();
    await waitStatus("Pong");
    const original = await server.call("canvas_open", { projectId });
    const task = "Проверить главную страницу";
    await field("prompt").fill(task);
    assert.ok(await field("send").isDisabled());
    await field("save").click();
    await field("save:enabled").waitFor();
    assert.deepEqual(contexts, [{
      projectId, revision: original.structuredContent.revision + 1,
      brief: { ...brief, prompt: task },
    }]);
    assert.equal(messages.length, 0);
    await bridge.sendToolResult(original);
    await field("send").click();
    await waitStatus("Хост принял запрос");
    assert.equal(await field("prompt").inputValue(), task);
    assert.deepEqual(messages, [{ role: "user", text: `Продолжи проект ${projectId} по сохранённому брифу.` }]);
    delivery = "error";
    await field("send").click();
    await waitStatus(`Продолжай проект ${projectId}`);
    await field("menu").click();
    await ui.frameLocator('[data-id="home"] iframe').locator('[data-design-id="home-demo"]').click();
    await field("share").click();
    await waitStatus("Выбор сохранён");
    const shared = await tools(server.call)("canvas_get_selection");
    assert.deepEqual(contexts.at(-1), { projectId, selection: shared.selection });
    assert.equal(messages.length, 2);
    await field("ask").click();
    const request = "Сделай эту кнопку крупнее";
    await field("ask-note").fill(request);
    delivery = "reject";
    await field("ask-submit").click();
    await field("ask-fallback").waitFor();
    const draft = await field("ask-fallback").inputValue();
    assert.ok(draft.includes(request) && draft.includes(`projectId=${projectId}`));
    assert.equal(await field("ask-note").inputValue(), request);
    assert.equal(messages.length, 3);
    delivery = "accept";
    await field("ask-submit").click();
    await field("ask-composer").waitFor({ state: "hidden" });
    assert.equal(messages.length, 4);
    assert.deepEqual(messages.at(-1), { role: "user", text: draft });
    assert.deepEqual(JSON.parse(draft.split("\n").at(-1)).selection, shared.selection);
    const home = ui.frameLocator('[data-id="home"] iframe');
    for (const [selector, text, direct] of [
      ['[data-design-id="home-demo"]', "Добавь отступ", false],
      ["h1", "Не включать в подборку", false],
      ["h1", "Измени цвет заголовка", true],
    ]) {
      await home.locator(selector).click({ modifiers: ["Alt"], position: {x: 24, y: 12} });
      await field("ask-note").fill(text);
      if (direct) await field("comment-chat").check();
      await field("comment-save").click();
      await field("ask-composer").waitFor({ state: "hidden" });
      assert.equal(messages.length, direct ? 5 : 4);
    }
    const lastComments = () => JSON.parse(messages.at(-1).text.split("\n").at(-1)).comments;
    assert.deepEqual(lastComments().map(c => c.text), ["Измени цвет заголовка"]);
    await field("comment-badge").filter({hasText: "3"}).waitFor();
    await field("comment-inbox").click();
    await field("comment-open").filter({hasText: "(3)"}).waitFor();
    assert.ok(await field("ask-submit").isDisabled());
    await field("comment-list").getByText("Добавь отступ", {exact:true}).click();
    await field("comment-list").getByText("Измени цвет заголовка", {exact:true}).click();
    assert.equal(await field("comment-list").locator("input:checked").count(),2);
    assert.equal(messages.length,5);
    await field("ask-submit").click();
    await field("ask-composer").waitFor({state:"hidden"});
    assert.equal(messages.length, 6);
    assert.deepEqual(lastComments().map(c => c.text).sort(), ["Добавь отступ", "Измени цвет заголовка"]);
    assert.deepEqual(contexts.at(-1).commentIds.sort(), lastComments().map(c=>c.id).sort());
    await field("close").click();
    await checkTeardown(view, server.call, projectId);
    return {
      host: "Test SDK bridge with text messaging and context",
      messages: "explicit only, accepted, rejected, transport error, manual fallback",
      context: "brief and shared selection matched",
      teardown: "pending zoom persisted",
    };
  }, chat);
}

assert.equal(process.platform, "win32", "Requires Codex Desktop for Windows");
process.chdir(join(import.meta.dirname, ".."));
const base = realpathSync(mkdtempSync(join(tmpdir(), "Холст Codex ")));
try {
  const host = install(base);
  console.log(host.versions);
  const saved = await withServer(host, (server) => workflow(host, server));
  const messaging = await withServer(host, async (server) => {
    const { call } = server;
    const tool = tools(call);
    const state = await tool("canvas_get_state");
    assert.deepEqual(state, saved.finalState);
    assert.equal(
      readFileSync(
        join(host.cwd, ".design-canvas/projects", projectId, boards[0].entry),
        "utf8",
      ),
      saved.source,
    );
    const png = await tool("canvas_get_screenshot", { artboardId: "home" });
    assert.equal(sha256(png), saved.evidence.png.after);
    return checkMessaging(host, server);
  });
  mkdirSync(".test-output", { recursive: true });
  const output = mkdtempSync(
    join(".test-output", `codex-workflow-${host.versions.plugin}-`),
  );
  const report = {
    versions: host.versions,
    ...saved.evidence,
    messaging,
    restart: "app-server, project state, TSX and PNG matched",
    untested: [
      "Desktop panel and GUI restart",
      "Desktop ui/message and ui/update-model-context",
      "active chat and generation",
    ],
  };
  for (const key of ["overview", "before", "after"])
    writeFileSync(join(output, key + ".png"), saved[key]);
  writeFileSync(
    join(output, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    "PASS Codex MCP workflow, changed pixels",
    report.png.changedPixels,
    output,
  );
} finally {
  rmSync(base, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 150,
  });
}
