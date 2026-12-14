import { it, expect } from "vitest";
import {
  change,
  locate,
  instrument,
  remapLinks,
} from "../packages/preview-runtime/markup";
import { transformSync } from "esbuild";
const path = "src/pages/Play.tsx";
const src =
  'export default function Page(){return <section><button data-design-id="go" style={{fontSize:14,...theme}} onClick={go}>{on?"Stop":"Start"}</button><h1>Title<br/><em>Intro</em></h1></section>}';
function pick(code: string, tag: string, visible = "Start") {
  const key = instrument(path, code).match(
    new RegExp("<" + tag + ' data-canvas-key="([^"]+)'),
  )![1];
  return locate(path, code, key, visible)!;
}
it("remaps only actual link attributes in a variant", () => {
  const file = `const sample='data-design-link="home"'; export default ()=> <a data-design-link='home'>Go</a>`;
  const next = remapLinks(path, file, new Map([["home", "copy"]]));
  expect(next).toContain(`sample='data-design-link="home"'`);
  expect(next).toContain('<a data-design-link="copy">');
});
it("edits a conditional label, keeps handler and escapes arbitrary text", () => {
  const code = pick(src, "button").apply(
    change.parse({ style: { fontSize: 24 }, text: '<b>{x}"' }),
  );
  expect(code).toContain("onClick={go}");
  expect(code).toContain("...theme");
  expect(code).toContain('?"Stop"');
  expect(code).not.toContain("fontSize:14");
  expect(() => transformSync(code, { loader: "tsx" })).not.toThrow();
});
it("keeps nested JSX and uses unique ids for duplicated descendants", () => {
  const code = pick(src, "h1").apply(change.parse({ text: "Welcome" }));
  expect(code).toContain("<br/><em>Intro</em>");
  const copy = pick(code, "h1").apply(change.parse({ action: "duplicate" }));
  expect(instrument(path, copy).match(/<h1 /g)).toHaveLength(2);
  expect(
    pick(copy, "h1")
      .apply(change.parse({ action: "delete" }))
      .match(/<h1 /g),
  ).toHaveLength(1);
});
it("inserts into a container and refuses structural removal of the root", () => {
  const section = pick(src, "section");
  expect(
    section.apply(change.parse({ action: "insertText", text: "intro" })),
  ).toContain('{"intro"}');
  expect(() => section.apply(change.parse({ action: "delete" }))).toThrow();
});
it("blocks script, arbitrary CSS, remote and spoofed images", () => {
  for (const data of [
    { script: "x" },
    { style: { backgroundImage: "url(https://example.com)" } },
    { image: "https://example.com" },
    { image: "data:image/svg+xml;base64,YQ==" },
  ])
    expect(change.safeParse(data).success).toBe(false);
  expect(() =>
    pick(src, "section").apply(
      change.parse({
        action: "insertPhoto",
        image: "data:image/png;base64,YQ==",
      }),
    ),
  ).toThrow("INVALID_IMAGE");
});
it("keeps explicit keys stable across unrelated source inserts", () => {
  const original = instrument(path, src).match(
    /<button data-canvas-key="([^"]+)/,
  )![1];
  expect(
    locate(path, src.replace("<section>", "<section><div/>"), original, "Start")
      ?.hint.id,
  ).toBe("go");
  expect(locate(path, src, "00000000000000000000", "Start")).toBeUndefined();
});
function keyFor(tag: string, code = src) {
  return instrument(path, code).match(
    new RegExp("<" + tag + ' data-canvas-key="([^"]+)'),
  )![1];
}
it("moves complete siblings in both directions preserving handlers", () => {
  const a = pick(src, "button").apply({
    action: "after",
    targetKey: keyFor("h1"),
  });
  const b = pick(src, "h1").apply({
    action: "before",
    targetKey: keyFor("button"),
  });
  expect(a).toEqual(b);
  expect(a).toContain("</h1><button");
  expect(a).toContain("onClick={go}");
  expect(() => transformSync(a, { loader: "tsx" })).not.toThrow();
});
it("rejects invalid reorder destinations", () => {
  for (const key of [keyFor("button"), keyFor("section"), "00000000000000000000"]) {
    expect(() =>
      pick(src, "button").apply({ action: "before", targetKey: key }),
    ).toThrow();
  }
});
const subtree = `<article data-design-id="card"><button onClick={go} data-design-id='ok'><span>OK</span></button>{on && <img src={src}/>}</article>`;
const page = `export default () => <main><header/><section>${subtree}</section><footer><p>End</p></footer></main>`;
it("moves nested subtrees across parents, before and after a sibling or inside an empty container", () => {
  const card = pick(page, "article");
  for (const [action, dest, expected] of [
    ["before", "p", `<footer>${subtree}<p>End</p></footer>`],
    ["after", "p", `<footer><p>End</p>${subtree}</footer>`],
    ["inside", "footer", `<footer><p>End</p>${subtree}</footer>`],
    ["inside", "header", `<header>${subtree}</header>`],
  ] as const) {
    const next = card.apply(change.parse({ action, targetKey: keyFor(dest, page) }));
    expect(next).toContain(expected);
    expect(next).toContain("<section></section>");
    expect(keyFor("article", next)).toBe(keyFor("article", page));
    expect(() => transformSync(next, { loader: "tsx" })).not.toThrow();
  }
});
it("can move a layer out of a fragment and beside its former parent", () => {
  const code = `const a = <main><div><><br/></></div></main>`;
  const result = pick(code, "br").apply({ action: "before", targetKey: keyFor("div", code) });
  expect(result).toContain("<main><br/><div><></></div></main>");
});
it("pastes the complete saved subtree with new stable ids on every layer and supports another paste", () => {
  let key = "";
  const pasted = pick(page, "article").apply(
    change.parse({ action: "paste", targetKey: keyFor("header", page) }),
    (k) => { key = k; },
  );
  expect(pasted).toContain(`<section>${subtree}</section>`);
  const clone = locate(path, pasted, key, "")!;
  expect(clone.hint.tag).toBe("article");
  expect(clone.hint.id).toMatch(/^dc-/);
  const again = clone.apply({ action: "pasteAfter", targetKey: key });
  const ids = Array.from(again.matchAll(/data-design-id=["']([^"']+)/g), (m) => m[1]);
  expect(ids).toHaveLength(10);
  expect(new Set(ids).size).toBe(ids.length);
  expect(again.match(/onClick=\{go\}/g)).toHaveLength(3);
  expect(again.match(/\{on && <img /g)).toHaveLength(3);
  expect(again).toContain("</article><article");
  expect(() => transformSync(instrument(path, again), { loader: "tsx" })).not.toThrow();
});
it("rejects cycles, invalid containers, roots, expression siblings and moves across function scopes", () => {
  for (const [action, from, to] of [
    ["inside", "section", "article"],
    ["before", "article", "span"],
    ["after", "article", "button"],
    ["paste", "article", "article"],
    ["pasteAfter", "article", "span"],
    ["inside", "article", "p"],
    ["paste", "button", "img"],
    ["before", "button", "main"],
    ["after", "button", "img"],
    ["inside", "img", "header"],
  ] as const) {
    expect(() => pick(page, from).apply({ action, targetKey: keyFor(to, page) })).toThrow();
  }
  const code = `const A = () => <main><div>{items.map(x => <li><b>{x}</b></li>)}</div><p/></main>; const B = () => <aside/>`;
  for (const [from, to] of [["b", "div"], ["p", "aside"]]) {
    expect(() => pick(code, from).apply({ action: "inside", targetKey: keyFor(to, code) })).toThrow(/области видимости/);
  }
});
it("rejects missing or foreign targets, extra payloads and containers with explicit HTML", () => {
  const code = `const el = <><div dangerouslySetInnerHTML={{__html: html}}/><p/></>`;
  const targetKey = keyFor("div", code);
  expect(() => pick(code, "p").apply({ action: "paste", targetKey })).toThrow(/атрибутом/);
  expect(() => pick(code, "p").apply({ action: "inside", targetKey: keyFor("article", page) })).toThrow(/TSX/);
  for (const request of [
    { action: "paste" }, { action: "inside", targetKey: "bad" },
    { action: "paste", targetKey, text: "<b/>" },
    { action: "pasteAfter", targetKey, code: "<b/>" },
  ]) expect(change.safeParse(request).success).toBe(false);
});
it("keeps block layers out of inline text, table rows and lists", () => {
  const code = `const el = <><div/><p><em>Label</em></p><table><tbody><tr><td/></tr></tbody></table><ul/></>`;
  for (const target of ["em", "td", "ul"]) {
    expect(() => pick(code, "div").apply({
      action: target === "ul" ? "inside" : "after",
      targetKey: keyFor(target, code),
    })).toThrow(/Нельзя вложить/);
  }
});
