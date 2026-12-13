import { spawn, execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const chrome = process.argv[2];
if (!chrome) throw Error("Provide the path to Chromium headless shell");
const root = await realpath(await mkdtemp(join(tmpdir(), "Canvas P0 ")));
const server = spawn(
  process.execPath,
  ["plugin/dist/preview.cjs", "--workspace", root],
  {
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 30000,
  },
);
try {
  const lines = createInterface({ input: server.stdout });
  const { value: url } = await lines[Symbol.asyncIterator]().next();
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url))
    throw Error("Invalid local preview");
  await promisify(execFile)(
    chrome,
    [
      "--headless",
      "--disable-gpu",
      "--window-size=820,760",
      "--virtual-time-budget=5100",
      "--screenshot=" + resolve("docs/p0.png"),
      url,
    ],
    { windowsHide: true, timeout: 20000 },
  );
} finally {
  server.kill();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
