import { randomUUID } from "node:crypto";
import ts from "typescript";
import { identifier } from "../contracts";
import { previewDocument } from "../preview-runtime/document";

export type Page = {
  id: string;
  name: string;
  background?: string;
  js: string;
  css: string;
};

// Follow actual JSX attributes, never strings in comments or user-visible text.
export function pageLinks(files: Map<string, string>) {
  const links = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && node.name.getText() === "data-design-link") {
      const init = node.initializer;
      const value = init && ts.isJsxExpression(init) ? init.expression : init;
      if (!value || !ts.isStringLiteralLike(value))
        throw Error("UNSUPPORTED_LINK: use a literal data-design-link");
      if (value.text) {
        if (!identifier.safeParse(value.text).success)
          throw Error("INVALID_LINK");
        links.add(value.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  for (const [path, code] of files)
    if (path.endsWith(".tsx"))
      visit(ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true));
  return links;
}

const navigation = `
window.addEventListener("click", event => {
  const target = event.target.closest("[data-design-link]")?.dataset.designLink;
  if (target) {
    event.preventDefault();
    event.stopImmediatePropagation();
    parent.postMessage({page: target}, "*");
  } else if (event.target.closest("a[href]:not([href^='#'])")) {
    event.preventDefault();
  }
}, true);`;

// Page JS runs only in a sandboxed srcdoc, with the same CSP as the preview.
// Serialize the trusted runtime once, even for cyclic multi-page prototypes.
export function standalone(pages: Page[], runtime: string) {
  if (!runtime.trim()) throw Error("MISSING_RUNTIME");
  const slot = randomUUID();
  const entries = pages.map(({ id, name, js, css, background }) => [
    id,
    {
      name,
      html: previewDocument(
        slot,
        navigation + "\n" + js,
        css,
        background ?? "",
      ),
    },
  ]);
  const json = (value: unknown) =>
    JSON.stringify(value).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>Canvas</title><style>body{margin:0}iframe{display:block;border:0;width:100vw;height:100vh}</style>
</head><body><iframe sandbox="allow-scripts"></iframe><script>
const pages = new Map(${json(entries)});
const runtime = ${json(runtime.replace(/<\/script/gi, "<\\/script"))};
const frame = document.querySelector("iframe");
function show() {
  const page = pages.get(location.hash.slice(1)) || pages.values().next().value;
  document.title = frame.title = page.name;
  frame.srcdoc = page.html.replace("${slot}", () => runtime);
}
window.addEventListener("message", event => {
  if (event.source === frame.contentWindow && pages.has(event.data?.page))
    location.hash = event.data.page;
});
window.addEventListener("hashchange", show);
show();
</script></body></html>`;
}
