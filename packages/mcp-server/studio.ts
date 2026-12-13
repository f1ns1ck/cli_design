import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, lstat, realpath, writeFile, rm } from "node:fs/promises";
import { identifier, revision, type Layout } from "../contracts";
import { source, type Previews } from "../preview-runtime/compiler";
import { digest, remapLinks } from "../preview-runtime/markup";
import { save, atomic } from "./editor";
import type { Store } from "./storage";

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
const scope = (path: string) =>
  path.match(/^src\/sets\/[^/]+\//)?.[0] ?? "src/";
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
async function ensure(path: string) {
  await mkdir(path).catch((e) => {
    if (e.code !== "EEXIST") throw e;
  });
  if ((await lstat(path)).isSymbolicLink() || (await realpath(path)) !== path)
    throw Error("INVALID_PATH");
}
const filePath =
  /^(?:[A-Za-z0-9_-]{1,60}\/){0,6}[A-Za-z0-9_-]{1,60}\.(?:tsx?|css)$/;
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
      const right = Math.max(
        0,
        ...data.layout.boards.map((b) => b.x + b.w + 120),
      );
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
        const ref = data.layout.boards.find((b) => b.id === a.artboardId);
        if (!ref?.entry) throw Error("NOT_FOUND");
        const prev = scope(ref.entry),
          set = data.layout.boards.filter(
            (b) => b.entry && scope(b.entry) === prev,
          );
        const ids = new Map(set.map((b, i) => [b.id, id + "-" + i]));
        const left = Math.min(...set.map((b) => b.x));
        await previews.state(root, data);
        for (const b of set) {
          boards.push({
            ...b,
            id: ids.get(b.id)!,
            name: ((b.name ?? b.id) + " · " + id.slice(-4)).slice(0, 64),
            entry: prefix + b.entry!.slice(prev.length),
            x: right + b.x - left,
          });
          for (const [path, sum] of previews.dependencies(root, b.entry!)) {
            const key = path.slice(prev.length);
            if (files.has(key)) continue;
            const code = await source(root, path);
            if (
              digest(code) !== sum ||
              !path.startsWith(prev) ||
              !filePath.test(key)
            )
              throw Error("STALE_SELECTION");
            files.set(
              key,
              path.endsWith(".tsx") ? remapLinks(path, code, ids) : code,
            );
          }
        }
      }
      if (!boards.length)
        throw Error(
          "Нужен src/App.tsx или src/pages/Name.tsx с default export",
        );
      if (boards.length + data.layout.boards.length > 40)
        throw Error("Не более 40 рамок");
      if (
        [...files.values()].some((t) => Buffer.byteLength(t) > 440000) ||
        [...files.values()].reduce((n, t) => n + Buffer.byteLength(t), 0) >
          3000000
      )
        throw Error("SOURCE_TOO_LARGE");
      const layout = {
        ...data.layout,
        boards: [...data.layout.boards, ...boards],
      };
      const dir = join(root, prefix.slice(0, -1));
      let created = false;
      try {
        const state = await s.update(
          a.expectedRevision,
          { layout },
          false,
          async (current) => {
            await ensure(join(root, "src"));
            await ensure(join(root, "src", "sets"));
            await mkdir(dir);
            created = true;
            for (const [file, text] of files) {
              const path = join(dir, file);
              await mkdir(dirname(path), { recursive: true });
              await writeFile(path, text, { flag: "wx" });
            }
            const built = await previews.state(root, {
              ...current,
              layout: { ...layout, boards },
            });
            const broken = built.previews.find((p) => p.error);
            if (broken) throw Error(broken.error);
          },
        );
        return reply({ revision: state.revision, boards });
      } catch (e) {
        if (
          created &&
          dirname(dir) === join(root, "src", "sets") &&
          (await realpath(dir)) === dir
        )
          await rm(dir, { recursive: true, force: true });
        throw e;
      }
    },
  );
}
