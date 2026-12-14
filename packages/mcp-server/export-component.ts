import { posix } from "node:path";
import ts from "typescript";
import { strToU8, zipSync } from "fflate";
import { instrument } from "../preview-runtime/markup";

function unsupported(reason: string): never {
  throw Error("UNSUPPORTED_COMPONENT: " + reason);
}

// Resolve the same key the picker saw. Only the compiler-added attribute is
// removed, never a design ID, a data URI or text from the selected element.
function selected(path: string, code: string, key: string) {
  const tagged = instrument(path, code);
  const marker = ` data-canvas-key="${key}"`;
  if (!tagged.includes(marker)) return;
  const keys = / data-canvas-key="[a-f0-9]{20}"/g;
  if (code.match(keys)) unsupported("reserved data-canvas-key in source");
  const file = ts.createSourceFile(path, tagged, ts.ScriptTarget.Latest, true);
  let element: ts.JsxElement | ts.JsxSelfClosingElement | undefined;
  function visit(n: ts.Node) {
    if (
      (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) &&
      tagged.startsWith(marker, n.tagName.end)
    ) {
      element = ts.isJsxOpeningElement(n) ? n.parent : n;
    }
    ts.forEachChild(n, visit);
  }
  visit(file);
  if (!element) return;
  let tree: ts.Node = element;
  while (
    ts.isJsxElement(tree.parent) ||
    ts.isJsxFragment(tree.parent) ||
    ts.isParenthesizedExpression(tree.parent)
  ) {
    tree = tree.parent;
    if (
      ts.isJsxElement(tree) &&
      tree.openingElement.tagName.getText() === "svg"
    )
      unsupported("select the entire SVG");
  }
  // Retain the owner's lexical scope (props, hooks, handlers, imports), changing
  // just what it returns. Do not lift expressions through callbacks or guards.
  let owner = tree.parent;
  if (ts.isReturnStatement(owner)) {
    const block = owner.parent;
    if (
      !ts.isBlock(block) ||
      block.statements.at(-1) !== owner ||
      block.statements
        .slice(0, -1)
        .some(
          (s) =>
            !ts.isVariableStatement(s) &&
            !ts.isExpressionStatement(s) &&
            !ts.isFunctionDeclaration(s) &&
            !ts.isTypeAliasDeclaration(s) &&
            !ts.isInterfaceDeclaration(s),
        )
    )
      unsupported("select JSX in a single unconditional return");
    owner = block.parent;
  }
  let name: string | undefined;
  if (ts.isFunctionDeclaration(owner) && owner.parent === file) {
    if (!owner.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))
      name = owner.name?.text;
  } else if (ts.isArrowFunction(owner) || ts.isFunctionExpression(owner)) {
    const decl = owner.parent;
    if (
      ts.isVariableDeclaration(decl) &&
      ts.isIdentifier(decl.name) &&
      ts.isVariableDeclarationList(decl.parent) &&
      ts.isVariableStatement(decl.parent.parent) &&
      decl.parent.parent.parent === file
    )
      name = decl.name.text;
    else if (
      !ts.isExportAssignment(decl) ||
      decl.parent !== file ||
      decl.isExportEquals
    )
      unsupported("select JSX in a top-level component, outside callbacks");
  } else
    unsupported("select an unconditional JSX subtree in a function component");

  let text =
    tagged.slice(0, tree.getStart()) +
    "(" +
    element.getText() +
    ")" +
    tagged.slice(tree.end);
  if (name) {
    if (text.includes("CanvasSelection"))
      unsupported("reserved name CanvasSelection");
    text += `\nexport { ${name} as CanvasSelection };\n`;
  }
  return {
    path,
    text: text.replace(keys, ""),
    binding: name ? "CanvasSelection" : "default",
  };
}

// Only package modules reached from the selected module within the verified
// preview dependency map. CSS comes from the page bundle, including styles
// imported by ancestors that the component does not import directly.
function collect(files: Map<string, string>, entry: string, text: string) {
  const result: Record<string, string> = {};
  const queue = new Map([[entry, text]]);
  for (const [path, code] of queue) {
    const file = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
    const edits: { start: number; end: number; text: string }[] = [];
    function visit(node: ts.Node) {
      if (
        ts.isImportEqualsDeclaration(node) ||
        ts.isImportTypeNode(node) ||
        (ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            node.expression.getText() === "require"))
      )
        unsupported("use static ES module imports");
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier
      ) {
        const spec = node.moduleSpecifier;
        if (!ts.isStringLiteral(spec)) unsupported("invalid import");
        if (spec.text === "react") return;
        if (!/^\.{1,2}\//.test(spec.text))
          unsupported("only React and local imports are supported");
        let target = posix.join(posix.dirname(path), spec.text);
        if (!posix.extname(target)) {
          target += ".tsx";
          edits.push({
            start: spec.getStart(),
            end: spec.end,
            text: JSON.stringify(spec.text + ".tsx"),
          });
        }
        const dep = files.get(target);
        if (dep === undefined) unsupported("unresolved dependency in " + path);
        if (target.endsWith(".css")) {
          if (!ts.isImportDeclaration(node) || node.importClause)
            unsupported("use side-effect CSS imports");
          edits.push({ start: node.getStart(), end: node.end, text: "" });
        } else if (!queue.has(target)) queue.set(target, dep);
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
    let output = code;
    for (const change of edits.reverse())
      output =
        output.slice(0, change.start) + change.text + output.slice(change.end);
    result[path] = output;
  }
  return result;
}

const limitations =
  "Exports the shared template with its original props, hooks and module code. Includes global page CSS. Supply props and providers, recreate ancestor layout and wire data-design-link in the host app. Live state and instance values are not captured.";

export function componentPackage(
  files: Map<string, string>,
  key: string,
  css: string,
) {
  for (const [path, code] of files) {
    if (!path.endsWith(".tsx")) continue;
    const found = selected(path, code, key);
    if (!found) continue;
    const modules = collect(files, found.path, found.text);
    const entry = "Component.tsx";
    const contents = {
      ...modules,
      [entry]: `import "./styles.css";\nexport { ${found.binding} as default } from "./${path}";\n`,
      "styles.css": css,
      "styles.d.ts": 'declare module "*.css";\n',
      "README.md": `# Selected component\n\nImport the default export from ./Component.tsx in a React 19 project with a TSX and CSS bundler. Use the automatic JSX runtime (jsx = react-jsx) and allowImportingTsExtensions with noEmit. Keep the directory structure. Inspect ${path} for the original props.\n\n${limitations}\n`,
    };
    return {
      zip: zipSync(
        Object.fromEntries(
          Object.entries(contents).map(([k, v]) => [k, strToU8(v)]),
        ),
      ),
      entry,
      source: path,
      limitations,
    };
  }
  throw Error("STALE_SELECTION");
}
