import ts from "typescript";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  autoTrack, basis, directions, distribution, flow, imageFits, itemAlignment,
  placement, trackList, wrapping,
} from "./layout-values";
import { isContainer } from "./containers";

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
    flexShrink: z.number().min(0).max(100),
    flexBasis: z.union([px, z.string().regex(basis)]),
    alignSelf: z.enum(["auto", ...itemAlignment]),
    justifySelf: z.enum(["auto", ...itemAlignment]),
    order: z.number().int().min(-999).max(999),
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
    rowGap: px,
    columnGap: px,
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
      "inline-grid",
      "inline",
    ]),
    flexDirection: z.enum(directions),
    flexWrap: z.enum(wrapping),
    justifyContent: z.enum(distribution),
    alignContent: z.enum(distribution),
    alignItems: z.enum(itemAlignment),
    justifyItems: z.enum(itemAlignment),
    gridTemplateColumns: z.union([z.literal("none"), z.string().regex(trackList)]),
    gridTemplateRows: z.union([z.literal("none"), z.string().regex(trackList)]),
    gridAutoRows: z.union([px, z.string().regex(autoTrack)]),
    gridAutoColumns: z.union([px, z.string().regex(autoTrack)]),
    gridAutoFlow: z.enum(flow),
    gridColumn: z.string().regex(placement),
    gridRow: z.string().regex(placement),
    boxShadow: z.enum([
      "none",
      "0 4px 16px #00000026",
      "0 12px 40px #00000040",
    ]),
    objectFit: z.enum(imageFits),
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
      "inside",
      "paste",
      "pasteAfter",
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
}).refine((p) => {
  if (!["before", "after", "inside", "paste", "pasteAfter"].includes(p.action))
    return p.targetKey === undefined;
  return !!p.targetKey &&
    Object.keys(p).every((k) => k === "action" || k === "targetKey");
}, "Укажите только действие и ключ целевого слоя");
type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const uid = () => "dc-" + randomUUID().slice(0, 12);
function attr(n: Opening, key: string) {
  return n.attributes.properties.find(
    (a): a is ts.JsxAttribute =>
      ts.isJsxAttribute(a) && a.name.getText() === key,
  );
}
function literal(n: ts.Node | undefined) {
  return n && ts.isStringLiteral(n) ? n.text : undefined;
}
function scope(n: ts.Node): ts.Node {
  while (
    !ts.isSourceFile(n) && !ts.isFunctionLike(n) &&
    !ts.isBlock(n) && !ts.isClassLike(n) &&
    !ts.isForOfStatement(n) && !ts.isForInStatement(n) && !ts.isForStatement(n)
  )
    n = n.parent;
  return n;
}
function cloneElement(el: ts.JsxElement | ts.JsxSelfClosingElement) {
  const start = el.getStart();
  const text = el.getText();
  const rootId = uid();
  const edits: { a: number; b: number; value: string }[] = [];
  function visit(n: ts.Node) {
    if (ts.isJsxAttribute(n) && n.name.getText() === "data-design-id") return;
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const id = attr(n, "data-design-id");
      if (id || /^[a-z]/.test(n.tagName.getText())) {
        const value = n.getStart() === start ? rootId : uid();
        edits.push({
          a: (id?.getStart() ?? n.tagName.end) - start,
          b: (id?.end ?? n.tagName.end) - start,
          value: (id ? "" : " ") + 'data-design-id="' + value + '"',
        });
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(el);
  let copy = "",
    cursor = 0;
  for (const { a, b, value } of edits.sort((a, b) => a.a - b.a)) {
    copy += text.slice(cursor, a) + value;
    cursor = b;
  }
  return { copy: copy + text.slice(cursor), rootId };
}
const restrictedChildren = new Map([
  ["table", /^(caption|colgroup|thead|tbody|tfoot|tr)$/],
  ["thead", /^tr$/], ["tbody", /^tr$/], ["tfoot", /^tr$/],
  ["tr", /^(td|th)$/], ["colgroup", /^col$/],
  ["select", /^(option|optgroup|hr)$/], ["optgroup", /^option$/],
]);
function checkParent(parent: ts.Node, tag: string) {
  while (ts.isJsxFragment(parent)) parent = parent.parent;
  const open = ts.isJsxElement(parent) ? parent.openingElement : parent;
  if (!ts.isJsxOpeningElement(open) && !ts.isJsxSelfClosingElement(open)) return;
  const name = open.tagName.getText();
  if (attr(open, "dangerouslySetInnerHTML") || attr(open, "children"))
    throw Error("Содержимое контейнера задано атрибутом. Выберите другой слой");
  const allowed = restrictedChildren.get(name);
  if (
    (allowed && !allowed.test(tag)) ||
    (!allowed && /^(caption|colgroup|thead|tbody|tfoot|tr|td|th|col|optgroup)$/.test(tag)) ||
    (/^(ul|ol|menu)$/.test(name) && tag !== "li") ||
    (tag === "li" && !/^(ul|ol|menu)$/.test(name)) ||
    /^(textarea|title|script|style|option|svg)$/.test(name) ||
    (/^(p|h[1-6]|span|button|strong|em|small)$/.test(name) &&
      (isContainer(tag) || /^(p|h[1-6]|table|pre|hr|dl)$/.test(tag))) ||
    (/^(button|a)$/.test(name) && /^(button|a|input|select)$/.test(tag)) ||
    (name === "form" && tag === "form")
  )
    throw Error(`Нельзя вложить <${tag}> в <${name}>. Выберите другой контейнер`);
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
  original: string,
  key: string,
  visible: string,
) {
  const nodes = parse(path, original),
    open = nodes.get(key)!;
  if (!open) return;
  const el = ts.isJsxOpeningElement(open) ? open.parent : open;
  const txt = ts.isJsxElement(el) ? textNode(el, visible) : undefined;
  const alt = attr(open, "alt")?.initializer;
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
    alt: literal(alt && ts.isJsxExpression(alt) ? alt.expression : alt),
  };
  function apply(p: z.infer<typeof change>, pasted?: (key: string) => void, edited?: (key:string)=>void) {
    let code = original;
    const start = el.getStart(),
      end = el.end;
    const edits: { a: number; b: number; value: string }[] = [];
    const replace = (n: ts.Node, value: string) =>
      edits.push({ a: n.getStart(), b: n.end, value });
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
    const copying = p.action === "paste" || p.action === "pasteAfter";
    if (
      copying || p.action === "before" ||
      p.action === "after" || p.action === "inside"
    ) {
      const dest = nodes.get(p.targetKey ?? "");
      if (!dest)
        throw Error("Целевой слой не найден. Выберите слой в том же TSX-файле");
      const other = ts.isJsxOpeningElement(dest) ? dest.parent : dest;
      const inside = p.action === "inside" || p.action === "paste";
      if (dest === open && p.action !== "pasteAfter")
        throw Error("Нельзя поместить слой в самого себя");
      if (other.getStart() > start && other.end <= end)
        throw Error("Нельзя поместить слой в его потомка");
      if (!copying && !ts.isJsxElement(el.parent) && !ts.isJsxFragment(el.parent))
        throw Error("Перемещать можно только прямые дочерние элементы JSX");
      if (scope(el) !== scope(other))
        throw Error("Выберите слой в том же компоненте и области видимости");
      if (
        !inside && !ts.isJsxElement(other.parent) && !ts.isJsxFragment(other.parent)
      )
        throw Error("Выберите соседний слой внутри JSX-контейнера");
      const destTag = dest.tagName.getText();
      if (inside && !isContainer(destTag))
        throw Error("Для вставки внутрь выберите контейнер, например <div> или <section>");
      const parent = inside ? other : other.parent;
      if (parent !== el.parent) checkParent(parent, tag);
      let piece = code.slice(start, end);
      if (copying) {
        const { copy, rootId } = cloneElement(el);
        piece = copy;
        pasted?.(digest(path + "#" + rootId));
      }
      if (inside && ts.isJsxSelfClosingElement(other)) {
        const slash = code.lastIndexOf("/", other.end - 1);
        edits.push({
          a: slash, b: other.end, value: ">" + piece + "</" + destTag + ">",
        });
      } else {
        const at = inside && ts.isJsxElement(other)
          ? other.closingElement.getStart()
          : p.action === "before" ? other.getStart() : other.end;
        edits.push({ a: at, b: at, value: piece });
      }
      if (!copying) edits.push({ a: start, b: end, value: "" });
      // Work backwards in original coordinates. At equal offsets remove first.
      for (const e of edits.sort((a, b) => b.a - a.a || b.b - a.b))
        code = code.slice(0, e.a) + e.value + code.slice(e.b);
      return code;
    }
    if (p.action === "delete" || p.action === "duplicate") {
      if (!ts.isJsxElement(el.parent) && !ts.isJsxFragment(el.parent))
        throw Error("Выберите вложенный элемент в обычном JSX");
      if (p.action === "delete") return code.slice(0, start) + code.slice(end);
      const { copy } = cloneElement(el);
      return code.slice(0, end) + "\n" + copy + code.slice(end);
    }
    if (p.action.startsWith("insert")) {
      if (!isContainer(tag)) throw Error("Выберите контейнер");
      checkParent(el, p.action === "insertPhoto" ? "img" : p.action === "insertText" ? "p" : "button");
      const id = ' data-design-id="' + uid() + '"';
      if (p.action === "insertPhoto" && !p.image) throw Error("Выберите фото");
      const added =
        p.action === "insertPhoto"
          ? "<img" +
            id +
            ' src="' +
            p.image +
            '" alt={' +
            json(p.alt ?? "") +
            '} style={{width:240,height:160,objectFit:' +
            json(p.style?.objectFit ?? "cover") +
            ',objectPosition:' + json(p.style?.objectPosition ?? "50% 50%") +
            ',maxWidth:"100%"}} />'
          : p.action === "insertText"
            ? "<p" + id + ">{" + json(p.text ?? "Текст") + "}</p>"
            : '<button type="button"' +
              id +
              ">{" +
              json(p.text ?? "Кнопка") +
              "}</button>";
      if (ts.isJsxSelfClosingElement(el)) {
        const slash = code.lastIndexOf("/", el.end - 1);
        return code.slice(0, slash) + ">" + added + "</" + tag + ">" + code.slice(el.end);
      }
      const at = el.closingElement.getStart();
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
    if (!attr(open, "data-design-id")) {
      const stable=uid();
      attribute("data-design-id", json(stable));
      edited?.(digest(path+"#"+stable));
    } else edited?.(key);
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
