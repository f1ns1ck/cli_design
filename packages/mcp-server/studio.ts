import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { brief, identifier, revision, type Layout } from "../contracts";
import { source, type Previews } from "../preview-runtime/compiler";
import { digest, remapLinks } from "../preview-runtime/markup";
import { save, atomic } from "./editor";
import type { Store } from "./storage";
import {
  copyBoards,
  filePath,
  publishSets,
  readSet,
  rightOf,
  selectedScope,
} from "./design-sets";
import { directions, generateVariants, isVariantStyle } from "./variants";

const common = {
  projectId: identifier.default("nexus"),
  expectedRevision: revision,
};
const meta = { ui: { visibility: ["app", "model"] as ("app" | "model")[] } };
const reply = (data: Record<string, unknown>) => ({
  structuredContent: data,
  content: [
    { type: "text" as const, text: JSON.stringify(data).slice(0, 2000) },
  ],
});
const name = /^--[a-zA-Z][\w-]{0,62}$/;
const value =
  /^(?:#[\da-fA-F]{6}|-?\d{1,4}(?:\.\d{1,3})?(?:px|rem|em|%|s|ms)?)$/;
export function tokens(css: string) {
  const result = new Map<string, { value: string; start: number }>();
  const masked = css.replace(/\/\*[\s\S]*?\*\//g, (s) => " ".repeat(s.length));
  const block = /(?:^|})\s*:root\s*\{([^{}]*)\}/m.exec(masked);
  if (!block) return result;
  const offset = block.index + block[0].indexOf("{") + 1;
  for (const m of block[1].matchAll(
    /(?:^|;)\s*(--[\w-]+)\s*:\s*([^;{}\s]+)\s*(?=;|$)/g,
  )) {
    if (name.test(m[1]) && value.test(m[2]))
      result.set(m[1], {
        value: m[2],
        start: offset + m.index! + m[0].lastIndexOf(m[2]),
      });
  }
  return result;
}
export function registerStudio(
  server: McpServer,
  store: (id: string) => Store,
  previews: Previews,
) {
  registerAppTool(
    server,
    "canvas_tokens",
    {
      _meta: meta,
      description:
        "Read :root hex and numeric tokens of a frame. To edit, pass one token name, value and returned checksum. Shared CSS changes linked screens.",
      inputSchema: z.strictObject({
        ...common,
        artboardId: identifier,
        patch: z
          .strictObject({
            name: z.string().regex(name),
            value: z.string().regex(value),
            checksum: z.string().length(20),
          })
          .optional(),
      }),
    },
    async (a) => {
      const s = store(a.projectId),
        root = dirname(await s.path()),
        data = await s.read();
      if (data.revision !== a.expectedRevision) throw Error("CONFLICT");
      const b = data.layout.boards.find((b) => b.id === a.artboardId);
      if (!b?.entry) throw Error("NOT_FOUND");
      const before = await previews.state(root, data);
      const healthy = new Set(
        before.previews.filter((p) => !p.error).map((p) => p.id),
      );
      const deps = previews.dependencies(root, b.entry);
      const path =
        [...deps.keys()].find(isVariantStyle) ??
        [...deps.keys()].find((p) => p.endsWith("/tokens.css")) ??
        [...deps.keys()].find((p) => p.endsWith(".css"));
      if (!path) throw Error("Нет подключённого CSS");
      const css = await source(root, path),
        checksum = digest(css),
        items = tokens(css);
      const patch = a.patch;
      if (!patch)
        return reply({
          path,
          checksum,
          items: Array.from(items, ([name, t]) => ({ name, value: t.value })),
        });
      const token = items.get(patch.name);
      if (!token || patch.checksum !== checksum || deps.get(path) !== checksum)
        throw Error("STALE_TOKEN");
      const next =
        css.slice(0, token.start) +
        patch.value +
        css.slice(token.start + token.value.length);
      if (Buffer.byteLength(next) > 440000) throw Error("SOURCE_TOO_LARGE");
      let undo = "";
      const state = await s.update(
        a.expectedRevision,
        {},
        false,
        async (current) => {
          undo = await save(root, current, { [path]: css });
          if ((await source(root, path)) !== css) throw Error("STALE_TOKEN");
          await atomic(join(root, path), next);
          try {
            const built = await previews.state(root, current);
            if (built.previews.some((p) => healthy.has(p.id) && p.error))
              throw Error("BUILD_FAILED");
          } catch (e) {
            if ((await source(root, path)) === next)
              await atomic(join(root, path), css);
            throw e;
          }
        },
      );
      return reply({ revision: state.revision, undo });
    },
  );
  registerAppTool(
    server,
    "canvas_generate_variants",
    {
      _meta: meta,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: true,
      },
      description:
        "Generate independent, styled copies of a local TSX set including all pages, sizes and literal data-design-link targets within the set. Count includes the original (1–4, defaults to brief.variants). Optional directions prioritize editorial (serif split), signal (compact grid) or gallery (spacious centered), with custom names and #RRGGBB accents. Keeps existing concepts. Returns newly created boards and variant mappings, total count and revision.",
      inputSchema: z.strictObject({
        ...common,
        artboardId: identifier,
        count: brief.shape.variants.optional(),
        directions: directions.optional(),
      }),
    },
    async (a) => reply(await generateVariants(store(a.projectId), previews, a)),
  );
  registerAppTool(
    server,
    "canvas_add_set",
    {
      _meta: meta,
      description:
        "Clone a frame's whole design set into independent sources, or import user-selected TSX/TS/CSS files relative to src including pages/*.tsx. Supply exactly one of artboardId or files.",
      inputSchema: z.strictObject({
        ...common,
        artboardId: identifier.optional(),
        files: z
          .array(
            z.strictObject({
              path: z.string().regex(filePath),
              text: z.string().max(440000),
            }),
          )
          .min(1)
          .max(48)
          .optional(),
      }),
    },
    async (a) => {
      if (!!a.artboardId === !!a.files) throw Error("INVALID_INPUT");
      const s = store(a.projectId),
        root = dirname(await s.path()),
        data = await s.read();
      if (data.revision !== a.expectedRevision) throw Error("CONFLICT");
      const id = "v-" + randomUUID().slice(0, 10),
        prefix = "src/sets/" + id + "/";
      const files = new Map<string, string>(),
        boards: Layout["boards"] = [];
      const right = rightOf(data.layout.boards);
      if (a.files) {
        const seen = new Set<string>();
        for (const f of a.files) {
          const lower = f.path.toLowerCase();
          if (
            seen.has(lower) ||
            /(?:^|\/)(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|\/|$)/i.test(
              f.path,
            ) ||
            f.text.includes("\0")
          )
            throw Error("INVALID_FILE");
          seen.add(lower);
          files.set(f.path, f.text);
          const page = /^pages\/([A-Za-z][\w-]{0,59})\.tsx$/.exec(f.path);
          if (page)
            boards.push({
              id: id + "-" + boards.length,
              name: (page[1] + " · " + id.slice(-4)).slice(0, 64),
              entry: prefix + f.path,
              x: right + (boards.length % 4) * 1080,
              y: Math.floor(boards.length / 4) * 900,
              w: 960,
              h: 780,
            });
        }
        if (!boards.length && files.has("App.tsx")) {
          files.set(
            "pages/Imported.tsx",
            'export {default} from "../App.tsx";',
          );
          boards.push({
            id: id + "-0",
            name: "App · " + id.slice(-4),
            entry: prefix + "pages/Imported.tsx",
            x: right,
            y: 0,
            w: 960,
            h: 780,
          });
        }
      } else {
        const base = await readSet(
          previews,
          root,
          data,
          selectedScope(data, a.artboardId!),
        );
        const copy = copyBoards(base, id, right);
        boards.push(...copy.boards);
        for (const [key, code] of base.files)
          files.set(
            key,
            key.endsWith(".tsx")
              ? remapLinks(base.prefix + key, code, copy.ids)
              : code,
          );
      }
      return reply(
        await publishSets(s, previews, root, data, [{ prefix, files, boards }]),
      );
    },
  );
}
