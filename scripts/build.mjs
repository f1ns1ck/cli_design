import { build } from "esbuild";
import { rename, mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { gzipSync } from "node:zlib";

const out = "plugin/dist";
await mkdir(out, { recursive: true });
await writeFile(
  out + "/workspace.json",
  JSON.stringify({
    root: realpathSync("."),
    playwright: realpathSync("node_modules/playwright-core/index.js"),
    compiler: realpathSync("node_modules/esbuild/lib/main.js"),
  }),
);
await copyFile("LICENSE", out + "/LICENSE");
await copyFile("vendor/open-canvas/LICENSE", out + "/OPEN-CANVAS-LICENSE");
const browser = async (entry) =>
  (
    await build({
      entryPoints: [entry],
      platform: "browser",
      bundle: true,
      minify: true,
      write: false,
      legalComments: "inline",
    })
  ).outputFiles[0].text.replaceAll(/<\/script/gi, "<\\/script");
const runtime = await browser("packages/preview-runtime/react.ts");
await writeFile(out + "/runtime.js", runtime);
const app = (await browser("packages/canvas-ui/app.ts")).replace(
  '"__CANVAS_RUNTIME__"',
  () => JSON.stringify(gzipSync(runtime, { level: 9 }).toString("base64")),
);
const skin = await readFile("packages/canvas-ui/canvas.css", "utf8");
const shell = (await readFile("packages/canvas-ui/index.html", "utf8")).replace(
  "/*skin*/",
  () => skin,
);
await writeFile(
  out + "/app.html",
  shell.replace("/*app*/", () => app),
);
await writeFile(out + "/host.js", await browser("packages/canvas-ui/host.ts"));
await build({
  entryPoints: ["packages/mcp-server/server.ts", "scripts/preview.ts"],
  outdir: out,
  entryNames: "[name]",
  outExtension: { ".js": ".cjs" },
  target: "node22",
  platform: "node",
  bundle: true,
  format: "cjs",
  legalComments: "eof",
});
// Desktop watches the marketplace. Publish the release version after all bundles exist.
const manifestPath="plugin/.codex-plugin/plugin.json";
const manifest=JSON.parse(await readFile(manifestPath,"utf8"));
const {version}=JSON.parse(await readFile("package.json","utf8"));
if(manifest.version!==version){
  const tmp=manifestPath+"."+process.pid+".tmp";
  await writeFile(tmp,JSON.stringify({...manifest,version},null,2)+"\n",{flag:"wx"});
  await rename(tmp,manifestPath);
}
