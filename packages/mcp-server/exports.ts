import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { z } from "zod";
import { identifier, revision } from "../contracts";
import { Previews, source } from "../preview-runtime/compiler";
import { digest } from "../preview-runtime/markup";
import { folder } from "./editor";
import { Store } from "./storage";
import { componentPackage } from "./export-component";
import { pageLinks, standalone, type Page } from "./export-html";

const common = {
  projectId: identifier.default("nexus"),
  expectedRevision: revision,
};
const hash = z.string().regex(/^[a-f0-9]{20}$/);
const selection = z.strictObject({
  artboardId: identifier,
  key: hash,
  previewRevision: hash,
  instance: z.int().min(0).max(999).optional(),
  visible: z.string().max(2000).default(""),
});
const meta = { ui: { visibility: ["model", "app"] as ("model" | "app")[] } };

// Each request owns its preview cache. A failed build must never fall back to a
// previous output, and another request cannot evict a dependency mid-export.
async function snapshot(store: Store, expected: number, previews: Previews) {
  const project = await store.read();
  if (project.revision !== expected) throw Error("CONFLICT");
  const root = dirname(await store.path());
  const checksums = new Map<string, string>();
  const files = new Map<string, string>();
  let bytes = 0;
  async function page(id: string, selected?: string) {
    const board = project.layout.boards.find((b) => b.id === id);
    if (!board?.entry)
      throw Error(selected ? "STALE_SELECTION" : "NOT_FOUND: " + id);
    const state = await previews.state(root, {
      ...project,
      layout: { ...project.layout, boards: [board] },
    });
    const p = state.previews[0];
    if (p?.error || !p?.revision) throw Error("BUILD_FAILED: " + id);
    if (selected && selected !== p.revision) throw Error("STALE_SELECTION");
    const deps = new Map<string, string>();
    for (const [path, checksum] of previews.dependencies(root, board.entry)) {
      if (!files.has(path)) {
        const code = await source(root, path);
        bytes += Buffer.byteLength(code);
        if (bytes > 16 * 1024 * 1024) throw Error("EXPORT_TOO_LARGE");
        files.set(path, code);
        checksums.set(path, digest(code));
      }
      if (checksums.get(path) !== checksum) throw Error("STALE_SELECTION");
      deps.set(path, files.get(path)!);
    }
    return { board, deps, ...previews.get(root, board.entry, p.revision) };
  }
  async function save(
    extension: "html" | "zip",
    contents: string | Uint8Array,
    details: Record<string, unknown>,
  ) {
    for (const [file, checksum] of checksums)
      if (digest(await source(root, file)) !== checksum)
        throw Error("STALE_SELECTION");
    if ((await store.read()).revision !== expected) throw Error("CONFLICT");
    const prefix = extension === "html" ? "interactive" : "component";
    const path = join(
      await folder(root),
      `${prefix}-${randomUUID()}.${extension}`,
    );
    await writeFile(path, contents, { flag: "wx" });
    const data = { path, revision: expected, ...details };
    return {
      structuredContent: data,
      content: [{ type: "text" as const, text: JSON.stringify(data) }],
    };
  }
  return { page, save };
}

export function registerExports(
  server: McpServer,
  root: string,
  dist = __dirname,
) {
  async function open(id: string, expected: number) {
    const config = join(dist, "workspace.json");
    const { compiler } = JSON.parse(await readFile(config, "utf8"));
    const { build } = createRequire(config)(
      compiler,
    ) as typeof import("esbuild");
    return snapshot(new Store(root, id), expected, new Previews(build));
  }
  registerAppTool(
    server,
    "canvas_export_html",
    {
      _meta: meta,
      description:
        "Write an offline interactive HTML file in .editor. Includes the saved page and pages reachable through literal data-design-link attributes. Navigation resets state. External resources are blocked.",
      inputSchema: z.strictObject({ ...common, artboardId: identifier }),
    },
    async ({ projectId, expectedRevision, artboardId }) => {
      const { page, save } = await open(projectId, expectedRevision);
      const pages: Page[] = [];
      const ids = new Set([artboardId]);
      for (const id of ids) {
        const { board, deps, js, css } = await page(id);
        pages.push({
          id,
          name: board.name ?? id,
          background: board.background,
          js,
          css,
        });
        for (const target of pageLinks(deps)) ids.add(target);
      }
      const runtime = await readFile(join(dist, "runtime.js"), "utf8");
      return save("html", standalone(pages, runtime), {
        artboardId,
        pages: [...ids],
        limitations:
          "Responsive viewport. Saved state only. Page changes remount React. External resources and external links are disabled.",
      });
    },
  );
  registerAppTool(
    server,
    "canvas_export_component",
    {
      _meta: meta,
      description:
        "Write one selected JSX subtree to a React TSX ZIP in .editor. Preserves enclosing props, hooks and module dependencies. Includes global page CSS. Select a direct JSX child or root in a top-level function component, outside loops and conditional expressions.",
      inputSchema: z.strictObject({ ...common, selection }),
    },
    async ({ projectId, expectedRevision, selection: item }) => {
      const { page, save } = await open(projectId, expectedRevision);
      const { deps, css } = await page(item.artboardId, item.previewRevision);
      const { zip, ...details } = componentPackage(deps, item.key, css);
      return save("zip", zip, { artboardId: item.artboardId, ...details });
    },
  );
}
