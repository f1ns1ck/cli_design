import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { strFromU8, unzipSync } from "fflate";
import { build } from "esbuild";
import ts from "typescript";
import { chromium } from "playwright-core";
import { Store } from "../packages/mcp-server/storage";
import { registerExports } from "../packages/mcp-server/exports";
import { Previews } from "../packages/preview-runtime/compiler";
import { digest } from "../packages/preview-runtime/markup";

const home = "src/pages/Home.tsx";
const item = "src/Counter.tsx";
const css = "button{color:#123456} :root{--accent:#123456}";
const counter = `import React from "react";
import {initial} from "./initial.ts";
export const Counter = ({label}: {label:string}) => {
  const [n, set] = React.useState(initial);
  return <section><strong>Other sibling</strong>
    <button data-design-id="count" onClick={()=>set(n+1)}>{label} {n}</button>
    {[1,2].map(i=><p key={i} data-design-id="row">{i}</p>)}
  </section>
}`;
const start = `import React from "react";
import {Counter} from "../Counter";
import "../base.css";
export default function Home(){return <main>
  <Counter label="Count"/>
  <a data-design-link="next"><span>Next</span></a>
  <i>{"</script><script>bad()</script>"}</i>
</main>}`;
const html = "canvas_export_html";
const component = "canvas_export_component";
const artboardId = "home";
let root: string,
  dir: string,
  store: Store,
  client: Client,
  previewRevision: string;
const call = (name: string, args: Record<string, unknown>) =>
  client.callTool({
    name,
    arguments: { projectId: "demo", expectedRevision: 1, ...args },
  });
const pick = (id: string) => ({
  artboardId,
  previewRevision,
  key: digest(item + "#" + id),
});
async function success(name: string, args: Record<string, unknown>) {
  const result = await call(name, args);
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  const data = result.structuredContent as {
    path: string;
    revision: number;
    pages?: string[];
    entry?: string;
  };
  expect(dirname(data.path)).toBe(join(dir, ".editor"));
  expect(data.revision).toBe(1);
  return data;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "Canvas export "));
  store = new Store(root, "demo");
  dir = dirname(await store.path());
  await mkdir(join(dir, "src/pages"), { recursive: true });
  const files = {
    [home]: start,
    [item]: counter,
    "src/initial.ts": "export const initial = 7;",
    "src/base.css": css,
    "src/pages/Next.tsx": `import React from "react"; export default ()=><a data-design-link={"home"}>Back</a>`,
    "src/pages/Other.tsx": `export default ()=><p>Do not include me</p>`,
  };
  for (const [file, text] of Object.entries(files))
    await writeFile(join(dir, file), text);
  const board = { x: 0, y: 0, w: 600, h: 400 };
  const data = await store.update(
    0,
    {
      layout: {
        camera: null,
        boards: [
          {
            ...board,
            id: artboardId,
            entry: home,
            background: "#223344",
            name: "</script> Title",
          },
          { ...board, id: "next", entry: "src/pages/Next.tsx" },
          { ...board, id: "other", entry: "src/pages/Other.tsx" },
        ],
      },
    },
    true,
  );
  const state = await new Previews(build).state(dir, data);
  previewRevision = state.previews[0].revision!;
  const server = new McpServer({ name: "exports", version: "1" });
  registerExports(server, root, resolve("plugin/dist"));
  client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
});
afterEach(async () => {
  await client?.close();
  await rm(root, { recursive: true, force: true });
});

it("exports a cyclic prototype with bundled runtime and sandboxed, escaped page content", async () => {
  const data = await success(html, { artboardId });
  expect(data.pages).toEqual(["home", "next"]);
  const text = await readFile(data.path, "utf8");
  expect(text.match(/<\/script/gi)).toHaveLength(1);
  expect(text).toContain('sandbox="allow-scripts"');
  expect(text).toContain("renderCanvas");
  expect(text).toContain("--accent");
  expect(text).not.toContain("Do not include me");
  expect((await store.read()).revision).toBe(1);
});

const edge = join(
  process.env["ProgramFiles(x86)"] ?? "",
  "Microsoft/Edge/Application/msedge.exe",
);
it.skipIf(!existsSync(edge))(
  "opens the standalone file offline, updates React state and navigates",
  async () => {
    const { path } = await success(html, { artboardId });
    const browser = await chromium.launch({
      executablePath: edge,
      chromiumSandbox: true,
    });
    try {
      const page = await browser.newPage({ offline: true });
      page.setDefaultTimeout(4000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(pathToFileURL(path).href);
      const frame = page.frameLocator("iframe");
      await frame.getByText("Count 7").click();
      await frame.getByText("Count 8").waitFor();
      expect(
        await frame
          .locator("button")
          .evaluate((b) => getComputedStyle(b).color),
      ).toBe("rgb(18, 52, 86)");
      expect(
        await frame
          .locator("body")
          .evaluate((b) => getComputedStyle(b).backgroundColor),
      ).toBe("rgb(34, 51, 68)");
      await frame.getByText("Next").click();
      await frame.getByText("Back").click();
      await frame.getByText("Count 7").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  20000,
);

it("packages a selected template with lexical state, imports and ancestor CSS", async () => {
  const result = await success(component, {
    selection: { ...pick("count"), instance: 0, visible: "Count 9" },
  });
  const files = unzipSync(await readFile(result.path));
  const text = strFromU8(files[item]);
  expect(strFromU8(files[result.entry!])).toContain(
    "CanvasSelection as default",
  );
  expect(strFromU8(files["styles.css"])).toContain("--accent");
  expect(strFromU8(files["src/initial.ts"])).toContain("7");
  expect(text).toContain("React.useState(initial)");
  expect(text).toContain("set(n+1)");
  expect(text).toContain("{label}");
  expect(text).not.toMatch(/Other sibling|data-canvas-key|Count 9/);
  expect(files[home]).toBeUndefined();
  expect(await readFile(join(dir, item), "utf8")).toBe(counter);
});

it("type-checks an extracted default-export subtree in a separate consumer", async () => {
  const result = await success(component, {
    selection: { artboardId, previewRevision, key: digest(home + "#main:0") },
  });
  const files = unzipSync(await readFile(result.path));
  const output = join(root, "consumer");
  for (const [file, bytes] of Object.entries(files)) {
    const path = join(output, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  const consumer = join(output, "App.tsx");
  await writeFile(
    consumer,
    'import Picked from "./Component.tsx"; export default () => <Picked />;',
  );
  const program = ts.createProgram([consumer, join(output, "styles.d.ts")], {
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    allowImportingTsExtensions: true,
    typeRoots: [resolve("node_modules/@types")],
    types: ["react"],
  });
  expect(ts.getPreEmitDiagnostics(program).map((d) => d.messageText)).toEqual(
    [],
  );
});

it("rejects stale project, key, CSS and unsupported list selections without writing", async () => {
  expect(await call(html, { artboardId, expectedRevision: 0 })).toMatchObject({
    isError: true,
  });
  expect(
    JSON.stringify((await call(component, { selection: pick("row") })).content),
  ).toContain("UNSUPPORTED_COMPONENT");
  expect(
    JSON.stringify(
      (await call(component, { selection: pick("missing") })).content,
    ),
  ).toContain("STALE_SELECTION");
  await writeFile(join(dir, "src/base.css"), "body{margin:0}");
  expect(
    JSON.stringify(
      (await call(component, { selection: pick("count") })).content,
    ),
  ).toContain("STALE_SELECTION");
  expect(existsSync(join(dir, ".editor"))).toBe(false);
});

it("rejects missing and dynamic targets, forbidden imports and client-supplied paths", async () => {
  for (const [code, error] of [
    [start.replace('"next"', '"unknown"'), "NOT_FOUND"],
    [start.replace('"next"', "{target}"), "UNSUPPORTED_LINK"],
    ['import "../../private.ts";' + start, "BUILD_FAILED"],
  ]) {
    await writeFile(join(dir, home), code);
    expect(
      JSON.stringify((await call(html, { artboardId })).content),
    ).toContain(error);
  }
  expect(
    await call(html, { artboardId, path: "elsewhere.html" }),
  ).toMatchObject({ isError: true });
  expect(existsSync(join(dir, ".editor"))).toBe(false);
});

it("refuses a redirected export directory for both formats", async () => {
  await symlink(root, join(dir, ".editor"), "junction");
  for (const result of [
    await call(component, { selection: pick("count") }),
    await call(html, { artboardId }),
  ])
    expect(JSON.stringify(result.content)).toContain("INVALID_PATH");
});
