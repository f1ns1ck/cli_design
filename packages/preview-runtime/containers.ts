// Shared between the layer tree and the TSX editor. The server also checks
// the actual JSX parent, scope and attributes before inserting a child.
const containers = new Set([
  "section", "div", "header", "main", "footer", "article", "aside", "nav",
  "figure", "form", "fieldset", "blockquote", "details", "dialog", "li",
  "ul", "ol", "menu", "td", "th", "address", "figcaption",
]);

export const isContainer = (tag: string) => containers.has(tag);
