import { chromium } from "playwright-core";
import { mkdtemp, cp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
const dir = await mkdtemp(join(tmpdir(), "Canvas P3 "));
await cp(
  ".design-canvas/projects/nexus",
  join(dir, ".design-canvas/projects/nexus"),
  { recursive: true },
);
const child = spawn(
  process.execPath,
  [resolve(process.argv[3] || "plugin/dist/preview.cjs"), "--workspace", dir],
  { windowsHide: true },
);
child.stderr.pipe(process.stderr);
let browser;
try {
  const { value: url } = await createInterface({ input: child.stdout })
    [Symbol.asyncIterator]()
    .next();
  browser = await chromium.launch({ executablePath: process.argv[2] });
  const page = await browser.newPage({
    viewport: { width: 1080, height: 1130 },
  });
  page.setDefaultTimeout(7500);
  page.on("pageerror", (err) => console.error(err.message.slice(0, 200)));
  await page.goto(url);
  const ui = page.frameLocator("iframe");
  const board = (id) => ui.frameLocator('[data-id="' + id + '"] iframe');
  try {
    await ui.getByText("4 / 4 изолировано").waitFor({ state: "attached" });
  } catch (e) {
    console.error(await ui.locator("body").innerText());
    throw e;
  }

  const field = (id) => ui.locator("#" + id);
  const click = (id) => field(id).click();
  const home = board("home");
  const file = join(dir, ".design-canvas/projects/nexus/src/pages/Home.tsx");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } =
    await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "test-editor", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        resolve(process.argv[3] || "plugin/dist/preview.cjs").replace(
          "preview.cjs",
          "server.cjs",
        ),
        "--workspace",
        dir,
      ],
    }),
  );
  async function tool(name, args = {}) {
    return client.callTool({ name, arguments: args });
  }
  try {
    await click("fit");
    await ui.getByText("Холст сохранён", { exact: false }).waitFor();
    assert.ok(await field("panel").isHidden());
    if (process.argv[4] === "inspector") {
      await page.setViewportSize({ width: 1150, height: 875 });
      await home.locator("h1").click({ position: { x: 40, y: 20 } });
      await field("prop-text").waitFor();
      await ui.locator('#layers [data-tag="section"]').click();
      await field("prop-minHeight").waitFor();
      const shot = async (n) =>
        field("panel").screenshot({ path: "docs/inspector-" + n + ".png" });
      await shot("properties");
      await ui.locator('.align-bar button[title="Слева"]').click();
      await field("prop-dx").evaluate((e) => e.value);
      await ui.locator('button[title="Дополнительные поля · Размер"]').click();
      await field("prop-minWidth").fill("133");
      await ui.locator('button[title="Дополнительные поля · Размер"]').click();
      await click("code");
      await field("css-view").getByText("font-family").waitFor();
      await shot("code");
      await click("tweaks");
      const token = ui.locator('#variables input[aria-label="--accent"]');
      await token.waitFor();
      await shot("tweaks");
      await token.fill("#abc123");
      await token.press("Enter");
      await ui.getByText("Сохранено · --accent").waitFor();
      assert.match(
        await readFile(
          join(dir, ".design-canvas/projects/nexus/src/tokens.css"),
          "utf8",
        ),
        /#abc123/,
      );
      await click("properties");
      await ui.locator('#layers [data-tag="section"]').click();
      await ui.locator('button[title="Дополнительные поля · Размер"]').click();
      await field("prop-minWidth").fill("133");
      await field("prop-paddingTop").fill("21");
      await field("prop-minHeight").fill("202");
      await field("prop-flexGrow").fill("2");
      await field("mode-width").selectOption("fit-content");
      await field("prop-position").selectOption("relative");
      await ui.locator(".opacity-box input[type=number]").fill("80");
      await ui.locator(".segments button[title=dotted]").click();
      await shot("appearance");
      await click("apply");
      await field("prop-w").waitFor();
      const result = await readFile(file, "utf8");
      for (const rule of [
        "minWidth:133",
        "paddingTop:21",
        "minHeight:202",
        "flexGrow:2",
        'width:"fit-content"',
        'position:"relative"',
        "opacity:0.8",
        'borderStyle:"dotted"',
      ])
        assert.ok(result.includes(rule), rule);
      console.log("PASS inspector layout / code / token / applied TSX");
    } else if (process.argv[4] === "studio") {
      await testStudio({
        page,
        ui,
        home,
        board,
        field,
        click,
        tool,
        dir,
        file,
      });
    } else {
      await home.locator("h1").hover({ position: { x: 40, y: 20 } });
      const hover = home.locator('[data-highlight="hover"]');
      await hover.waitFor();
      await page.screenshot({ path: "docs/hover.png" });
      {
        const beforeGroup = await readFile(file, "utf8");
        const originalRev = await ui
          .locator('[data-id="home"] iframe')
          .getAttribute("data-rev");
        const undoEdit = async () => {
          await field("prop-w").waitFor();
          await page.keyboard.press("Control+z");
          await ui.getByText("Версия восстановлена").waitFor();
          await ui
            .locator('[data-id="home"] iframe[data-rev="' + originalRev + '"]')
            .waitFor();
          await home.locator("section > h1 + p").waitFor();
          assert.equal(await readFile(file, "utf8"), beforeGroup);
        };
        const heading = home.locator("h1"),
          pos = { position: { x: 40, y: 20 } };
        await heading.dblclick(pos);
        const edit = ui.locator("#element-popup textarea");
        await edit.fill("Новый заголовок");
        await edit.press("Enter");
        await home
          .getByText("Новый заголовок", { exact: false })
          .first()
          .waitFor();
        await undoEdit();
        await heading.click({ ...pos, button: "right" });
        await ui.getByText("Код слоя", { exact: true }).click();
        await field("css-view").waitFor();
        await click("properties");
        const box = await heading.boundingBox();
        await page.mouse.move(box.x + 32, box.y + 13);
        await page.mouse.down();
        await page.mouse.move(box.x + 32, box.y + 26, { steps: 4 });
        await home.locator('[data-guide="x"]').waitFor();
        await page.mouse.up();
        await home.locator('[data-guide="x"]').waitFor({ state: "hidden" });
        const grip = home.locator('[data-resize="e"]');
        await grip.waitFor();
        const startWidth = Number(await field("prop-width").inputValue());
        const gr = await grip.boundingBox();
        await page.mouse.move(gr.x + gr.width / 2, gr.y + gr.height / 2);
        await page.mouse.down();
        await page.mouse.move(gr.x - 28, gr.y, { steps: 5 });
        await page.mouse.up();
        assert.ok(Number(await field("prop-width").inputValue()) < startWidth);
        await page.screenshot({ path: "docs/p4.png" });
        await click("apply");
        await field("prop-w").waitFor();
        assert.notEqual(await readFile(file, "utf8"), beforeGroup);
        await undoEdit();
        await heading.click(pos);
        await field("prop-text").waitFor();
        const layer = (tag) =>
          ui.locator('#layers [data-tag="' + tag + '"]').first();
        await layer("p").dragTo(layer("h1"), {
          targetPosition: { x: 25, y: 3 },
        });
        await home.locator("section > p + h1").waitFor();
        await undoEdit();
        console.log("PASS inline / menu / resize / reorder / undo");
        await home.locator("h1").click({ position: { x: 40, y: 20 } });
        await field("prop-text").waitFor();
        await click("code");
        await ui.locator("#tsx summary").click();
        assert.match(await field("source").innerText(), /Home\.tsx:\d+\s+<h1/);
        const paragraph = ui.locator('#layers [data-tag="p"]').first();
        await paragraph.click({ modifiers: ["Shift"] });
        await ui.getByText(/Общие стили/).waitFor();
        await home.locator('[data-highlight="group"]').waitFor();
        await paragraph.click({ modifiers: ["Shift"] });
        await field("prop-text").waitFor();
        await home.locator("p").click({ modifiers: ["Shift"] });
        await ui.getByText(/Общие стили/).waitFor();
        await click("tweaks");
        await ui.locator('#presets button[title="Текст #50cda1"]').click();
        const green = async (loc) =>
          loc.evaluate(
            (el) => getComputedStyle(el).color === "rgb(80, 205, 161)",
          );
        await page.screenshot({ path: "docs/p36.png" });
        for (const tag of ["h1", "p"])
          assert.ok(await green(home.locator(tag)));
        await click("share");
        await ui.getByText("Группа сохранена для Codex").waitFor();
        const shared = (await tool("canvas_get_selection")).structuredContent;
        assert.equal(shared.elements.length, 2);
        const shot = await tool("canvas_get_screenshot", {
          artboardId: "home-mobile",
        });
        const png = Buffer.from(
          shot.content.find((i) => i.type === "image").data,
          "base64",
        );
        assert.deepEqual(
          [png.readUInt32BE(16), png.readUInt32BE(20)],
          [390, 844],
        );
        const crop = await tool("canvas_get_screenshot", {
          artboardId: "home",
          key: shared.elements[0].key,
          previewRevision: shared.elements[0].previewRevision,
        });
        assert.ok(crop.content.some((i) => i.type === "image"));
        const invalid = await tool("canvas_edit_elements", {
          expectedRevision: shared.revision,
          elements: [shared.elements[0], shared.elements[0]],
          style: { opacity: 0.6 },
        });
        assert.ok(invalid.isError);
        assert.equal(await readFile(file, "utf8"), beforeGroup);
        await click("apply");
        await field("prop-w").waitFor();
        assert.equal(
          (await readFile(file, "utf8")).match(/#50cda1/g)?.length,
          2,
        );
        assert.ok((await tool("canvas_get_selection")).structuredContent.stale);
        await page.keyboard.press("Control+z");
        await ui.getByText("Версия восстановлена").waitFor();
        assert.equal(await readFile(file, "utf8"), beforeGroup);
        await field("panel").waitFor({ state: "hidden" });
        console.log(
          "PASS layers / Code / Shift / Tweaks / group MCP / PNG / stale / undo",
        );
      }
      await home.locator("h1").click({ position: { x: 40, y: 20 } });
      await field("prop-text").waitFor();
      await home.locator("p").hover();
      await hover.waitFor();
      await home.locator('[data-highlight="selection"]').waitFor();
      await click("close");
      await home.locator("p").hover();
      await hover.waitFor();
      await click("hand");
      assert.equal(await field("hand").getAttribute("aria-pressed"), "true");
      assert.equal(await home.locator("body").count(), 1);
      await hover.waitFor({ state: "hidden" });
      const blank = () => field("stage").click({ position: { x: 52, y: 85 } });
      const inline = ui.locator(".co-inline-editor");
      await click("text");
      await blank();
      await inline.fill("Отмена");
      await inline.press("Escape");
      assert.equal(await ui.getByText("Отмена", { exact: true }).count(), 0);
      await click("text");
      await blank();
      await inline.fill("Личная заметка");
      await inline.press("Enter");
      assert.equal(await field("arrow").getAttribute("aria-pressed"), "true");
      assert.equal(await field("text").getAttribute("aria-pressed"), "false");
      const note = ui.getByText("Личная заметка", { exact: true });
      await note.waitFor();
      await page.keyboard.press("Control+z");
      await note.waitFor({ state: "detached" });
      await page.keyboard.press("Control+Shift+z");
      await note.waitFor();
      await click("ask");
      assert.doesNotMatch(
        await field("ask-summary").innerText(),
        /Личная заметка/,
      );
      await click("ask-close");
      await home.locator("p").click();
      await field("prop-text").waitFor();
      await click("ask");
      await ui.getByText("Выбор сохранён", { exact: false }).waitFor();
      assert.doesNotMatch(
        await field("ask-summary").innerText(),
        /Личная заметка/,
      );
      await field("ask-note").fill("Измени цвет");
      await click("ask-submit");
      await field("ask-fallback").waitFor();
      assert.match(await field("ask-fallback").inputValue(), /Измени цвет/);
      await click("ask-close");
      await click("close");
      await page.keyboard.press("r");
      await blank();
      assert.equal(await field("arrow").getAttribute("aria-pressed"), "true");
      await click("ask");
      assert.match(await field("ask-summary").innerText(), /\[rect\]/);
      await click("ask-submit");
      await field("ask-fallback").waitFor();
      const selectionState = (await tool("canvas_get_selection"))
        .structuredContent;
      assert.equal(selectionState.selection, null);
      assert.equal(selectionState.canvas.annotationIds.length, 1);
      assert.doesNotMatch(
        await field("ask-summary").innerText(),
        /Личная заметка/,
      );
      await click("ask-close");
      console.log(
        "PASS T/Escape, Ctrl+Z/redo, shape reset, isolated Ask Codex context, manual copy",
      );
      await page.keyboard.press("Escape");
      await field("panel").waitFor({ state: "hidden" });
      await click("menu");
      await field("prompt").waitFor();
      await click("menu");
      await ui.locator('[data-id="home"] > div').click();
      const handle = ui.locator('[data-id="home"] > .handle');
      await handle.waitFor();
      const corner = await handle.boundingBox();
      const resized = page.waitForResponse(
        (r) =>
          r.url().endsWith("/call") &&
          r.request().postDataJSON().name === "canvas_set_layout" &&
          r.request().postDataJSON().arguments.layout.boards[0].w !== 960,
      );
      await page.mouse.move(corner.x + 5, corner.y + 5);
      await page.mouse.down();
      await page.mouse.move(corner.x + 15, corner.y + 5, { steps: 4 });
      await page.mouse.up();
      await ui.getByText("Home · 960 × 701").waitFor({ state: "detached" });
      const resizedData = (await (await resized).json()).structuredContent;
      assert.ok(resizedData.layout.boards[0].w > 960);
      await ui
        .getByText("Холст сохранён · v" + resizedData.revision, { exact: true })
        .waitFor();
      await field("prop-w").fill("980");
      await click("apply");
      await ui.getByText("Home · 980 × 701").waitFor();
      await home.locator("h1").click({ position: { x: 40, y: 20 } });
      await field("prop-text").waitFor();
      await page.screenshot({ path: "docs/p3.png" });
      const box = await home.locator("h1").boundingBox();
      await page.mouse.move(box.x + 22, box.y + 13);
      await page.mouse.down();
      await page.mouse.move(box.x + 38, box.y + 20, { steps: 6 });
      await page.mouse.up();
      await field("prop-dx").evaluate((e) => e.blur());
      assert.ok(Number(await field("prop-dx").inputValue()) > 0);
      await click("ask");
      await ui.getByText("Выбор сохранён", { exact: false }).waitFor();
      const shared = (await tool("canvas_get_selection")).structuredContent;
      assert.equal(shared.hint.tag, "h1");
      await click("ask-close");
      await field("prop-text").fill("Редактор {React} <тест>");
      await field("prop-fontSize").fill("56");
      await click("apply");
      await board("home-mobile")
        .getByText("Редактор {React}", { exact: false })
        .waitFor();
      assert.equal(
        await home.locator("h1").evaluate((e) => getComputedStyle(e).fontSize),
        "56px",
      );
      assert.match(await readFile(file, "utf8"), /fontSize:56/);
      assert.equal(
        (await tool("canvas_get_selection")).structuredContent.stale,
        true,
      );
      await click("history");
      await ui.getByText("↶ Отмена").click();
      await home.getByText("Ваши модели.", { exact: false }).waitFor();
      await ui.getByText("↷ Повтор").click();
      await home.getByText("Редактор {React}", { exact: false }).waitFor();
      await click("inspect");
      await home.locator("p").click();
      await ui.getByText("↑ Родитель").click();
      await field("photo").setInputFiles("docs/p2.png");
      await ui.getByText("Фото подготовлено", { exact: false }).waitFor();
      await ui.getByText("+ Фото").click();
      await home.locator("img").waitFor();
      assert.ok(await home.locator("img").evaluate((i) => i.naturalWidth > 0));
      await home.locator("img").click();
      await field("prop-alt").waitFor();
      await page.screenshot({ path: "docs/p3-photo.png" });
      await field("prop-alt").fill("Фотография");
      await field("prop-objectFit").selectOption("contain");
      await field("prop-fx").fill("30");
      await field("photo").setInputFiles("docs/p0.png");
      await ui.getByText("Фото подготовлено", { exact: false }).waitFor();
      await click("apply");
      await home.locator('img[alt="Фотография"]').waitFor();
      assert.equal(
        await home
          .locator("img")
          .evaluate((i) => getComputedStyle(i).objectFit),
        "contain",
      );
      await home.locator('button[data-design-id="home-demo"]').click();
      await field("prop-text").waitFor();
      await click("share");
      await ui.getByText("Выбор сохранён", { exact: false }).waitFor();
      const { selection, revision } = (await tool("canvas_get_selection"))
        .structuredContent;
      const applied = await tool("canvas_edit_element", {
        selection,
        expectedRevision: revision,
        change: { text: "Запустить", style: { padding: 22 } },
      });
      assert.ok(!applied.isError, JSON.stringify(applied.content));
      await home.getByText("Запустить").waitFor();
      await click("close");
      await click("play");
      await home.getByText("Запустить").click();
      await home.getByText("Закрыть демо").waitFor();
      await page.reload();
      await ui.getByText("4 / 4 изолировано").waitFor({ state: "attached" });
      await home.getByText("Запустить").waitFor();
      const zip = await tool("canvas_export", {
        expectedRevision: applied.structuredContent.revision,
      });
      const { unzipSync } = await import("fflate");
      const files = unzipSync(await readFile(zip.structuredContent.path));
      assert.match(
        new TextDecoder().decode(files["src/pages/Home.tsx"]),
        /Запустить/,
      );
      await page.setViewportSize({ width: 671, height: 763 });
      await click("inspect");
      await home.locator("p").click();
      await field("prop-text").waitFor();
      await page.screenshot({ path: "docs/p3-narrow.png" });
      assert.ok(
        await field("panel").evaluate((e) => e.scrollWidth <= e.clientWidth),
      );
      await ui.getByText("Дублировать").click();
      await home.locator("p").nth(1).waitFor();
      await home.locator("p").nth(1).click();
      await click("remove");
      await click("remove");
      await home.locator("p").nth(1).waitFor({ state: "detached" });
      console.log("PASS drag / narrow panel / duplicate / delete");
      console.log(
        "PASS geometry, text, styles, shared selection, stale, undo/redo, photos, agent change, reload, ZIP",
      );
    }
  } catch (e) {
    console.error((await ui.locator("body").innerText()).slice(-900));
    await page.screenshot({ path: ".test-output/error.png" });
    throw e;
  } finally {
    await client.close();
  }
} finally {
  await browser?.close();
  child.kill();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
async function testStudio({
  page,
  ui,
  home,
  board,
  field,
  click,
  tool,
  dir,
  file,
}) {
  const root = join(dir, ".design-canvas/projects/nexus");
  const state = async () => (await tool("canvas_get_state")).structuredContent;
  const studio = async () => {
    await click("menu");
    await click("studio-open");
    await field("studio").waitFor();
  };
  const originalCSS = await readFile(join(root, "src/tokens.css"), "utf8");
  await home.locator("section > button").click();
  await field("screen-link").selectOption("pricing");
  await click("apply");
  await field("prop-w").waitFor();
  await click("close");
  await click("play");
  await home.locator('[data-design-link="pricing"]').click();
  await ui.getByText("Переход · Pricing", { exact: false }).waitFor();
  await click("arrow");
  await click("fit");
  await ui.getByText("Холст сохранён", { exact: false }).waitFor();
  await studio();
  await field("studio-target").selectOption("home");
  const token = ui.locator('[data-token="--accent"]');
  await token.waitFor();
  await page.screenshot({ path: "docs/p5.png" });
  for (const format of ["png", "pdf"]) {
    await click("export-" + format);
    await ui
      .locator("#studio-report")
      .filter({ hasText: "." + format })
      .waitFor({ timeout: 18000 });
    const path = await field("studio-report").innerText();
    const bytes = await readFile(path);
    if (format === "png") assert.equal(bytes.readUInt32BE(16), 960);
    else assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    await cp(path, join("docs", "p5-export." + format));
  }
  await click("fork");
  await ui.getByText("8 / 8 изолировано").waitFor({ state: "attached" });
  const s = await state();
  const next = s.layout.boards[4];
  assert.ok(next.entry.startsWith("src/sets/"));
  assert.equal(next.entry, s.layout.boards[7].entry);
  assert.ok(
    (await readFile(join(root, next.entry), "utf8")).includes(
      s.layout.boards[5].id,
    ),
  );
  await studio();
  await field("studio-target").selectOption(next.id);
  await ui.locator("#token-file").filter({ hasText: "src/sets/" }).waitFor();
  await token.fill("#55bb44");
  await ui
    .locator(".token")
    .filter({ hasText: "--accent" })
    .getByText("Применить")
    .click();
  await ui.locator("#studio-report").filter({ hasText: "Сохранено" }).waitFor();
  assert.equal(
    await readFile(join(root, "src/tokens.css"), "utf8"),
    originalCSS,
  );
  const after = await state();
  assert.notEqual(after.previews[4].revision, s.previews[4].revision);
  assert.equal(after.previews[0].revision, s.previews[0].revision);
  const other = join(dir, "fixture", "src");
  await cp(resolve(".design-canvas/projects/nexus/src"), other, {
    recursive: true,
  });
  await field("import-dir").setInputFiles(other);
  await click("import-set");
  await ui
    .getByText("11 / 11 изолировано")
    .waitFor({ state: "attached", timeout: 12000 });
  const imported = await state();
  for (const path of ["../foo.tsx", "pages/Bad.tsx"]) {
    const r = await tool("canvas_add_set", {
      expectedRevision: imported.revision,
      files: [
        {
          path,
          text: 'import "../../tokens.css";export default function App(){return <div/>}',
        },
      ],
    });
    assert.ok(r.isError);
  }
  assert.equal((await state()).revision, imported.revision);
  const many = Array.from({ length: 13 }, (_, i) => ({
    path: "pages/P" + i + ".tsx",
    text: "export default function Sample(){return <h2>Page " + i + "</h2>}",
  }));
  const t = Date.now();
  const stress = await tool("canvas_add_set", {
    expectedRevision: (await state()).revision,
    files: many,
  });
  assert.ok(!stress.isError, JSON.stringify(stress.content).slice(0, 150));
  await ui
    .getByText("24 / 24 изолировано")
    .waitFor({ state: "attached", timeout: 22000 });
  const content = await board(stress.structuredContent.boards[12].id)
    .locator("h2")
    .innerText();
  assert.equal(content, "Page 12");
  console.log("24 frames ready (ms)", Date.now() - t);
  console.log(
    "PASS prototype / CSS isolation / variant links / PNG / PDF / import / traversal",
  );
}
