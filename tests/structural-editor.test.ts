import { it, expect, onTestFinished, vi } from "vitest";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { build } from "esbuild";
import { registerEditor } from "../packages/mcp-server/editor";
import { Store } from "../packages/mcp-server/storage";
import { Previews } from "../packages/preview-runtime/compiler";
import { digest, locate } from "../packages/preview-runtime/markup";

async function openEditor(code: string) {
  const root = await mkdtemp(join(tmpdir(), "Canvas editor "));
  const store = new Store(root);
  const previews = new Previews(build);
  const server = new McpServer({ name: "editor", version: "1" });
  const client = new Client({ name: "test", version: "1" });
  onTestFinished(async () => {
    await client.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  const project = dirname(await store.path());
  const path = "src/pages/Home.tsx";
  const file = join(project, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, code);
  const { layout } = await store.read();
  const board = layout.boards[0];
  board.entry = path;
  const data = await store.update(0, { layout });
  const [preview] = (await previews.state(project, data)).previews;
  const pick = (id: string) => ({
    artboardId: board.id,
    previewRevision: preview.revision,
    key: digest(path + "#" + id),
  });
  registerEditor(server, () => store, previews);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args });
  async function share(selection: unknown) {
    expect((await call("canvas_set_selection", { selection })).isError).toBeFalsy();
    const res = await call("canvas_get_selection");
    const { selectionHash, revision } = res.structuredContent as {
      selectionHash: string;
      revision: number;
    };
    expect(selectionHash).toMatch(/^[a-f0-9]{20}$/);
    const [{ text }] = res.content as { text: string }[];
    expect(text.startsWith(`{"selectionHash":"${selectionHash}"`)).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ selectionHash, revision, stale: false });
    return { expectedRevision: revision, expectedSelectionHash: selectionHash };
  }
  return { store, project, path, file, data, previews, pick, call, share };
}

it("pastes from the inspected TSX revision, refuses stale keys and restores the original file", async () => {
  const code = `export default () => <main><div data-design-id="dest"/><p data-design-id="src"><b>Hello</b></p></main>`;
  const { project, path, file, data, previews, pick, call } = await openEditor(code);
  const paste = (expectedRevision: number) => call("canvas_edit_element", {
    expectedRevision, selection: pick("src"),
    change: { action: "paste", targetKey: pick("dest").key },
  });
  const result = await paste(data.revision);
  expect(result.isError).toBeFalsy();
  const { pasted, undo, revision } = result.structuredContent as {
    pasted: { key: string; previewRevision: string };
    undo: string;
    revision: number;
  };
  const next = await readFile(file, "utf8");
  expect(locate(path, next, pasted.key, "")?.hint.id).toMatch(/^dc-/);
  expect(pasted.previewRevision).toBe((await previews.state(project, data)).previews[0].revision);
  const stale = await paste(revision);
  expect(stale.isError).toBe(true);
  expect(JSON.stringify(stale.content)).toContain("STALE_SELECTION");
  expect(await readFile(file, "utf8")).toBe(next);
  const restored = await call("canvas_restore", { expectedRevision: revision, snapshotId: undo });
  expect(restored.isError).toBeFalsy();
  expect(await readFile(file, "utf8")).toBe(code);
});

it("rejects A after sharing B at the same revision and restores omitted visible text from B", async () => {
  const prefix = "я".repeat(1999);
  const code = `export default ({on}) => <main><button data-design-id="a">A</button><button data-design-id="b">{on ? "${prefix}1" : "${prefix}2"}</button></main>`;
  const { call, pick, share, file, store, data } = await openEditor(code);
  const a = pick("a"), b = pick("b");
  const first = await share(a);
  const otherLabel = await share({ ...b, visible: prefix + "1" });
  const current = await share({ ...b, visible: prefix + "2", instance: 0 });
  const edit = (guard: typeof first, selection: typeof a) =>
    call("canvas_edit_element", { ...guard, selection, change: { text: "Updated" } });
  for (const res of [await edit(first, a), await edit(current, a), await edit(otherLabel, b)]) {
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain("STALE_SELECTION");
  }
  expect((await store.read()).revision).toBe(data.revision);
  expect(await readFile(file, "utf8")).toBe(code);
  expect((await edit(current, b)).isError).toBeFalsy();
  expect(await readFile(file, "utf8")).toBe(code.replace(prefix + "2", "Updated"));
  expect((await call("canvas_get_selection")).structuredContent).toEqual({ selection: null, stale: true });
});

it("prevents a competing share during a guarded edit", async () => {
  const code = `<main><button data-design-id="a">A</button><button data-design-id="b">B</button></main>`;
  const { call, pick, share, previews } = await openEditor(`export default () => ${code}`);
  const selection = pick("a"), guard = await share(selection);
  const state = previews.state.bind(previews);
  let competing = "";
  // Pause at source inspection, between checking the shared pick and writing TSX.
  vi.spyOn(previews, "state").mockImplementationOnce(async (...args) => {
    const other = await call("canvas_set_selection", { selection: pick("b") });
    competing = JSON.stringify(other.content);
    return state(...args);
  });
  const edit = await call("canvas_edit_element", {
    ...guard, selection, change: { style: { fontSize: 24 } },
  });
  expect(competing).toContain("CONFLICT: busy");
  expect(edit.isError).toBeFalsy();
});

it("checks the entire shared group and the requested targets before applying a style", async () => {
  const code = `export default () => <main><b data-design-id="a"/><i data-design-id="b"/><p data-design-id="c"/></main>`;
  const { call, pick, share, file } = await openEditor(code);
  const ab = [pick("a"), pick("b")], ac = [pick("a"), pick("c")];
  const previous = await share({ elements: ab });
  const current = await share({ elements: [{ ...ac[0], visible: "x".repeat(2000) }, ac[1]] });
  const edit = (guard: typeof current, elements: typeof ab) =>
    call("canvas_edit_elements", { ...guard, elements, style: { fontSize: 24 } });
  for (const res of [await edit(previous, ab), await edit(current, ab)]) {
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain("STALE_SELECTION");
  }
  expect(await readFile(file, "utf8")).toBe(code);
  expect((await edit(current, ac)).isError).toBeFalsy();
  const next = await readFile(file, "utf8");
  expect(next.match(/fontSize:24/g)).toHaveLength(2);
  expect(next).toContain('<i data-design-id="b"/>');
});
