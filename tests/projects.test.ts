import { afterEach, beforeEach, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { initial } from "../packages/contracts";
import { registerProjects } from "../packages/mcp-server/projects";
import { Store } from "../packages/mcp-server/storage";

let root: string, projects: string, client: Client;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "Canvas Галерея ")));
  projects = join(root, ".design-canvas", "projects");
  const server = new McpServer({ name: "gallery", version: "test" });
  registerProjects(server, root);
  client = new Client({ name: "test", version: "test" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
});
afterEach(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
});
const call = (name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ name, arguments: args });
const duplicate = {
  projectId: "original",
  expectedRevision: 1,
  newProjectId: "copy",
  name: "Копия",
};

it("lists only saved, valid projects and supplies display names and geometry", async () => {
  expect((await call("canvas_list_projects")).structuredContent).toEqual({
    projects: [],
  });
  expect(await readdir(root)).toEqual([]);
  await new Store(root).read();
  await new Store(root, "zero").update(
    0,
    {
      name: "  Empty  ",
      layout: { boards: [], camera: null },
    },
    true,
  );
  await new Store(root, "alpha").update(0, {}, true);
  await writeFile(await new Store(root, "broken").path(), "{");
  await writeFile(
    await new Store(root, "wrong").path(),
    JSON.stringify(initial),
  );
  const outside = join(root, "outside");
  await mkdir(outside);
  await writeFile(
    join(outside, "project.json"),
    JSON.stringify({ ...initial, id: "linked" }),
  );
  await symlink(outside, join(projects, "linked"), "junction");
  expect((await call("canvas_list_projects")).structuredContent).toEqual({
    projects: [
      {
        id: "alpha",
        name: "alpha",
        revision: 1,
        brief: initial.brief,
        boards: initial.layout.boards,
        boardCount: 2,
      },
      {
        id: "zero",
        name: "Empty",
        revision: 1,
        brief: initial.brief,
        boards: [],
        boardCount: 0,
      },
    ],
  });
});

it("renames in place, checks revision and preserves the display name through saves", async () => {
  const store = new Store(root, "original");
  const data = await store.update(0, {}, true);
  const rename = (name: string) =>
    call("canvas_rename_project", {
      projectId: data.id,
      expectedRevision: data.revision,
      name,
    });
  expect((await rename("   ")).isError).toBe(true);
  expect((await rename("x".repeat(65))).isError).toBe(true);
  const expected = { ...data, name: "Бренд / Dark", revision: 2 };
  expect((await rename("  Бренд / Dark ")).structuredContent).toEqual(expected);
  expect((await rename("stale")).isError).toBe(true);
  expect(await readdir(projects)).toEqual([data.id]);
  expect(await store.read()).toEqual(expected);
  expect((await store.update(2, { layout: initial.layout })).name).toBe(
    expected.name,
  );
});

it("duplicates full layout, detached and linked pages, design sets and binary assets independently", async () => {
  const store = new Store(root, "original");
  const layout = structuredClone(initial.layout);
  layout.boards[0].entry = "src/pages/Home.tsx";
  layout.boards[1].entry = "src/sets/v-a/pages/Pricing.tsx";
  layout.camera = { x: -20, y: 3, zoom: 1.2 };
  layout.annotations = [{ id: "a", kind: "line", x1: 0, y1: 0, x2: 5, y2: 7 }];
  await store.update(0, { name: "Source", layout }, true);
  const data = await store.update(1, {
    brief: { ...initial.brief, prompt: "Example" },
  });
  const files = {
    "src/pages/Home.tsx": '<a data-design-link="pricing"/>',
    "src/pages/Detached.tsx": "detached",
    "src/tokens.css": ":root{}",
    "src/sets/v-a/pages/Pricing.tsx": "variant",
    "src/sets/v-a/shared/data.ts": "export const price = 1",
    "src/sets/history/pages/Old.tsx": "another design set",
    "assets/images/Лого 1.png": Buffer.from([0, 255, 8, 1]),
    "DESIGN.md": "Style guide",
  };
  const skip = [
    ".editor/undo.json",
    "snapshots/1",
    "cache/app.js",
    "src/.cache/app",
    "src/tokens.css.lock",
    "src/page.tmp",
  ];
  const source = dirname(await store.path());
  for (const [file, contents] of Object.entries({
    ...files,
    ...Object.fromEntries(skip.map((key) => [key, "ignored"])),
  })) {
    const path = join(source, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
  expect((await call("canvas_duplicate_project", duplicate)).isError).toBe(
    true,
  );
  expect(await readdir(projects)).toEqual([data.id]);
  const args = { ...duplicate, expectedRevision: 2 };
  await expect(new Store(root, "copy").read()).rejects.toThrow("NOT_FOUND");
  const expected = { ...data, id: "copy", name: args.name, revision: 1 };
  expect(
    (await call("canvas_duplicate_project", args)).structuredContent,
  ).toEqual(expected);
  const copy = new Store(root, "copy");
  expect(await copy.read()).toEqual(expected);
  const destination = dirname(await copy.path());
  for (const [file, contents] of Object.entries(files)) {
    const path = join(destination, file);
    expect(await readFile(path)).toEqual(Buffer.from(contents));
    await writeFile(path, "changed");
    expect(await readFile(join(source, file))).toEqual(Buffer.from(contents));
  }
  for (const file of skip)
    await expect(readFile(join(destination, file))).rejects.toMatchObject({
      code: "ENOENT",
    });
  expect((await call("canvas_duplicate_project", args)).isError).toBe(true);
  expect(await readFile(join(destination, "DESIGN.md"), "utf8")).toBe(
    "changed",
  );
  expect(await store.read()).toEqual(data);
});

it("rejects linked or oversized files and cleans staging directories and locks", async () => {
  const store = new Store(root, "original");
  await store.update(0, {}, true);
  const dir = dirname(await store.path());
  const outside = join(root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "file"), "private");
  await mkdir(join(dir, "src"));
  const unsafe = join(dir, "src", "linked");
  await symlink(outside, unsafe, "junction");
  await expect(store.duplicate(1, "copy", "copy")).rejects.toThrow(
    "INVALID_PATH",
  );
  await rm(unsafe, { recursive: true });
  await link(join(outside, "file"), unsafe);
  await expect(store.duplicate(1, "copy", "copy")).rejects.toThrow(
    "INVALID_FILE",
  );
  await rm(unsafe);
  await writeFile(join(dir, "src", "large.tsx"), Buffer.alloc(440001));
  await expect(store.duplicate(1, "copy", "copy")).rejects.toThrow(
    "SOURCE_TOO_LARGE",
  );
  expect(await readdir(projects)).toEqual([store.id]);
  expect(await readFile(join(outside, "file"), "utf8")).toBe("private");
  expect((await store.update(1, {})).revision).toBe(2);
});

it("honors the source lock and publishes only one winner for competing copies", async () => {
  const a = new Store(root, "a"),
    b = new Store(root, "b");
  await a.update(0, {}, true);
  await b.update(0, {}, true);
  await a.update(1, {}, false, async () => {
    await expect(a.duplicate(1, "busy", "Busy")).rejects.toThrow(
      "CONFLICT: busy",
    );
  });
  const winners = (
    await Promise.allSettled([
      a.duplicate(2, "copy", "From A"),
      b.duplicate(1, "copy", "From B"),
    ])
  ).filter((result) => result.status === "fulfilled");
  expect(winners).toHaveLength(1);
  expect(await new Store(root, "copy").read()).toEqual(winners[0].value);
  expect((await readdir(projects)).sort()).toEqual(["a", "b", "copy"]);
});
