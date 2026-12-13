import { chromium } from "playwright-core";
import { mkdtemp, cp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
const dir = await mkdtemp(join(tmpdir(), "Canvas P2 "));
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
  await ui.locator("#fit").click();
  await ui.getByText("Холст сохранён", { exact: false }).waitFor();
  await page.screenshot({ path: "docs/p2.png" });
  await ui.locator("#play").click();
  await board("pricing").getByText("За месяц", { exact: false }).click();
  await ui.locator("#plus").click();
  await ui.getByText("Холст сохранён", { exact: false }).waitFor();
  const camera = () => ui.locator("#world").getAttribute("style");
  const before = await camera();
  const file = join(dir, ".design-canvas/projects/nexus/src/pages/Home.tsx");
  const code = await readFile(file, "utf8");
  await writeFile(file, code.replace("Ваши модели.", "Наши модели."));
  for (const id of ["home", "home-mobile"])
    await board(id).getByText("Наши модели.", { exact: false }).waitFor();
  assert.equal(await camera(), before);
  await board("pricing").getByText("За год", { exact: false }).waitFor();
  await writeFile(file, "export default (");
  await ui.getByText("BUILD_FAILED", { exact: false }).waitFor();
  await board("home").getByText("Наши модели.", { exact: false }).waitFor();
  await writeFile(file, code);
  await board("home-mobile")
    .getByText("Ваши модели.", { exact: false })
    .waitFor();
  assert.equal(await camera(), before);
  await ui.locator("#diagnostics").waitFor({ state: "hidden" });
  console.log(
    "PASS React / linked Home / retained Pricing / camera / broken TSX / recovery",
  );
} finally {
  await browser?.close();
  child.kill();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
