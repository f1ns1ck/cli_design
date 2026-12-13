import { execFileSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  realpathSync,
  cpSync,
  readdirSync,
  mkdirSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
if (
  process.platform !== "win32" ||
  process.arch !== "x64" ||
  Number(process.versions.node.split(".")[0]) < 22 ||
  (/^22\./.test(process.versions.node) &&
    Number(process.versions.node.split(".")[1]) < 19)
)
  throw Error("Install Node.js 22.19+ x64");
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const root = realpathSync(".");
const bin = execFileSync(
  "powershell.exe",
  [
    "-NoProfile",
    "-Command",
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8;Join-Path (Get-AppxPackage OpenAI.Codex).InstallLocation 'app/resources/codex.exe'",
  ],
  { encoding: "utf8" },
)
  .trim()
  .replace(/^\uFEFF/, "");
const cli = (...args) =>
  execFileSync(bin, args, { encoding: "utf8", maxBuffer: 8000000 });
const match = JSON.parse(
  cli("plugin", "marketplace", "list", "--json"),
).marketplaces.find((m) => m.name === "canvas-local");
if (match && realpathSync(match.root) !== root)
  throw Error("Existing canvas-local. Update inside " + match.root);
const { version } = JSON.parse(
  readFileSync("plugin/.codex-plugin/plugin.json", "utf8"),
);
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid release");
const runtime = join(root, "runtime", version);
const compiler = realpathSync(join(runtime, "esbuild/lib/main.js")),
  playwright = realpathSync(join(runtime, "playwright-core/index.js"));
writeFileSync(
  "plugin/dist/workspace.json",
  JSON.stringify({ root, compiler, playwright }),
);
const cache = join(
  process.env.CODEX_HOME || join(homedir(), ".codex"),
  "plugins/cache/canvas-local/ai-design-canvas",
  version,
);
function verify() {
  for (const file of readdirSync("plugin", { recursive: true })) {
    const src = join("plugin", file);
    if (
      lstatSync(src).isFile() &&
      !readFileSync(src).equals(readFileSync(join(cache, file)))
    )
      throw Error("Release mismatch: " + file);
  }
}
if (existsSync(cache)) verify();
for (const path of [".design-canvas", ".design-canvas/projects"]) {
  if (!existsSync(path)) mkdirSync(path);
  if (
    lstatSync(path).isSymbolicLink() ||
    realpathSync(path) !== join(root, path)
  )
    throw Error("Unsafe project path");
}
const dest = ".design-canvas/projects/nexus";
if (!existsSync(dest))
  cpSync("sample", dest, { recursive: true, errorOnExist: true, force: false });
if (!match) console.log(cli("plugin", "marketplace", "add", root));
console.log(cli("plugin", "add", "ai-design-canvas@canvas-local"));
verify();
execFileSync(process.execPath, ["scripts/check-codex.mjs", bin], {
  stdio: "inherit",
});
console.log("Verified", version, root);
