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
function keyFor(tag: string) {
  return instrument(path, src).match(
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
it("rejects invalid reorder destinations and moves between parents", () => {
  for (const key of [keyFor("button"), keyFor("em"), "00000000000000000000"]) {
    expect(() =>
      pick(src, "button").apply({ action: "before", targetKey: key }),
    ).toThrow();
  }
});
