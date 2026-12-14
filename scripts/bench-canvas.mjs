// node scripts/bench-canvas.mjs <chrome-executable> [plugin/dist/preview.cjs]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";

const [, , executablePath, preview = "plugin/dist/preview.cjs"] = process.argv;
if (!executablePath) throw Error("Pass the path to Chrome as the first argument");

async function fixture(dir) {
  const root = join(dir, ".design-canvas/projects/nexus");
  await mkdir(join(root, "src/pages"), { recursive: true });
  const write = (path, contents) => writeFile(join(root, path), contents);
  await write("src/theme.css", `body{background:#eef2ff;color:#142247;font:20px system-ui;padding:32px}
    button,article{background:white;padding:16px;margin:6px;border:0;border-radius:12px;font:inherit}
    section{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}`);
  await write("src/Shared.tsx", `import React from 'react'; import './theme.css';
    export function Shared({title}) {
      const [count, setCount] = React.useState(0);
      return <main><h1>{title}</h1><button onClick={()=>setCount(count+1)}>Count {count}</button>
        <section>{Array.from({length:12},(_,i)=><article key={i}>Item {i+1}</article>)}</section></main>;
    }`);
  const boards = [], annotations = [];
  for (let i = 0; i < 16; i++) {
    const x = (i % 4) * 1640, y = Math.floor(i / 4) * 1080;
    const entry = `src/pages/Page${i}.tsx`;
    await write(entry, `import React from 'react'; import {Shared} from '../Shared';
      export default () => <Shared title="Page ${i}"/>;`);
    boards.push(
      { id: `desktop-${i}`, entry, x, y, w: 1024, h: 768 },
      { id: `mobile-${i}`, entry, x: x + 1100, y, w: 390, h: 800 },
    );
    for (let j = 0; j < 10; j++) {
      annotations.push({
        id: `item-${i}-${j}`, kind: ["rect", "grid", "circle", "text", "section"][j % 5],
        x: x + j * 150, y: y + 895, w: 120, h: 68,
      });
    }
  }
  await write("project.json", JSON.stringify({
    schemaVersion: 1, id: "nexus", revision: 1,
    brief: { prompt: "Benchmark", style: "tech", theme: "light", variants: 1 },
    layout: { boards, annotations, camera: null },
  }));
  return { frames: boards.length, annotations: annotations.length };
}

// Run in the editor frame to keep Playwright round trips out of frame times.
async function measure(stage, kind) {
  const world = document.getElementById("world");
  const before = new DOMMatrix(world.style.transform);
  const objects = [...world.querySelectorAll("#objects-layer [data-obj-id]")];
  const labels = [...world.querySelectorAll(".board > div")].map((el) => el.firstChild);
  const next = () => new Promise(requestAnimationFrame);
  const intervals = [];
  const bounds = stage.getBoundingClientRect();
  const start = await next();
  let last = start;
  for (let i = 1; i <= 48; i++) {
    const opts = { bubbles: true, cancelable: true, clientX: bounds.left + 340, clientY: bounds.top + 280 };
    if (kind === "pan") {
      stage.dispatchEvent(new PointerEvent("pointermove", {
        ...opts, pointerId: stage.benchPointer, buttons: 1,
        clientX: opts.clientX + i * 3, clientY: opts.clientY + i,
      }));
    } else stage.dispatchEvent(new WheelEvent("wheel", { ...opts, deltaY: -12 }));
    const now = await next();
    intervals.push(now - last);
    last = now;
  }
  const after = new DOMMatrix(world.style.transform);
  if (kind === "pan" ? after.e === before.e : after.a <= before.a)
    throw Error(`${kind} did not change the camera`);
  intervals.sort((a, b) => a - b);
  return {
    steps: intervals.length, ms: Math.round(last - start),
    fps: Math.round(1000 * intervals.length / (last - start)),
    p95Ms: Math.round(intervals[Math.ceil(intervals.length * 0.95) - 1]),
    replacedObjectNodes: objects.filter((node) => !node.isConnected).length,
    replacedLabels: labels.filter((node) => !node.isConnected).length,
  };
}

const dir = await mkdtemp(join(await realpath(tmpdir()), "Canvas bench "));
let browser, child;
try {
  const stats = await fixture(dir);
  child = spawn(process.execPath, [resolve(preview), "--workspace", dir], { windowsHide: true });
  child.stderr.pipe(process.stderr);
  const lines = createInterface({ input: child.stdout });
  const { value: url } = await lines[Symbol.asyncIterator]().next();
  if (!url) throw Error("Preview server did not start");
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const ui = page.frameLocator("iframe");
  const stage = ui.locator("#stage");
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  let mounts = 0, bundles = 0;
  page.on("framenavigated", (f) => {
    if (f.parentFrame()?.parentFrame() && f.url() === "about:srcdoc") mounts++;
  });
  const stateMs = [];
  page.on("requestfinished", (r) => {
    if (!r.url().endsWith("/call")) return;
    const { name } = r.postDataJSON();
    if (name === "canvas_get_preview") bundles++;
    if (name === "canvas_get_state") stateMs.push(Math.round(r.timing().responseEnd));
  });
  const start = performance.now();
  await page.goto(url);
  const ready = `${stats.frames} / ${stats.frames} изолировано`;
  await ui.locator("#isolation").filter({ hasText: ready }).waitFor({ state: "attached" });
  stats.readyMs = Math.round(performance.now() - start);
  const mounted = mounts;
  assert.equal(mounted, stats.frames);
  await ui.locator("#play").click();
  const button = ui.frameLocator('[data-id="desktop-0"] iframe').locator("button");
  await button.click();
  await button.filter({ hasText: "Count 1" }).waitFor();
  await ui.locator("#hand").click();
  await ui.locator("#map-toggle").click();
  await stage.evaluate((el) => {
    el.addEventListener("pointerdown", (e) => { el.benchPointer = e.pointerId; }, { once: true });
  });
  const box = await stage.boundingBox();
  await page.mouse.move(box.x + 340, box.y + 280);
  await page.mouse.down();
  stats.pan = await stage.evaluate(measure, "pan");
  await page.mouse.up();
  stats.zoom = await stage.evaluate(measure, "zoom");
  // Wait for a real post-gesture poll, including the on-disk checksum pass.
  await page.waitForEvent("requestfinished", (r) =>
    r.url().endsWith("/call") && r.postDataJSON().name === "canvas_get_state");
  assert.equal(await button.textContent(), "Count 1");
  assert.equal(mounts, mounted);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    ...stats, mounts, bundles, remounts: mounts - mounted, statePreserved: true,
    coldStateMs: stateMs[0], warmStateMs: stateMs.slice(1),
  }, null, 2));
} finally {
  await browser?.close();
  child?.kill();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
