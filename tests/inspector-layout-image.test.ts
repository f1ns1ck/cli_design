import { expect, it } from "vitest";
import { change, instrument, locate } from "../packages/preview-runtime/markup";
import { trackCount } from "../packages/canvas-ui/layout-fields";
import { focalPoint, photo } from "../packages/canvas-ui/image-fields";

const path = "src/pages/Gallery.tsx";
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const webp = "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
function select(src: string, tag: string) {
  const key = instrument(path, src).match(new RegExp(`<${tag} data-canvas-key="([a-f0-9]+)"`))![1];
  return locate(path, src, key, "")!;
}

it("persists image framing on insert and preserves it through replacement and alt-only edits", () => {
  const original = 'export default () => <figure className="gallery" />';
  const alt = 'Пляж "A" {<1>}';
  const inserted = select(original, "figure").apply(change.parse({
    action: "insertPhoto", image: png, alt,
    style: { objectFit: "scale-down", objectPosition: "0% 100%" },
  }));
  expect(inserted).toContain("</figure>");
  expect(inserted).toContain('objectFit:"scale-down"');
  const image = select(inserted, "img");
  expect(image.hint.alt).toBe(alt);
  expect(image.snippet).not.toContain(png);
  const replaced = image.apply(change.parse({ image: webp, style: { objectFit: "cover" } }));
  expect(replaced).toContain(webp);
  expect(replaced).not.toContain(png);
  expect(replaced).toContain('objectPosition:"0% 100%"');
  expect(replaced).toContain('maxWidth:"100%"');
  expect(replaced).not.toContain("scale-down");
  const updated = select(replaced, "img");
  expect(updated.hint.alt).toBe(alt);
  expect(updated.hint.id).toBe(image.hint.id);
  const decorative = updated.apply(change.parse({ alt: "" }));
  expect(select(decorative, "img").hint.alt).toBe("");
  expect(decorative).toContain(webp);
});

it("prevents image inserts into incompatible containers or attribute children", () => {
  for (const src of ["<ul></ul>", "<div children={items} />", "<section dangerouslySetInnerHTML={html} />"]) {
    const element = select(src, src.match(/^<(\w+)/)![1]);
    expect(() => element.apply(change.parse({ action: "insertPhoto", image: png }))).toThrow();
  }
});

it("rejects unsupported and oversized local files before decoding", async () => {
  await expect(photo(new File(["svg"], "x.svg", { type: "image/svg+xml" }))).rejects.toThrow("PNG");
  await expect(photo({ size: 12000001, type: "image/png" } as File)).rejects.toThrow("12");
  expect(focalPoint("0% 100%")).toEqual([0, 100]);
  expect(focalPoint("45.7% 10px")).toEqual([46, 50]);
});

it("writes container and child styles without losing spreads, siblings or other style properties", () => {
  const src = 'export default () => <main style={{...base,display:"block",color:"red"}}><div style={tile} /><aside /></main>';
  const flex = select(src, "main").apply(change.parse({ style: {
    display: "inline-flex", flexDirection: "row-reverse", flexWrap: "wrap-reverse",
    alignItems: "baseline", justifyContent: "space-evenly", alignContent: "space-around",
    columnGap: 18, rowGap: 12,
  } }));
  expect(flex).toContain('...base, color:"red"');
  expect(flex).not.toContain('display:"block"');
  expect(flex).toContain('flexWrap:"wrap-reverse"');
  const child = select(flex, "div").apply(change.parse({ style: {
    flexGrow: 2, flexShrink: 0.5, flexBasis: "45%", order: -1, alignSelf: "center",
  } }));
  expect(child).toContain('...(tile), flexGrow:2, flexShrink:0.5, flexBasis:"45%"');
  expect(child).toContain("order:-1");
  const grid = select(child, "main").apply(change.parse({ style: {
    display: "inline-grid", gridTemplateRows: "repeat(2, auto)",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gridAutoFlow: "column dense",
    gridAutoRows: "120px", gridAutoColumns: "1fr", justifyItems: "stretch",
  } }));
  const placed = select(grid, "div").apply(change.parse({ style: {
    gridColumn: "2 / span 2", gridRow: "1 / -1", justifySelf: "end",
  } }));
  expect(placed).toContain('gridColumn:"2 / span 2"');
  expect(placed).toContain('gridRow:"1 / -1"');
  expect(placed).toContain('gridTemplateColumns:"repeat(4, minmax(0, 1fr))"');
  expect(placed).toContain("<aside />");
});

it("prefers specified tracks and falls back to computed named tracks", () => {
  expect(trackCount("repeat(2, 1fr)", "100px 100px 20px")).toBe(2);
  expect(trackCount("", "[start] 90.5px [left right] 56px [end]")).toBe(2);
  expect(trackCount("none", "120px")).toBe(0);
  expect(trackCount("", "subgrid [a] [b]")).toBe("");
});

it.each([
  { gridTemplateRows: "repeat(13, 1fr)" }, { gridTemplateColumns: "repeat(0, auto)" },
  { gridAutoFlow: "column; display: none" }, { gridAutoRows: "url(foo)" },
  { flexBasis: "101%" }, { flexBasis: "5001px" }, { flexShrink: -1 },
  { gridColumn: "span 0" }, { gridRow: "span 13" }, { order: 1.5 }, { rowGap: -1 },
  { objectPosition: "101% 0%" }, { objectFit: "inherit" },
])("rejects invalid inspector style %o", (style) => {
  expect(change.safeParse({ style }).success).toBe(false);
});
