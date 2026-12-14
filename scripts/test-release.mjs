import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve, sep } from "node:path";

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const previousVersion = process.argv[2];
const versionPattern = /^\d+\.\d+\.\d+$/;
assert.ok(
  process.argv.length <= 3,
  "Usage: node scripts/test-release.mjs [previous-version]",
);
assert.match(version, versionPattern);
if (previousVersion !== undefined) {
  assert.match(previousVersion, versionPattern, "Expected a version like 0.6.0");
  assert.ok(
    previousVersion.localeCompare(version, "en", { numeric: true }) < 0,
    `Expected a version older than ${version}, got ${previousVersion}`,
  );
}

const manifest = ".codex-plugin/plugin.json";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
function readRelease(expected) {
  const zip = `releases/AI-Design-Canvas-${expected}-win-x64.zip`;
  const bytes = readFileSync(zip);
  assert.equal(
    sha256(bytes),
    readFileSync(zip + ".sha256", "utf8").trim().split(/\s+/)[0],
    `SHA-256 mismatch for ${zip}`,
  );
  const files = unzipSync(bytes);
  const metadata = files["plugin/" + manifest];
  assert.ok(metadata, `Missing plugin manifest in ${zip}`);
  const plugin = JSON.parse(Buffer.from(metadata).toString("utf8"));
  assert.equal(plugin.version, expected, `Wrong plugin version in ${zip}`);
  return { version: expected, files };
}

const current = readRelease(version);
for (const name of [
  "server.cjs",
  "preview.cjs",
  "host.js",
  "runtime.js",
  "app.html",
]) {
  const path = "plugin/dist/" + name;
  assert.ok(
    current.files[path] && readFileSync(path).equals(current.files[path]),
    `Stale release ${version}: ${path} is missing or differs from the local build`,
  );
}
const previous = previousVersion ? readRelease(previousVersion) : undefined;

const codex = execFileSync(
  "powershell.exe",
  [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8;Join-Path (Get-AppxPackage OpenAI.Codex).InstallLocation 'app/resources/codex.exe'",
  ],
  { encoding: "utf8", timeout: 30000 },
).trim();

function install({ version, files }, cwd, env) {
  for (const [name, data] of Object.entries(files)) {
    const path = resolve(cwd, name);
    assert.ok(
      path.startsWith(cwd + sep) &&
        !name.includes(".design-canvas/") &&
        !name.endsWith("/workspace.json"),
    );
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
  execFileSync(process.execPath, ["scripts/install.mjs"], {
    cwd,
    env,
    stdio: "inherit",
    timeout: 90000,
  });
  const cache = join(
    env.CODEX_HOME,
    "plugins/cache/canvas-local/ai-design-canvas",
    version,
  );
  const installed = JSON.parse(readFileSync(join(cache, manifest), "utf8"));
  assert.equal(installed.version, version, "Wrong installed plugin version");
  // An upgrade can leave both versions in the cache. Check the active server too.
  const info = execFileSync(codex, ["mcp", "get", "design-canvas"], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30000,
  });
  assert.ok(
    info.split(/\r?\n/).some((line) =>
      line.trimEnd().endsWith(cache) || line.includes(cache + sep),
    ),
    `Expected active design-canvas in ${cache}`,
  );
}

const digest = (root) =>
  readdirSync(root, { recursive: true })
    .sort()
    .filter((f) => lstatSync(join(root, f)).isFile())
    .map((f) => [f, sha256(readFileSync(join(root, f)))]);

function testInstall(first) {
  const base = mkdtempSync(resolve(".test-output", "Дизайн тест ")),
    cwd = join(base, "Чистая установка"),
    home = join(base, "Профиль Codex");
  mkdirSync(home);
  const env = { ...process.env, CODEX_HOME: home };
  console.log(`${first.version} -> ${version}`, base);
  install(first, cwd, env);

  const root = join(cwd, ".design-canvas/projects/nexus");
  const state = join(root, "project.json"),
    page = join(root, "src/pages/Home.tsx");
  const data = JSON.parse(readFileSync(state, "utf8"));
  assert.equal(data.layout.boards.length, 4);
  data.revision++;
  data.brief.prompt = "Мой проект";
  data.layout.boards[0].x = -437;
  writeFileSync(state, JSON.stringify(data));
  writeFileSync(
    page,
    readFileSync(page, "utf8") + "\n// сохранённые изменения\n",
  );
  const before = digest(root);
  install(current, cwd, env);
  assert.deepEqual(digest(root), before);
}

mkdirSync(".test-output", { recursive: true });
testInstall(current);
console.log(
  "PASS clean install, isolated Codex, Unicode, restart and reinstall, saved project unchanged",
);
if (previous) {
  testInstall(previous);
  console.log(
    `PASS upgrade ${previous.version} -> ${version}, saved project unchanged`,
  );
}
