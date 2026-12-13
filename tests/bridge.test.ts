import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { it, expect } from "vitest";
it("binds only loopback, rejects foreign origins, frames and missing credentials", async () => {
  const child = spawn(process.execPath, ["plugin/dist/preview.cjs"], {
    windowsHide: true,
  });
  try {
    const { value } = await createInterface({ input: child.stdout })
      [Symbol.asyncIterator]()
      .next();
    const origin = String(value);
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await fetch(origin)).status).toBe(403);
    const headers = { "Sec-Fetch-Site": "none", "Sec-Fetch-Dest": "document" };
    const html = await (await fetch(origin, { headers })).text();
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain('allow-same-origin');
    const token = html.match(/const sessionKey="([a-f0-9]{48})"/)?.[1];
    expect(!!token).toBe(true);
    const post = (key: string, from: string, name: string) =>
      fetch(origin + "/call", {
        method: "POST",
        headers: {
          "X-Preview": key,
          Origin: from,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name, arguments: {} }),
      });
    expect((await post("", origin, "canvas_ping")).status).toBe(403);
    expect(
      (await post(token!, "https://example.com", "canvas_ping")).status,
    ).toBe(403);
    expect((await post(token!, origin, "arbitrary")).status).toBe(403);
    expect(
      (await (await post(token!, origin, "canvas_ping")).json())
        .structuredContent.pong,
    ).toBe(true);
  } finally {
    child.kill();
  }
});
