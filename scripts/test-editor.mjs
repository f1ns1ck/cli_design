import { chromium } from "playwright-core";
import { mkdtemp, cp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
const dir = await mkdtemp(join(tmpdir(), "Canvas P3 "));
if (["projects", "layers", "layout", "ask","autosize"].includes(process.argv[4])) {
  execFileSync(process.execPath, ["scripts/nexus.mjs", dir], {
    windowsHide: true,
  });
} else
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
    if(process.argv[4]==="autosize"){
      // Start without focusing any button in the editor: otherwise Fit masks lost focus.
      await page.reload();
      await field("isolation").filter({hasText:"4 / 4"}).waitFor({state:"attached"});
      assert.equal(await page.evaluate(()=>document.activeElement.tagName),"BODY");
      const heading=home.locator("h1");
      await heading.click({position:{x:40,y:20}});
      const width=field("prop-width");
      await field("prop-dx").waitFor();
      const originalSource = await readFile(file,"utf8");
      const bounds = await heading.boundingBox();
      await page.mouse.move(bounds.x + 22,bounds.y + 13);
      await page.mouse.down();
      await page.mouse.move(bounds.x + 39,bounds.y + 19,{steps:5});
      await page.waitForTimeout(600);
      assert.equal(await readFile(file,"utf8"),originalSource);
      await page.mouse.up();
      await ui.getByText("Положение сохранено",{exact:true}).waitFor();
      assert.ok(await field("apply").isHidden());
      const movedSource=await readFile(file,"utf8");
      assert.notEqual(movedSource,originalSource);
      assert.match(movedSource,/translate:/);
      assert.ok(await field("stage").evaluate(el=>document.hasFocus() && document.activeElement===el));
      const dx = await field("prop-dx").inputValue();
      assert.ok(Number(dx)>0);
      await page.keyboard.press("Control+z");
      await ui.getByText("Версия восстановлена",{exact:true}).waitFor();
      assert.equal(await readFile(file,"utf8"),originalSource);
      assert.equal(await field("prop-dx").inputValue(),"0");
      await page.keyboard.press("Control+Shift+z");
      await home.locator('h1[style*="translate"]').waitFor();
      assert.equal(await field("prop-dx").inputValue(),dx);
      assert.equal(await readFile(file,"utf8"),movedSource);
      await click("quick-undo");
      await home.locator('h1[style*="translate"]').waitFor({state:"detached"});
      await width.waitFor();
      const grip=home.locator('[data-resize="e"]');
      const gr=await grip.boundingBox();
      await page.mouse.move(gr.x+gr.width/2,gr.y+gr.height/2);
      await page.mouse.down();
      await page.mouse.move(gr.x-31,gr.y,{steps:5});
      await page.mouse.up();
      await ui.getByText("Размер сохранён",{exact:true}).waitFor();
      assert.ok(await field("apply").isHidden());
      assert.match(await readFile(file,"utf8"),/width:\d+/);
      await field("stage").click({position:{x:6,y:6}});
      assert.ok(await field("panel").isHidden());
      await page.keyboard.press("Control+z");
      await ui.getByText("Версия восстановлена",{exact:true}).waitFor();
      assert.equal(await readFile(file,"utf8"),originalSource);
      await heading.click({position:{x:40,y:20}});
      await width.waitFor();
      for (const id of ["home", "home-mobile"])
        await board(id).locator("body").evaluate(el=>el.dataset.documentMarker="original");
      await width.fill("4");await width.fill("41");await width.fill("415");
      await ui.getByText("Размер сохранён",{exact:true}).waitFor();
      assert.match(await readFile(file,"utf8"),/width:415/);
      assert.ok(await width.evaluate(el=>document.activeElement===el));
      await width.press("Control+z");
      await ui.getByText("Версия восстановлена",{exact:true}).waitFor({timeout:4000});
      assert.doesNotMatch(await readFile(file,"utf8"),/width:415/);
      await ui.locator("#prop-width:focus").waitFor();
      await page.keyboard.press("Control+Shift+z");
      await ui.locator("#prop-width:focus").waitFor();
      await home.locator('h1[style*="415px"]').waitFor();
      await width.fill("");await width.blur();
      assert.equal(await width.inputValue(),"415");
      await width.fill("419");
      await width.press("Control+z");
      assert.equal(await width.inputValue(),"415");
      await ui.getByText("Правка отменена",{exact:true}).waitFor();
      await click("quick-redo");
      assert.equal(await width.inputValue(),"419");
      await click("quick-undo");
      await page.waitForTimeout(650);
      assert.match(await readFile(file,"utf8"),/width:415/);
      assert.equal(await width.inputValue(),"415");
      await width.fill("433");await width.press("Enter");
      await board("home-mobile").locator('h1[style*="433px"]').waitFor();
      assert.match(await readFile(file,"utf8"),/width:433/);
      await page.keyboard.press("Control+z");
      await page.keyboard.press("Control+z");
      await home.locator('h1:not([style*="width:"])').waitFor();
      assert.equal(await readFile(file,"utf8"),originalSource);
      await page.keyboard.press("Control+Shift+z");
      await page.keyboard.press("Control+Shift+z");
      await home.locator('h1[style*="433px"]').waitFor();
      assert.match(await readFile(file,"utf8"),/width:433/);
      await click("close");
      await heading.click({position:{x:40,y:20}});
      await field("prop-height").fill("208");
      await click("close");
      await board("home-mobile").locator('h1[style*="208px"]').waitFor();
      await page.keyboard.press("Control+z");
      await board("home-mobile").locator('h1[style*="208px"]').waitFor({state:"detached"});
      assert.doesNotMatch(await readFile(file,"utf8"),/height:208/);
      await ui.locator('[data-id="home"] > div').first().click();
      await field("prop-x").fill("27");
      await ui.locator('[data-id="home"][style*="left: 27px"]').waitFor();
      assert.ok(await field("apply").isHidden());
      await page.waitForTimeout(500);
      await field("prop-w").fill("1002");
      await ui.getByText("Home · 1002 × 640").waitFor();
      await ui.getByText("Холст сохранён",{exact:false}).waitFor();
      await field("prop-w").press("Control+z");
      await ui.getByText("Home · 1002 × 640").waitFor({state:"detached"});
      await ui.locator("#prop-w:focus").waitFor();
      await page.keyboard.press("Control+y");
      await ui.getByText("Home · 1002 × 640").waitFor();
      for (const id of ["home", "home-mobile"])
        assert.equal(await board(id).locator("body").getAttribute("data-document-marker"),"original");
      await page.reload();
      await ui.getByText("Home · 1002 × 640").waitFor();
      await heading.waitFor();
      await ui.locator('[data-id="home"][style*="left: 27px"]').waitFor();
      assert.equal(await heading.evaluate(el=>el.style.width),"433px");
      console.log("PASS automatic size, focus, second edit, linked preview, close and reload");
    }else if (process.argv[4] === "ask") {
      await testAsk({ page, ui, home, field, click, tool });
    } else if (process.argv[4] === "layout") {
      await testLayout({ page, ui, home, field, click, file });
    } else if (process.argv[4] === "layers") {
      await testLayers({ page, ui, board, click, field, dir });
    } else if (process.argv[4] === "projects") {
      await testProjects({ page, ui, home, click, field, tool, file, dir });
    } else if (process.argv[4] === "navigation") {
      await page.setViewportSize({ width: 1380, height: 800 });
      const map = field("minimap");
      const transform = () =>
        field("world").evaluate((el) => {
          const m = new DOMMatrix(el.style.transform);
          return { x: m.e, y: m.f, zoom: m.a };
        });
      const stored = async () =>
        (await tool("canvas_ping")).structuredContent.layout;
      const initial = await stored();
      assert.equal(initial.camera, null);
      assert.ok(await field("fit-selection").isDisabled());
      await ui.locator('[data-id="home"] > div').click();
      await ui
        .locator('[data-id="pricing"] > div')
        .click({ modifiers: ["Shift"] });
      assert.equal(await ui.locator(".board.active").count(), 2);
      const all = await transform();
      await page.keyboard.press("Shift+2");
      const group = await transform();
      assert.ok(group.zoom > all.zoom);
      await click("map-toggle");
      await map.waitFor();
      await page.screenshot({ path: ".test-output/navigation.png" });
      await map.click({ position: { x: 104, y: 105 } });
      const jumped = await transform();
      assert.ok(jumped.y < group.y);
      const bounds = await map.boundingBox();
      await page.mouse.move(bounds.x + 104, bounds.y + 105);
      await page.mouse.down();
      await page.mouse.move(bounds.x + 116, bounds.y + 87, { steps: 6 });
      await page.mouse.up();
      const moved = await transform();
      assert.ok(moved.x < jumped.x && moved.y > jumped.y);
      assert.equal(moved.zoom, group.zoom);
      await map.press("ArrowRight");
      const final = await transform();
      assert.ok(final.x < moved.x);
      assert.equal(await ui.locator(".board.active").count(), 2);
      const deadline = Date.now() + 5000;
      while (
        Math.abs(((await stored()).camera?.x ?? Infinity) - final.x) > 0.01
      ) {
        if (Date.now() > deadline) throw Error("Camera not persisted");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.deepEqual((await stored()).boards, initial.boards);
      await page.reload();
      await ui.getByText("4 / 4 изолировано").waitFor({ state: "attached" });
      assert.deepEqual(await transform(), final);
      await click("arrow");
      await page.keyboard.press("m");
      await map.waitFor();
      for (const width of [1080, 881, 671, 390, 320]) {
        await page.setViewportSize({ width, height: 763 });
        const dock = await ui.locator('nav[aria-label="Холст"]').boundingBox();
        const scale = await field("scale").boundingBox();
        assert.ok(dock.x >= 0 && scale.x >= 0, `clipped at ${width}`);
        assert.ok(
          dock.x + dock.width <= scale.x || scale.y + scale.height <= dock.y,
          `overlap at ${width}`,
        );
        if (width === 320)
          await page.screenshot({ path: ".test-output/navigation-narrow.png" });
      }
      await map.press("Escape");
      assert.ok(await map.isHidden());
      await page.keyboard.press("Shift+1");
      assert.ok((await transform()).zoom < final.zoom);
      console.log(
        "PASS group fit, minimap click / drag / keyboard, camera persistence and narrow layout",
      );
    } else if (process.argv[4] === "inspector") {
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
        await ui.getByText("Размер сохранён",{exact:true}).waitFor();
        await click("close");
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
      const initialHome = (await tool("canvas_ping")).structuredContent.layout.boards.find((b) => b.id === "home");
      const resized = page.waitForResponse(
        (r) =>
          r.url().endsWith("/call") &&
          r.request().postDataJSON().name === "canvas_set_layout" &&
          r.request().postDataJSON().arguments.layout.boards.find((b) => b.id === "home").w !== initialHome.w,
      );
      await page.mouse.move(corner.x + 5, corner.y + 5);
      await page.mouse.down();
      await page.mouse.move(corner.x + 15, corner.y + 5, { steps: 4 });
      await page.mouse.up();
      const resizedData = (await (await resized).json()).structuredContent;
      const resizedHome = resizedData.layout.boards.find((b) => b.id === "home");
      assert.ok(resizedHome.w > initialHome.w);
      assert.equal(resizedHome.h, initialHome.h);
      await ui
        .getByText("Холст сохранён · v" + resizedData.revision, { exact: true })
        .waitFor();
      await field("prop-w").fill("980");
      await ui.getByText(`Home · 980 × ${initialHome.h}`).waitFor();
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
      await click("insert-photo");
      await home.locator("img").waitFor();
      assert.ok(await home.locator("img").evaluate((i) => i.naturalWidth > 0));
      await home.locator("img").click();
      await field("prop-alt").waitFor();
      await page.screenshot({ path: "docs/p3-photo.png" });
      await field("prop-alt").fill("Фотография");
      await field("prop-objectFit").selectOption("contain");
      await field("prop-fx").fill("30");
      await field("photo").setInputFiles("docs/p0.png");
      await ui.locator("#recent-photos button").nth(1).waitFor();
      await click("apply");
      await field("prop-w").waitFor();
      // Only the inspected frame shows transient photo styles before saving.
      await board("home-mobile").locator('img[alt="Фотография"]').waitFor();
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
async function testAsk({ page, ui, home, field, click, tool }) {
  const note = "Сохранить подпись кнопки";
  const task = "Сделай эту кнопку крупнее";
  const button = home.locator('[data-design-id="home-demo"]');
  await button.click();
  await field("share").waitFor();
  await click("ask");
  await field("comment-list").getByText("Нет открытых комментариев").waitFor();
  await ui.locator("#comment-status:empty").waitFor({ state: "attached" });
  assert.equal(await field("comment-status").textContent(), "");
  assert.equal(await field("ask-submit").textContent(), "Подготовить для чата");
  await field("ask-note").fill(note);
  await click("comment-save");
  const item = ui.locator("[data-comment-id]").filter({ hasText: note });
  await item.waitFor();
  const id = await item.getAttribute("data-comment-id");
  await page.reload();
  await button.waitFor();
  await click("ask");
  await item.locator('[data-action="recall"]').click();
  await field("comment-return").waitFor();
  await field("ask-note").fill(task);
  await click("ask-submit");
  await field("ask-fallback").waitFor();
  const prompt = await field("ask-fallback").inputValue();
  const context = JSON.parse(prompt.split("\n").at(-1));
  const pick = (await tool("canvas_get_selection")).structuredContent;
  assert.equal(pick.stale, false);
  assert.equal(pick.hint.id, "home-demo");
  assert.equal(pick.hint.path, "src/pages/Home.tsx");
  assert.ok(prompt.includes(task) && prompt.includes("projectId=nexus"));
  assert.deepEqual(context.selection, pick.selection);
  assert.deepEqual(context.comments, [{ id, text: note }]);
  assert.equal(context.recalledCommentId, id);
  await item.locator('[data-action="resolve"]').click();
  await field("comment-resolved").filter({ hasText: "(1)" }).waitFor();
  assert.equal(await field("comment-badge").textContent(),"0");
  assert.ok(await field("ask-fallback").isHidden());
  const resolved = await tool("canvas_get_comments", { status: "resolved" });
  assert.equal(resolved.structuredContent.comments[0].id, id);
  await click("ask-close");
  for (const [layer, text, send] of [
    [button, "Увеличь кнопку", false], [home.locator("h1"), "Сократи заголовок", true]
  ]) {
    await layer.click({ modifiers: ["Alt"], position: {x: 24,y: 12} });
    await field("comment-chat").waitFor();
    assert.equal(await field("comment-chat").isChecked(), false);
    await field("ask-note").fill(text);
    if (send) {
      await field("comment-chat").check();
      await click("comment-save");
    } else await field("ask-note").press("Control+Enter");
    if (!send) {
      await field("ask-composer").waitFor({state:"hidden"});
      assert.equal(await field("comment-badge").textContent(),"1");
    }
  }
  await field("ask-fallback").waitFor();
  const prepared = async () => JSON.parse((await field("ask-fallback").inputValue()).split("\n").at(-1)).comments;
  assert.deepEqual((await prepared()).map(c=>c.text),["Сократи заголовок"]);
  await click("ask-close");
  await page.reload();
  await button.waitFor();
  await field("comment-badge").filter({hasText:"2"}).waitFor();
  await click("comment-inbox");
  assert.ok(await field("ask-submit").isDisabled());
  await field("comment-open").filter({hasText:"(2)"}).waitFor();
  await click("comment-all");
  await click("ask-submit");
  await field("ask-fallback").waitFor();
  assert.deepEqual((await prepared()).map(c=>c.text).sort(),["Сократи заголовок","Увеличь кнопку"]);
  assert.equal(await ui.locator("#comment-list input:checked").count(),2);
  console.log("PASS Ask Codex, Alt+click, save only, direct, persisted group, batch and resolution");
}

async function testLayout({ page, ui, home, field, click, file }) {
  await page.setViewportSize({ width: 1280, height: 910 });
  const select = async () => {
    await home.locator("section > p").click();
    await field("prop-text").waitFor();
    await ui.locator('#layers [data-tag="section"]').click();
    await field("choose-photo").waitFor();
  };
  await select();
  await field("prop-display").selectOption("flex");
  await field("prop-flexDirection").selectOption("column");
  await field("prop-flexWrap").selectOption("wrap");
  await field("prop-gap").fill("12");
  await click("apply");
  await field("prop-w").waitFor();
  await home.locator('section[style*="flex"]').waitFor();
  assert.equal(
    await home
      .locator("section")
      .evaluate((el) => getComputedStyle(el).flexDirection),
    "column",
  );
  assert.match(await readFile(file, "utf8"), /flexWrap:\s*"wrap"/);
  await select();
  await field("prop-display").selectOption("grid");
  await field("prop-columns").fill("2");
  await field("prop-columnGap").fill("24");
  await field("prop-gridAutoFlow").selectOption("row");
  await field("prop-rows").scrollIntoViewIfNeeded();
  await page.screenshot({ path: ".test-output/layout-grid.png" });
  await click("apply");
  await field("prop-w").waitFor();
  await home.locator('section[style*="grid"]').waitFor();
  assert.equal(
    await home
      .locator("section")
      .evaluate(
        (el) => getComputedStyle(el).gridTemplateColumns.split(" ").length,
      ),
    2,
  );
  await home.locator("section > p").click();
  await field("prop-gridColumn").fill("1 / -1");
  await click("apply");
  await field("prop-w").waitFor();
  await home.locator('section > p[style*="grid-column"]').waitFor();
  await select();
  await field("photo").setInputFiles("docs/p2.png");
  await ui.locator("#insert-photo:enabled").waitFor();
  await field("prop-alt").fill("Пример макета");
  await ui.getByRole("button", { name: "Фокус 100% 0%", exact: true }).click();
  await click("insert-photo");
  await field("prop-w").waitFor();
  await home.locator('img[alt="Пример макета"]').waitFor();
  await ui.locator('#layers [data-tag="img"]').first().click();
  await field("prop-alt").waitFor();
  assert.equal(await field("prop-fx").inputValue(), "100");
  await field("photo").setInputFiles("docs/p0.png");
  await ui.locator("#recent-photos button").nth(1).waitFor();
  await field("prop-alt").fill("Замена");
  await field("prop-objectFit").selectOption("contain");
  await field("prop-fx").fill("33");
  await page.screenshot({ path: ".test-output/layout-photo.png" });
  await click("apply");
  await field("prop-w").waitFor();
  await page.reload();
  const image = home.locator('img[alt="Замена"]');
  await image.waitFor();
  assert.deepEqual(
    await image.evaluate((img) => [
      getComputedStyle(img).objectFit,
      getComputedStyle(img).objectPosition,
      img.naturalWidth > 0,
    ]),
    ["contain", "33% 0%", true],
  );
  const source = await readFile(file, "utf8");
  assert.match(source, /gridTemplateColumns/);
  assert.match(source, /gridColumn:/);
  console.log(
    "PASS Flexbox, Grid, child placement, photo insert / replace / focus and persisted reload",
  );
}

async function testLayers({ page, ui, board, click, field, dir }) {
  const dashboard = board("dashboard");
  const file = join(
    dir,
    ".design-canvas/projects/nexus/src/pages/Dashboard.tsx",
  );
  const original = await readFile(file, "utf8");
  const layer = (tag) => ui.locator(`#layers [data-tag="${tag}"]`);
  await page.setViewportSize({ width: 1340, height: 980 });
  await dashboard.locator("article .line button").click();
  await field("prop-dx").waitFor();
  await layer("button")
    .last()
    .dragTo(layer("article"), { targetPosition: { x: 40, y: 14 } });
  await dashboard.locator("article > button").waitFor();
  await field("prop-w").waitFor();
  await page.keyboard.press("Control+z");
  await dashboard.locator("article .line button").waitFor();
  assert.equal(await readFile(file, "utf8"), original);
  await dashboard.locator("article .line button").click();
  await field("prop-dx").waitFor();
  await layer("div").first().click();
  await field("prop-dx").waitFor();
  await page.keyboard.press("Control+c");
  await ui.getByText(/Слой скопирован/).waitFor();
  await layer("article").click();
  await field("prop-dx").waitFor();
  await page.keyboard.press("Control+v");
  await dashboard.locator("article .line button").nth(1).waitFor();
  const keys = await dashboard
    .locator("article .line button")
    .evaluateAll((nodes) => nodes.map((n) => n.dataset.canvasKey));
  assert.equal(new Set(keys).size, 2);
  await click("play");
  await dashboard.locator("article .line button").nth(1).click();
  await dashboard
    .getByText(/30 дней/)
    .nth(1)
    .waitFor();
  console.log(
    "PASS cross-container drag, undo, keyboard copy/paste and interactive children",
  );
}

async function testProjects({ page, ui, home, click, field, tool, file, dir }) {
  const original = await readFile(file, "utf8");
  const item = (id) => ui.locator(`[data-project="${id}"]`);
  const act = (id, action) =>
    item(id).locator(`[data-action="${action}"]`).click();
  const copy = "nexus-copy";
  const ready = () =>
    ui.getByText("4 / 4 изолировано").waitFor({ state: "attached" });
  await page.setViewportSize({ width: 960, height: 810 });
  await click("gallery-open");
  await act("nexus", "duplicate");
  await field("project-name").fill("Копия макета");
  await field("project-id").fill(copy);
  await click("project-confirm");
  await page.waitForURL(`**/#${copy}`);
  await ready();
  const copyFile = join(
    dir,
    ".design-canvas/projects",
    copy,
    "src/pages/Home.tsx",
  );
  assert.equal(await readFile(copyFile, "utf8"), original);
  await click("gallery-open");
  await act(copy, "rename");
  await field("project-name").fill("Второй дизайн");
  await click("project-confirm");
  await item(copy).getByText("Второй дизайн").waitFor();
  await field("gallery-search").fill("Второй");
  assert.equal(await ui.locator("[data-project]").count(), 1);
  await field("gallery-search").clear();
  await page.screenshot({ path: ".test-output/projects.png" });
  await click("gallery-close");
  await home.locator("p").first().click();
  await field("prop-text").fill("Текст только в копии");
  await click("apply");
  await home.getByText("Текст только в копии").waitFor();
  assert.equal(await readFile(file, "utf8"), original);
  await click("close");
  await page.reload();
  await ready();
  await home.getByText("Текст только в копии").click();
  await field("prop-text").waitFor();
  await click("code");
  await click("export-component");
  await field("component-report")
    .filter({ hasText: /\.(zip|tsx)/i })
    .waitFor();
  const component = await field("component-report").innerText();
  assert.ok((await readFile(component)).length > 0);
  await click("close");
  await click("menu");
  await click("studio-open");
  await field("studio-target").selectOption("home");
  await click("export-html");
  await field("studio-report")
    .filter({ hasText: /\.html/i })
    .waitFor();
  const html = await field("studio-report").innerText();
  assert.match(await readFile(html, "utf8"), /<!doctype html/i);
  const offline = await page.context().browser().newPage({ offline: true });
  offline.setDefaultTimeout(6500);
  const remote = [];
  await offline.route(/^https?:/, (route) => {
    remote.push(route.request().url());
    return route.abort();
  });
  await offline.goto(pathToFileURL(html).href);
  const target =
    offline.frames().find((frame) => frame !== offline.mainFrame()) ?? offline;
  await target.getByText("Текст только в копии").waitFor();
  const demo = target.locator("#root section > button").first();
  const before = await demo.innerText();
  await demo.click();
  assert.notEqual(await demo.innerText(), before);
  assert.deepEqual(remote, []);
  await offline.close();
  await click("studio-close");
  await page.setViewportSize({ width: 390, height: 790 });
  await click("gallery-open");
  await click("project-new");
  await field("project-name").fill("Чистый проект");
  await field("project-id").fill("coffee");
  await field("project-brief").fill("Лендинг кофейни");
  await click("project-confirm");
  await field("empty-project").waitFor();
  assert.equal(await ui.locator(".board").count(), 0);
  assert.equal(
    (await tool("canvas_ping", { projectId: "coffee" })).structuredContent.name,
    "Чистый проект",
  );
  await click("gallery-open");
  await item("nexus").waitFor();
  assert.ok(
    await field("gallery").evaluate((e) => e.scrollWidth <= e.clientWidth),
  );
  await page.screenshot({ path: ".test-output/projects-mobile.png" });
  await item("nexus").locator(".project-open").click();
  await ready();
  assert.equal(await home.getByText("Текст только в копии").count(), 0);
  assert.equal(await readFile(file, "utf8"), original);
  console.log(
    "PASS gallery, duplicate, rename, edit isolation, reload, React and offline interactive HTML exports, create and reopen",
  );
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
