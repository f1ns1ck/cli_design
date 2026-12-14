import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { build } from "esbuild";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";
import { initial, type Layout } from "../packages/contracts";
import { Store } from "../packages/mcp-server/storage";
import { registerStudio } from "../packages/mcp-server/studio";
import { Previews } from "../packages/preview-runtime/compiler";
import { previewDocument } from "../packages/preview-runtime/document";

const tool = "canvas_generate_variants";
const home = "src/pages/Home.tsx";
const pricing = "src/pages/Pricing.tsx";
const files = {
  [home]: `import React from "react";
    import Shell from "../shared/Shell";
    export default () => <Shell><section><h1>Fresh ideas</h1><p>Read the field notes.</p>
      <button data-design-id="go" data-design-link="pricing">Go</button>
    </section></Shell>`,
  [pricing]: `import React from "react"; import Shell from "../shared/Shell";
    export default () => <Shell><div className="cards"><article>One</article><article>Two</article></div></Shell>`,
  "src/shared/Shell.tsx": `import React from "react";
    import {brand} from "./data.ts";
    import "../tokens.css";
    const sample = 'data-design-link="home"';
    export default ({children}) => <><header><a data-design-link={"home"}>{brand}</a>
      <button data-design-link='mobile'>Mobile</button></header><main>{children}</main></>`,
  "src/shared/data.ts": `export const brand = "Field";`,
  "src/tokens.css": `:root{--accent:#aa44bb} body{font-family:Arial} h1 {color:var(--accent)}`,
  "src/unused.ts": "export const unused = true;",
};
const layout: Layout = {
  camera: { x: 20, y: -20, zoom: 0.5 },
  boards: [
    {
      id: "home",
      name: "Home",
      entry: home,
      x: -60,
      y: 20,
      w: 960,
      h: 640,
      background: "#111111",
    },
    { id: "pricing", entry: pricing, x: 1020, y: 20, w: 960, h: 800 },
    { id: "mobile", entry: home, x: -60, y: 780, w: 390, h: 720 },
    { id: "unbound", x: 2100, y: 20, w: 600, h: 400 },
  ],
};
let root: string, dir: string, client: Client, store: Store, previews: Previews;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "Canvas variants ")));
  store = new Store(root, "demo");
  dir = dirname(await store.path());
  await store.update(
    0,
    { layout, brief: { ...initial.brief, variants: 4 } },
    true,
  );
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  previews = new Previews(build);
  const server = new McpServer({ name: "studio", version: "test" });
  registerStudio(server, (id) => new Store(root, id), previews);
  client = new Client({ name: "test", version: "test" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
});
afterEach(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
});

const call = (args: Record<string, unknown>, name = tool) =>
  client.callTool({
    name,
    arguments: { projectId: "demo", expectedRevision: 1, ...args },
  });
const read = (path: string) => readFile(join(dir, path), "utf8");
async function generate(args: Record<string, unknown> = {}) {
  const result = await call({ artboardId: "home", ...args });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return result.structuredContent as {
    revision: number;
    count: number;
    boards: Layout["boards"];
    variants: {
      name: string;
      preset: string;
      setId: string;
      css: string;
      boardIds: Record<string, string>;
    }[];
  };
}

it("generates every linked size and page in one revision with independent dependencies and links", async () => {
  const result = await generate({ artboardId: "mobile" });
  expect(result).toMatchObject({ revision: 2, count: 4 });
  expect(result.variants.map((d) => d.name)).toEqual([
    "Editorial",
    "Signal",
    "Gallery",
  ]);
  expect(result.boards).toHaveLength(9);
  const saved = await store.read();
  expect(saved.layout).toEqual({
    ...layout,
    boards: [...layout.boards, ...result.boards],
  });
  const state = await previews.state(dir, saved);
  expect(state.previews.every((p) => !p.error && p.revision)).toBe(true);
  let x = 2820;
  for (const { setId, name, css, boardIds } of result.variants) {
    const prefix = `src/sets/${setId}/`;
    const entry = prefix + "pages/Home.tsx";
    const byId = (id: string) =>
      result.boards.find((b) => b.id === boardIds[id]);
    expect(byId("home")).toMatchObject({
      entry,
      name: name + " · Home",
      x,
      y: 20,
    });
    expect(byId("mobile")).toMatchObject({ entry, w: 390, h: 720, x, y: 780 });
    expect(byId("pricing")).toMatchObject({ x: x + 1080 });
    x += 2160;
    expect(await read(entry)).toContain(
      `data-design-link="${boardIds.pricing}"`,
    );
    const shared = await read(prefix + "shared/Shell.tsx");
    expect(shared).toContain(`data-design-link="${boardIds.home}"`);
    expect(shared).toContain(`data-design-link="${boardIds.mobile}"`);
    expect(shared).toContain(`sample = 'data-design-link="home"'`);
    expect(await read(prefix + "shared/data.ts")).toEqual(
      files["src/shared/data.ts"],
    );
    expect(existsSync(join(dir, prefix, "unused.ts"))).toBe(false);
    for (const page of [entry, byId("pricing")!.entry!]) {
      const deps = previews.dependencies(dir, page);
      expect(deps.has(css)).toBe(true);
      expect([...deps.keys()].every((path) => path.startsWith(prefix))).toBe(
        true,
      );
    }
    expect(await read(css)).toContain("color-scheme: dark");
  }
  for (const [path, original] of Object.entries(files))
    expect(await read(path)).toBe(original);
});

it("counts existing directions across renames and edits, only adding missing concepts", async () => {
  expect(await generate({ count: 1 })).toEqual({
    revision: 1,
    count: 1,
    boards: [],
    variants: [],
  });
  const first = await generate({
    count: 2,
    directions: [{ preset: "gallery", name: "Sky", accent: "#2477dd" }],
  });
  const variant = first.variants[0];
  expect(first.boards[0].name).toBe("Sky · Home");
  const artboardId = variant.boardIds.mobile;
  const tokens = await call(
    { artboardId, expectedRevision: 2 },
    "canvas_tokens",
  );
  expect(tokens.structuredContent).toMatchObject({
    path: variant.css,
    items: expect.arrayContaining([{ name: "--accent", value: "#2477dd" }]),
  });
  const firstFile = first.boards[0].entry!;
  const edited = (await read(firstFile)).replace("Fresh ideas", "Edited");
  await writeFile(join(dir, firstFile), edited);
  const { layout } = await store.read();
  layout.boards.reverse();
  for (const b of layout.boards) b.name = "Renamed";
  await store.update(2, { layout });
  expect(await generate({ artboardId, expectedRevision: 3, count: 2 })).toEqual(
    { count: 2, revision: 3, boards: [], variants: [] },
  );
  const added = await generate({ artboardId: "pricing", expectedRevision: 3 });
  expect(added.variants.map((v) => v.preset)).toEqual(["editorial", "signal"]);
  expect(added.boards).toHaveLength(6);
  expect(await generate({ expectedRevision: 4, count: 2 })).toEqual({
    count: 4,
    revision: 4,
    boards: [],
    variants: [],
  });
  expect(await read(firstFile)).toBe(edited);
  expect(
    (await store.read()).layout.boards.slice(0, layout.boards.length),
  ).toEqual(layout.boards);
  expect(await readdir(join(dir, "src/sets"))).toHaveLength(3);
});

it("keeps imports and plain clones separate, including light projects without CSS", async () => {
  await store.update(1, {
    brief: { ...initial.brief, variants: 2, theme: "light" },
  });
  const text = `export default () => <h1>Imported</h1>`;
  const imported = await call(
    { expectedRevision: 2, files: [{ path: "App.tsx", text }] },
    "canvas_add_set",
  );
  const [board] = (imported.structuredContent as Layout).boards;
  const cloned = await call(
    { expectedRevision: 3, artboardId: board.id },
    "canvas_add_set",
  );
  const [copy] = (cloned.structuredContent as Layout).boards;
  expect(copy.entry).not.toEqual(board.entry);
  expect(await read(copy.entry!)).toEqual(await read(board.entry!));
  const result = await generate({ expectedRevision: 4, artboardId: board.id });
  expect(result.boards).toHaveLength(1);
  const generated = result.boards[0].entry!;
  expect(await read(`src/sets/${result.variants[0].setId}/App.tsx`)).toBe(text);
  expect(await read(result.variants[0].css)).toContain("color-scheme: light");
  expect(
    previews.dependencies(dir, generated).has(result.variants[0].css),
  ).toBe(true);
  expect((await generate({ expectedRevision: 5 })).boards).toHaveLength(3);
});

it("rejects invalid requests, dynamic links, stale revisions and broken base pages before writing", async () => {
  for (const args of [
    { count: 0 },
    { count: 5 },
    { count: 2.5 },
    { expectedRevision: 0 },
    { artboardId: "unbound" },
    { directions: [{ preset: "signal" }, { preset: "signal" }] },
    { directions: [{ preset: "signal", accent: "url(https://example.org)" }] },
  ])
    expect((await call({ artboardId: "home", ...args })).isError).toBe(true);
  await writeFile(
    join(dir, home),
    `export default () => <a data-design-link={target}/>`,
  );
  expect(
    JSON.stringify((await call({ artboardId: "home" })).content),
  ).toContain("UNSUPPORTED_LINK");
  await writeFile(
    join(dir, pricing),
    `import "../../other.ts"; export default () => null;`,
  );
  expect(
    JSON.stringify((await call({ artboardId: "home" })).content),
  ).toContain("BUILD_FAILED");
  expect(existsSync(join(dir, "src/sets"))).toBe(false);
  expect((await store.read()).revision).toBe(1);
});

it("rejects an over-capacity batch before building or creating any sets", async () => {
  const { layout } = await store.read();
  for (let i = 0; i < 8; i++)
    layout.boards.push({ ...layout.boards[0], id: `extra-${i}` });
  await store.update(1, { layout });
  const state = vi.spyOn(previews, "state");
  const result = await call({ artboardId: "home", expectedRevision: 2 });
  expect(JSON.stringify(result.content)).toContain("40");
  expect(state).not.toHaveBeenCalled();
  expect(existsSync(join(dir, "src/sets"))).toBe(false);
  expect((await store.read()).revision).toBe(2);
});

it("rolls back the whole batch if a later generated page fails its real preview build", async () => {
  const before = await read("project.json");
  const prior = await readdir(dir);
  const state = previews.state.bind(previews);
  vi.spyOn(previews, "state").mockImplementation(async (dir, data) => {
    const entries = data.layout.boards.map((b) => b.entry);
    const last = entries.find(
      (e) => e?.includes("-gallery-") && e.endsWith("Pricing.tsx"),
    );
    if (last) {
      expect(await read("project.json")).toBe(before);
      await writeFile(
        join(dir, last),
        `import "./missing.ts"; export default () => null;`,
      );
    }
    return state(dir, data);
  });
  const failed = await call({ artboardId: "home" });
  expect(failed.isError).toBe(true);
  expect(JSON.stringify(failed.content)).toContain("missing.ts");
  expect(await read("project.json")).toBe(before);
  expect(await readdir(dir)).toEqual(prior);
  expect(existsSync(join(dir, "src/sets"))).toBe(false);
});

it("cleans up staged sets on manifest conflict and leaves existing sets intact", async () => {
  const { variants } = await generate({ count: 2 });
  const css = await read(variants[0].css);
  const changed = (await read("project.json")) + "\n";
  const state = previews.state.bind(previews);
  vi.spyOn(previews, "state").mockImplementation(async (dir, data) => {
    const preview = await state(dir, data);
    if (data.layout.boards.some((b) => b.entry?.includes("-gallery-")))
      await writeFile(join(dir, "project.json"), changed);
    return preview;
  });
  const result = await call({ artboardId: "home", expectedRevision: 2 });
  expect(JSON.stringify(result.content)).toContain("CONFLICT");
  expect(await read("project.json")).toBe(changed);
  expect(await readdir(join(dir, "src/sets"))).toEqual([variants[0].setId]);
  expect(await read(variants[0].css)).toBe(css);
});

const edge = join(
  process.env["ProgramFiles(x86)"] ?? "",
  "Microsoft/Edge/Application/msedge.exe",
);
it.skipIf(!existsSync(edge)).each(["light", "dark"] as const)(
  "renders distinct %s layouts, typefaces and palettes at desktop and fits mobile",
  async (theme) => {
    await store.update(1, { brief: { ...initial.brief, variants: 4, theme } });
    const generated = await generate({
      expectedRevision: 2,
      directions: [
        { preset: "signal", accent: theme === "light" ? "#ffffee" : "#111111" },
      ],
    });
    const { previews: compiled } = await previews.state(
      dir,
      await store.read(),
    );
    const runtime = (
      await build({
        stdin: {
          contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
      window.React=React; window.renderCanvas=Page=>createRoot(document.querySelector('#root')).render(React.createElement(Page));`,
          resolveDir: process.cwd(),
        },
        write: false,
        bundle: true,
        minify: true,
      })
    ).outputFiles[0].text;
    const browser = await chromium.launch({
      executablePath: edge,
      chromiumSandbox: true,
    });
    try {
      const page = await browser.newPage({ offline: true });
      page.setDefaultTimeout(4000);
      const fonts = new Set(),
        palettes = new Set();
      for (const { boardIds, preset } of generated.variants) {
        const preview = compiled.find((p) => p.id === boardIds.home)!;
        const entry = generated.boards.find(
          (b) => b.id === boardIds.home,
        )!.entry!;
        const { js, css } = previews.get(dir, entry, preview.revision!);
        await page.setViewportSize({ width: 960, height: 640 });
        await page.setContent(previewDocument(runtime, js, css, ""));
        await page.locator("h1").waitFor();
        const metrics = await page.evaluate(() => {
          const heading = document.querySelector("h1")!;
          const rect = (tag: string) =>
            document.querySelector(tag)!.getBoundingClientRect();
          return {
            font: getComputedStyle(heading).fontFamily,
            scheme: getComputedStyle(heading).colorScheme,
            color: getComputedStyle(document.querySelector("button")!)
              .backgroundColor,
            label: getComputedStyle(document.querySelector("button")!).color,
            link: getComputedStyle(document.querySelector("a")!).color,
            rail: rect("header").right <= rect("main").left,
            split: rect("h1").right <= rect("p").left,
            centered: getComputedStyle(heading).textAlign === "center",
          };
        });
        expect(metrics).toMatchObject({
          scheme: theme,
          rail: preset === "signal",
          split: preset === "editorial",
          centered: preset === "gallery",
        });
        if (preset === "signal") {
          expect(metrics.label).toBe(
            theme === "light" ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)",
          );
          expect(metrics.link).not.toBe(metrics.color);
        }
        fonts.add(metrics.font);
        palettes.add(metrics.color);
        await page.setViewportSize({ width: 390, height: 720 });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(390);
        expect(
          await page
            .locator("button[data-design-id]")
            .getAttribute("data-design-link"),
        ).toBe(boardIds.pricing);
      }
      expect(fonts.size).toBe(3);
      expect(palettes.size).toBe(3);
    } finally {
      await browser.close();
    }
  },
  20000,
);
