import { zipSync } from "fflate";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { join, dirname, basename } from "node:path";
import { tmpdir } from "node:os";
if (process.platform !== "win32" || process.arch !== "x64")
  throw Error("Windows x64 required");
const require = createRequire(import.meta.url);
const version = require("../package.json").version;
const files = {};
function add(path, dest = path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw Error(path);
  if (stat.isDirectory()) {
    for (const f of readdirSync(path))
      if (f !== "node_modules" && f !== ".editor")
        add(join(path, f), dest + "/" + f);
  } else files[dest] = readFileSync(path);
}
for (const f of [
  ".agents/plugins/marketplace.json",
  "plugin/.mcp.json",
  "plugin/.codex-plugin/plugin.json",
  "plugin/skills",
  "scripts/check-codex.mjs",
  "LICENSE",
  "docs/windows.md",
  "scripts/install.mjs",
  "Install.cmd",
])
  add(f);
for (const f of [
  "server.cjs",
  "preview.cjs",
  "host.js",
  "runtime.js",
  "app.html",
  "LICENSE",
  "OPEN-CANVAS-LICENSE",
])
  add("plugin/dist/" + f);
const compiler = require.resolve("esbuild");
const bin = createRequire(compiler).resolve("@esbuild/win32-x64/esbuild.exe");
const lib = "runtime/" + version + "/";
add(dirname(compiler), lib + "esbuild/lib");
for (const f of ["package.json", "LICENSE.md"])
  add(join(dirname(compiler), "..", f), lib + "esbuild/" + f);
add(dirname(bin), lib + "node_modules/@esbuild/win32-x64");
add(dirname(require.resolve("playwright-core")), lib + "playwright-core");
const seed = mkdtempSync(join(tmpdir(), "Canvas release "));
execFileSync(process.execPath, ["scripts/nexus.mjs", seed], {
  stdio: "inherit",
});
add(join(seed, ".design-canvas/projects/nexus"), "sample");
const filename = "releases/AI-Design-Canvas-" + version + "-win-x64.zip";
mkdirSync("releases", { recursive: true });
const bytes = zipSync(files, { level: 5 });
writeFileSync(filename, bytes);
const hash = createHash("sha256").update(bytes).digest("hex");
writeFileSync(filename + ".sha256", hash + "  " + basename(filename) + "\n");
console.log(filename, bytes.length, hash);
