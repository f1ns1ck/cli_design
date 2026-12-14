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
      .filter({ hasText: "Продолжай" })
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
    const { selection, hint, stale, revision } = await tool(
      "canvas_get_selection",
    );
    assert.equal(stale, false);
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

assert.equal(process.platform, "win32", "Requires Codex Desktop for Windows");
process.chdir(join(import.meta.dirname, ".."));
const base = realpathSync(mkdtempSync(join(tmpdir(), "Холст Codex ")));
try {
  const host = install(base);
  console.log(host.versions);
  const saved = await withServer(host, (server) => workflow(host, server));
  await withServer(host, async ({ call }) => {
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
  });
  mkdirSync(".test-output", { recursive: true });
  const output = mkdtempSync(
    join(".test-output", `codex-workflow-${host.versions.plugin}-`),
  );
  const report = {
    versions: host.versions,
    ...saved.evidence,
    restart: "app-server, project state, TSX and PNG matched",
    untested: [
      "Desktop panel and GUI restart",
      "ui/message",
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
