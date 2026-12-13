import ts from "typescript";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

export const digest = (v: string) =>
  createHash("sha256").update(v).digest("hex").slice(0, 20);
const px = z.number().min(0).max(5000);
const offset = z.number().min(-5000).max(5000);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const styles = z
  .strictObject({
    fontSize: px,
    fontFamily: z.enum([
      "Arial",
      "Georgia",
      "Verdana",
      "Tahoma",
      "monospace",
      "system-ui",
      "Times New Roman",
    ]),
    fontWeight: z.number().int().min(100).max(900),
    lineHeight: px,
    letterSpacing: offset,
    textAlign: z.enum(["left", "center", "right", "justify"]),
    color,
    backgroundColor: z.union([color, z.literal("transparent")]),
    width: z.union([px, z.enum(["auto", "fit-content", "100%"])]),
    height: z.union([px, z.enum(["auto", "fit-content", "100%"])]),
    minHeight: px,
    minWidth: px,
    flexGrow: z.number().min(0).max(100),
    position: z.enum(["static", "relative", "absolute", "sticky", "fixed"]),
    visibility: z.enum(["visible", "hidden"]),
    overflow: z.enum(["visible", "hidden", "auto", "scroll", "clip"]),
    paddingTop: px,
    paddingRight: px,
    paddingBottom: px,
    paddingLeft: px,
    borderTopLeftRadius: px,
    borderTopRightRadius: px,
    borderBottomLeftRadius: px,
    borderBottomRightRadius: px,
    padding: px,
    margin: offset,
    gap: px,
    borderRadius: px,
    borderWidth: px,
    borderColor: color,
    borderStyle: z.enum(["solid", "dashed", "dotted", "none"]),
    opacity: z.number().min(0).max(1),
    display: z.enum([
      "block",
      "inline-block",
      "flex",
      "grid",
      "inline-flex",
      "inline",
    ]),
    flexDirection: z.enum(["row", "column"]),
    justifyContent: z.enum([
      "flex-start",
      "center",
      "flex-end",
      "space-between",
    ]),
    alignItems: z.enum(["stretch", "center", "flex-start", "flex-end"]),
    gridTemplateColumns: z.string().regex(/^repeat\(([1-9]|1[0-2]), 1fr\)$/),
    boxShadow: z.enum([
      "none",
      "0 4px 16px #00000026",
      "0 12px 40px #00000040",
    ]),
    objectFit: z.enum(["cover", "contain", "fill", "none"]),
    objectPosition: z.string().regex(/^(100|[0-9]{1,2})% (100|[0-9]{1,2})%$/),
    translate: z.string().regex(/^-?\d{1,4}px -?\d{1,4}px$/),
  })
  .partial();
export const change = z.strictObject({
  action: z
    .enum([
      "edit",
      "duplicate",
      "before",
      "after",
      "delete",
      "insertPhoto",
      "insertText",
      "insertButton",
    ])
    .default("edit"),
  text: z.string().max(2000).optional(),
  link: z
    .string()
    .regex(/^(?:[a-z][a-z0-9-]{0,39})?$/)
    .optional(),
  href: z
    .string()
    .max(2048)
    .refine((v) => v === "" || (/^https?:\/\//i.test(v) && URL.canParse(v)))
    .optional(),
  targetKey: z
    .string()
    .regex(/^[a-f0-9]{20}$/)
    .optional(),
  alt: z.string().max(300).optional(),
  style: styles.optional(),
  image: z
    .string()
    .max(160000)
    .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
    .optional(),
});
type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
function attr(n: Opening, key: string) {
  return n.attributes.properties.find(
    (a): a is ts.JsxAttribute =>
      ts.isJsxAttribute(a) && a.name.getText() === key,
  );
}
function literal(n: ts.Node | undefined) {
  return n && ts.isStringLiteral(n) ? n.text : undefined;
}
function parse(path: string, code: string) {
  const file = ts.createSourceFile(
    path,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const nodes = new Map<string, Opening>();
  function visit(n: ts.Node) {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText();
      if (/^[a-z]/.test(tag)) {
        const explicit = literal(attr(n, "data-design-id")?.initializer);
        const key = digest(path + "#" + (explicit || tag + ":" + nodes.size));
        if (nodes.has(key)) throw Error("Duplicate data-design-id in " + path);
        nodes.set(key, n);
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(file);
  return nodes;
}
export function remapLinks(
  path: string,
  code: string,
  ids: Map<string, string>,
) {
  for (const node of [...parse(path, code).values()].reverse()) {
    const init = attr(node, "data-design-link")?.initializer;
    const dest = ids.get(literal(init) ?? "");
    if (init && dest)
      code =
        code.slice(0, init.getStart()) +
        JSON.stringify(dest) +
        code.slice(init.end);
  }
  return code;
}
export function instrument(path: string, code: string) {
  if (!path.endsWith(".tsx")) return code;
  for (const [key, n] of [...parse(path, code)].reverse()) {
    const at = n.tagName.end;
    code =
      code.slice(0, at) + ' data-canvas-key="' + key + '"' + code.slice(at);
  }
  return code;
}
function textNode(el: ts.JsxElement, visible: string) {
  for (const child of el.children) {
    if (ts.isJsxText(child) && child.text.trim()) return child;
    if (ts.isJsxExpression(child) && child.expression) {
      const e = child.expression;
      if (ts.isStringLiteral(e)) return e;
      if (ts.isConditionalExpression(e))
        for (const branch of [e.whenTrue, e.whenFalse])
          if (ts.isStringLiteral(branch) && visible.startsWith(branch.text))
            return branch;
    }
  }
}
export function locate(
  path: string,
  code: string,
  key: string,
  visible: string,
) {
  const nodes = parse(path, code),
    open = nodes.get(key)!;
  if (!open) return;
  const el = ts.isJsxOpeningElement(open) ? open.parent : open;
  const txt = ts.isJsxElement(el) ? textNode(el, visible) : undefined;
  const tag = open.tagName.getText();
  const hint = {
    path,
    line:
      open.getSourceFile().getLineAndCharacterOfPosition(open.getStart()).line +
      1,
    tag,
    id: literal(attr(open, "data-design-id")?.initializer),
    text: txt?.text.trim(),
    href: literal(attr(open, "href")?.initializer),
    link: literal(attr(open, "data-design-link")?.initializer),
    alt: literal(attr(open, "alt")?.initializer),
  };
  function apply(p: z.infer<typeof change>) {
    const start = el.getStart(),
      end = el.end;
    const edits: { a: number; b: number; value: string }[] = [];
    const replace = (n: ts.Node, value: string) =>
      edits.push({ a: n.getStart(), b: n.end, value });
    const uid = () => "dc-" + randomUUID().slice(0, 12);
    const json = JSON.stringify;
    const attribute = (name: string, value: string) => {
      const a = attr(open, name);
      if (a) replace(a, name + "=" + value);
      else
        edits.push({
          a: open.tagName.end,
          b: open.tagName.end,
          value: " " + name + "=" + value,
        });
    };
    if (p.image) {
      const buf = Buffer.from(p.image.split(",")[1], "base64");
      const type =
        buf.subarray(0, 3).toString("hex") === "ffd8ff"
          ? "jpeg"
          : buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
            ? "png"
            : buf.toString("ascii", 0, 4) === "RIFF" &&
                buf.toString("ascii", 8, 12) === "WEBP"
              ? "webp"
              : "";
      if (!type || !p.image.startsWith("data:image/" + type + ";"))
        throw Error("INVALID_IMAGE");
    }
    if (p.action === "before" || p.action === "after") {
      const dest = nodes.get(p.targetKey ?? "");
      if (!dest || dest === open)
        throw Error("Выберите другой слой в этом файле");
      const other = ts.isJsxOpeningElement(dest) ? dest.parent : dest;
      if (
        other.parent !== el.parent ||
        (!ts.isJsxElement(el.parent) && !ts.isJsxFragment(el.parent))
      )
        throw Error("Перемещение доступно внутри одного JSX-контейнера");
      const at = p.action === "before" ? other.getStart() : other.end;
      const piece = code.slice(start, end);
      return at < start
        ? code.slice(0, at) + piece + code.slice(at, start) + code.slice(end)
        : code.slice(0, start) + code.slice(end, at) + piece + code.slice(at);
    }
    if (p.action === "delete" || p.action === "duplicate") {
      if (!ts.isJsxElement(el.parent) && !ts.isJsxFragment(el.parent))
        throw Error("Выберите вложенный элемент в обычном JSX");
      if (p.action === "delete") return code.slice(0, start) + code.slice(end);
      let copy = code.slice(start, end);
      for (const n of [...nodes.values()].reverse())
        if (n.getStart() >= start && n.end <= end) {
          const id = attr(n, "data-design-id");
          if (id)
            copy =
              copy.slice(0, id.getStart() - start) +
              'data-design-id="' +
              uid() +
              '"' +
              copy.slice(id.end - start);
        }
      return code.slice(0, end) + "\n" + copy + code.slice(end);
    }
    if (p.action.startsWith("insert")) {
      if (
        !ts.isJsxElement(el) ||
        ![
          "section",
          "div",
          "header",
          "main",
          "footer",
          "article",
          "aside",
          "nav",
          "figure",
          "form",
        ].includes(tag)
      )
        throw Error("Выберите контейнер");
      const at = el.closingElement.getStart(),
        id = ' data-design-id="' + uid() + '"';
      if (p.action === "insertPhoto" && !p.image) throw Error("Выберите фото");
      const added =
        p.action === "insertPhoto"
          ? "<img" +
            id +
            ' src="' +
            p.image +
            '" alt={' +
            json(p.alt ?? "") +
            '} style={{width:240,height:160,objectFit:"cover",maxWidth:"100%"}} />'
          : p.action === "insertText"
            ? "<p" + id + ">{" + json(p.text ?? "Текст") + "}</p>"
            : '<button type="button"' +
              id +
              ">{" +
              json(p.text ?? "Кнопка") +
              "}</button>";
      return code.slice(0, at) + added + code.slice(at);
    }
    if (p.href !== undefined) {
      if (tag !== "a") throw Error("NOT_ANCHOR");
      attribute("href", json(p.href));
    }
    if (p.link !== undefined) attribute("data-design-link", json(p.link));
    if (p.text !== undefined) {
      if (!txt)
        throw Error("Динамический текст изменяется в исходнике через Codex");
      replace(txt, ts.isJsxText(txt) ? "{" + json(p.text) + "}" : json(p.text));
    }
    if (p.alt !== undefined || p.image) {
      if (tag !== "img") throw Error("NOT_IMAGE");
      if (p.image) attribute("src", json(p.image));
      if (p.alt !== undefined) attribute("alt", "{" + json(p.alt) + "}");
    }
    if (p.style && Object.keys(p.style).length) {
      const value = attr(open, "style")?.initializer;
      const expr =
        value && ts.isJsxExpression(value) ? value.expression : undefined;
      if (value && !expr) throw Error("Unsupported style");
      const props = { ...p.style } as Record<string, unknown>;
      if (p.style.lineHeight !== undefined)
        props.lineHeight = p.style.lineHeight + "px";
      const keep =
        expr && ts.isObjectLiteralExpression(expr)
          ? expr.properties
              .filter(
                (o) =>
                  !o.name ||
                  !Object.hasOwn(props, literal(o.name) ?? o.name.getText()),
              )
              .map((o) => o.getText())
          : expr
            ? ["...(" + expr.getText() + ")"]
            : [];
      attribute(
        "style",
        "{{" +
          [
            ...keep,
            ...Object.entries(props).map(([k, v]) => k + ":" + json(v)),
          ].join(", ") +
          "}}",
      );
    }
    if (!edits.length) throw Error("Нет изменений");
    if (!attr(open, "data-design-id")) attribute("data-design-id", json(uid()));
    for (const e of edits.sort((a, b) => b.a - a.a))
      code = code.slice(0, e.a) + e.value + code.slice(e.b);
    return code;
  }
  return {
    hint,
    apply,
    snippet: el
      .getText()
      .replace(/data:image\/[^"\x27\s]+/g, "…")
      .slice(0, 12000),
  };
}
