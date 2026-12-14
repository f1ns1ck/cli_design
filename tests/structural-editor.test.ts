import { it, expect } from "vitest";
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

it("pastes from the inspected TSX revision, refuses stale keys and restores the original file", async () => {
  const root = await mkdtemp(join(tmpdir(), "Canvas paste "));
  const store = new Store(root);
  const previews = new Previews(build);
  const server = new McpServer({ name: "editor", version: "1" });
  const client = new Client({ name: "test", version: "1" });
  try {
    const project = dirname(await store.path());
    const path = "src/pages/Home.tsx";
    const file = join(project, path);
    const code = `export default () => <main><div data-design-id="dest"/><p data-design-id="src"><b>Hello</b></p></main>`;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, code);
    const { layout } = await store.read();
    const board = layout.boards[0];
    board.entry = path;
    const data = await store.update(0, { layout });
    const [preview] = (await previews.state(project, data)).previews;
    const selection = {
      artboardId: board.id,
      previewRevision: preview.revision,
      key: digest(path + "#src"),
    };
    registerEditor(server, () => store, previews);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    const paste = (expectedRevision: number) => client.callTool({
      name: "canvas_edit_element",
      arguments: {
        expectedRevision, selection,
        change: { action: "paste", targetKey: digest(path + "#dest") },
      },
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
    const restored = await client.callTool({
      name: "canvas_restore",
      arguments: { expectedRevision: revision, snapshotId: undo },
    });
    expect(restored.isError).toBeFalsy();
    expect(await readFile(file, "utf8")).toBe(code);
  } finally {
    await client.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
