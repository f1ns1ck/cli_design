import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import ts from "typescript";
import { z } from "zod";
import type { Previews } from "../preview-runtime/compiler";
import { digest } from "../preview-runtime/markup";
import {
  copyBoards,
  publishSets,
  readSet,
  rightOf,
  scope,
  selectedScope,
} from "./design-sets";
import type { Store } from "./storage";
import { variantStyle } from "./variant-style";

const preset = z.enum(["editorial", "signal", "gallery"]);
export const directions = z
  .array(
    z.strictObject({
      preset,
      name: z.string().trim().min(1).max(28).optional(),
      accent: z
        .string()
        .regex(/^#[\da-f]{6}$/i)
        .optional(),
    }),
  )
  .max(3)
  .refine(
    (items) => new Set(items.map((d) => d.preset)).size === items.length,
    "Use each preset at most once",
  );

// The source scope survives renames, reordering, edits and project duplication.
// A fresh suffix leaves detached sets on disk safe for layout undo/redo.
const generated =
  /^src\/sets\/g-([a-f0-9]{12})-(editorial|signal|gallery)-[a-f0-9]{8}\/$/;
const family = (prefix: string) => digest(prefix).slice(0, 12);
// A plain canvas_add_set copy keeps the stylesheet name but has a new scope.
export const isVariantStyle = (path: string) =>
  /^src\/sets\/[\w-]+\/canvas-g-[a-f0-9]{12}-[a-z]+-[a-f0-9]{8}\.css$/.test(
    path,
  );

// Parse once per file, not per concept. Recognize both JSX literal forms,
// including links passed to components, without replacing text or handlers.
function linkTemplate(path: string, code: string) {
  const links: { start: number; end: number; id: string }[] = [];
  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && node.name.getText() === "data-design-link") {
      const init = node.initializer;
      const value = init && ts.isJsxExpression(init) ? init.expression : init;
      if (!init || !value || !ts.isStringLiteralLike(value))
        throw Error(
          "UNSUPPORTED_LINK: use a literal data-design-link in " + path,
        );
      links.push({ start: init.getStart(), end: init.end, id: value.text });
    }
    ts.forEachChild(node, visit);
  }
  if (path.endsWith(".tsx") && code.includes("data-design-link"))
    visit(ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true));
  return (ids: Map<string, string>) => {
    let result = "",
      cursor = 0;
    for (const { start, end, id } of links) {
      const target = ids.get(id);
      if (!target) continue;
      result += code.slice(cursor, start) + JSON.stringify(target);
      cursor = end;
    }
    return result + code.slice(cursor);
  };
}

export async function generateVariants(
  store: Store,
  previews: Previews,
  args: {
    artboardId: string;
    expectedRevision: number;
    count?: number;
    directions?: z.infer<typeof directions>;
  },
) {
  const data = await store.read();
  if (data.revision !== args.expectedRevision) throw Error("CONFLICT");
  const selected = selectedScope(data, args.artboardId);
  const scopes = new Map<string, number>();
  for (const board of data.layout.boards) {
    if (!board.entry) continue;
    const prefix = scope(board.entry);
    scopes.set(prefix, (scopes.get(prefix) ?? 0) + 1);
  }
  const parent = generated.exec(selected)?.[1];
  const base = parent
    ? [...scopes.keys()].find((s) => family(s) === parent)
    : selected;
  if (!base) throw Error("NOT_FOUND: original page set");
  const key = family(base);
  const existing = new Set<string>();
  for (const prefix of scopes.keys()) {
    const match = generated.exec(prefix);
    if (match?.[1] === key) existing.add(match[2]);
  }
  const count = 1 + existing.size;
  const needed = (args.count ?? data.brief.variants) - count;
  if (needed <= 0)
    return { revision: data.revision, count, boards: [], variants: [] };
  if (data.layout.boards.length + needed * scopes.get(base)! > 40)
    throw Error("Не более 40 рамок");

  const custom = new Map(args.directions?.map((d) => [d.preset, d]));
  const order = new Set([...custom.keys(), ...preset.options]);
  const plan = [...order].filter((p) => !existing.has(p)).slice(0, needed);
  const root = dirname(await store.path(false));
  const original = await readSet(previews, root, data, base);
  const templates = [...original.files].map(
    ([path, code]) => [path, linkTemplate(path, code)] as const,
  );
  const entries = new Set(
    original.boards.map((b) => b.entry!.slice(base.length)),
  );
  let right = rightOf(data.layout.boards);
  const copies = plan.map((preset) => {
    const setId = `g-${key}-${preset}-${randomUUID().slice(0, 8)}`;
    const name =
      custom.get(preset)?.name ?? preset[0].toUpperCase() + preset.slice(1);
    const { prefix, boards, ids } = copyBoards(original, setId, right, name);
    right = rightOf(boards);
    const css = `canvas-${setId}.css`;
    const files = new Map<string, string>();
    for (const [path, render] of templates) {
      const style = entries.has(path) ? `\nimport "../${css}";\n` : "";
      files.set(path, render(ids) + style);
    }
    files.set(
      css,
      variantStyle(preset, data.brief.theme, custom.get(preset)?.accent),
    );
    return {
      prefix,
      boards,
      files,
      variant: {
        setId,
        name,
        preset,
        css: prefix + css,
        boardIds: Object.fromEntries(ids),
      },
    };
  });
  const result = await publishSets(store, previews, root, data, copies);
  return {
    revision: result.revision,
    count: count + copies.length,
    variants: copies.map((c) => c.variant),
    boards: result.boards,
  };
}
