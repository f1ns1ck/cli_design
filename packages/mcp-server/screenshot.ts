import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { folder } from "./editor";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Store } from "./storage";
import type { Previews } from "../preview-runtime/compiler";
import { previewDocument } from "../preview-runtime/document";
import { identifier } from "../contracts";
import { z } from "zod";
import { dirname, join } from "node:path";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import type { ChromiumBrowser } from "playwright-core";

function executable() {
  const cache = join(
    process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
    "ms-playwright",
  );
  if (process.platform === "win32" && existsSync(cache)) {
    for (const name of readdirSync(cache)
      .filter((n) => /^chromium_headless_shell-\d+$/.test(n))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))) {
      const path = join(
        cache,
        name,
        "chrome-headless-shell-win64",
        "chrome-headless-shell.exe",
      );
      if (existsSync(path)) return path;
    }
  }
  if (process.platform === "win32")
    for (const folder of [
      process.env["ProgramFiles(x86)"],
      process.env.ProgramFiles,
    ]) {
      if (!folder) continue;
      const edge = join(folder, "Microsoft/Edge/Application/msedge.exe");
      if (existsSync(edge)) return edge;
    }
}
export function registerScreenshot(
  server: McpServer,
  storeFor: (id: string) => Store,
  previews: Previews,
) {
  let busy = false;
  const schema = z.strictObject({
    projectId: identifier.default("nexus"),
    artboardId: identifier,
    previewRevision: z.string().optional(),
    key: z
      .string()
      .regex(/^[a-f0-9]{20}$/)
      .optional(),
    instance: z.number().int().min(0).max(999).default(0),
    clip: z
      .strictObject({
        x: z.int().nonnegative(),
        y: z.int().nonnegative(),
        width: z.int().positive(),
        height: z.int().positive(),
      })
      .optional(),
  });
  const exportSchema = z.strictObject({
    projectId: identifier.default("nexus"),
    artboardId: identifier,
    expectedRevision: z.int().nonnegative(),
    format: z.enum(["png", "pdf"]),
  });
  server.registerTool(
    "canvas_get_screenshot",
    {
      description:
        "Offline saved artboard or crop as PNG. Does not capture live state.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: schema,
    },
    (a) => render(a),
  );
  registerAppTool(
    server,
    "canvas_export_frame",
    {
      _meta: { ui: { visibility: ["model", "app"] } },
      description:
        "Export saved artboard as a PNG or a single-page PDF into the project's .editor folder",
      inputSchema: exportSchema,
    },
    (a) =>
      render(
        schema.parse({ projectId: a.projectId, artboardId: a.artboardId }),
        a,
      ),
  );
  async function render(
    a: z.infer<typeof schema>,
    output?: z.infer<typeof exportSchema>,
  ) {
    if (busy) throw Error("BUSY");
    busy = true;
    let browser: ChromiumBrowser | undefined;
    let deadline: NodeJS.Timeout | undefined;
    try {
      const s = storeFor(a.projectId),
        root = dirname(await s.path()),
        data = await s.read();
      const b = data.layout.boards.find((b) => b.id === a.artboardId);
      if (output && data.revision !== output.expectedRevision)
        throw Error("CONFLICT");
      if (!b?.entry) throw Error("NOT_FOUND");
      if (
        a.clip &&
        (a.key ||
          a.clip.x + a.clip.width > b.w ||
          a.clip.y + a.clip.height > b.h)
      )
        throw Error("INVALID_CLIP");
      const check = async () => {
        const p = (await previews.state(root, data)).previews.find(
          (p) => p.id === b.id,
        );
        if (!p?.revision || p.error) throw Error("BUILD_FAILED");
        return p.revision;
      };
      const revision = await check();
      if (a.previewRevision && a.previewRevision !== revision)
        throw Error("STALE_SELECTION");
      const { js, css } = previews.get(root, b.entry, revision);
      const runtime = readFileSync(join(__dirname, "runtime.js"), "utf8");
      const { chromium } = require(
        JSON.parse(readFileSync(join(__dirname, "workspace.json"), "utf8"))
          .playwright,
      ) as typeof import("playwright-core");
      browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        executablePath: executable(),
        timeout: 10000,
      });
      deadline = setTimeout(() => void browser?.close().catch(() => {}), 15000);
      const context = await browser.newContext({
        viewport: { width: b.w, height: b.h },
        offline: true,
        serviceWorkers: "block",
        acceptDownloads: false,
      });
      await context.route("**/*", (r) => r.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      let failed = false;
      page.on("pageerror", () => {
        failed = true;
      });
      await page.setContent(
        '<style>*{border:0;margin:0}iframe{display:block;width:100vw;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
      );
      await page.locator("iframe").evaluate(
        (el, html) => {
          (el as HTMLIFrameElement).srcdoc = html;
        },
        previewDocument(runtime, js, css, b.background ?? ""),
      );
      const frame = page.frameLocator("iframe");
      await frame.locator("#root > *").first().waitFor({ state: "attached" });
      await frame.locator("#root").evaluate(async (root) => {
        await document.fonts.ready;
        await Promise.all(
          [...root.querySelectorAll("img")].map((img) =>
            img.decode().catch(() => {}),
          ),
        );
      });
      if (output?.format === "pdf")
        await page.emulateMedia({ media: "screen" });
      const png =
        output?.format === "pdf"
          ? await page.pdf({
              width: b.w + "px",
              height: b.h + "px",
              pageRanges: "1",
              printBackground: true,
            })
          : a.key
            ? await frame
                .locator('[data-canvas-key="' + a.key + '"]')
                .nth(a.instance)
                .screenshot({ animations: "disabled" })
            : await page.screenshot({ clip: a.clip, animations: "disabled" });
      if (failed) throw Error("RENDER_FAILED");
      if (!output && png.length > 3500000)
        throw Error("IMAGE_TOO_LARGE: use clip");
      if (
        (await s.read()).revision !== data.revision ||
        (await check()) !== revision
      )
        throw Error("STALE_SELECTION");
      if (output) {
        const path = join(
          await folder(root),
          b.id + "-" + randomUUID() + "." + output.format,
        );
        await writeFile(path, png, { flag: "wx" });
        return {
          structuredContent: { path, bytes: png.length },
          content: [{ type: "text" as const, text: path }],
        };
      }
      return {
        content: [
          {
            type: "text" as const,
            text:
              b.id +
              " · " +
              b.w +
              "×" +
              b.h +
              " · " +
              revision +
              " · saved preview",
          },
          {
            type: "image" as const,
            mimeType: "image/png",
            data: png.toString("base64"),
          },
        ],
      };
    } finally {
      clearTimeout(deadline);
      busy = false;
      await browser?.close();
    }
  }
}
