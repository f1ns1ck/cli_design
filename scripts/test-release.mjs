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

import assert from "node:assert/strict";
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const zip = "releases/AI-Design-Canvas-" + version + "-win-x64.zip";
const bytes = readFileSync(zip);
assert.equal(
  createHash("sha256").update(bytes).digest("hex"),
  readFileSync(zip + ".sha256", "utf8").split(" ")[0],
);
mkdirSync(".test-output", { recursive: true });
const base = mkdtempSync(resolve(".test-output", "Дизайн тест ")),
  cwd = join(base, "Чистая установка"),
  home = join(base, "Профиль Codex");
mkdirSync(home);
console.log(base);
const files = unzipSync(bytes);
const install = () => {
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
    env: { ...process.env, CODEX_HOME: home },
    stdio: "inherit",
    timeout: 90000,
  });
};
install();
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
const digest = () =>
  readdirSync(root, { recursive: true })
    .sort()
    .filter((f) => lstatSync(join(root, f)).isFile())
    .map((f) => [
      f,
      createHash("sha256")
        .update(readFileSync(join(root, f)))
        .digest("hex"),
    ]);
const before = digest();
install();
assert.deepEqual(digest(), before);
console.log(
  "PASS clean install, isolated Codex, Unicode, restart and reinstall, saved project unchanged",
);
