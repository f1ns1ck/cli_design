import { readFileSync } from "node:fs";
import { join } from "node:path";
import { version } from "../../package.json";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  brief,
  revision,
  uri,
  layout,
  project,
  type Project,
} from "../contracts";
import { registerProjects } from "./projects";
import { registerExports } from "./exports";
import { Store } from "./storage";

const root =
  process.argv[2] === "--workspace"
    ? process.argv[3]
    : JSON.parse(readFileSync(join(__dirname, "workspace.json"), "utf8")).root;
import { dirname } from "node:path";
import { Previews } from "../preview-runtime/compiler";
import { identifier, board, entry } from "../contracts";
const previews = new Previews(
  require(
    JSON.parse(readFileSync(join(__dirname, "workspace.json"), "utf8"))
      .compiler,
  ).build,
);
const projectId = identifier.default("nexus");
const storeFor = (id: string) => new Store(root, id);
const dir = async (s: Store) => dirname(await s.path());
const server = new McpServer({ name: "design-canvas", version });
const visibility: ("model" | "app")[] = ["model", "app"];
const annotations = {
  readOnlyHint: true,
  openWorldHint: false,
  destructiveHint: false,
  idempotentHint: true,
};
function reply(data: Project, pong = false) {
  return {
    structuredContent: { ...data, ...(pong ? { pong: true } : {}) },
    content: [
      {
        type: "text" as const,
        text:
          (pong ? "Pong · " : "") +
          data.id +
          " · " +
          data.brief.prompt +
          " · v" +
          data.revision,
      },
    ],
  };
}
registerAppTool(
  server,
  "canvas_open",
  {
    title: "AI Design Canvas",
    description:
      "Open the local AI Design Canvas for a project (default nexus). Workspace: " +
      root,
    annotations,
    inputSchema: z.strictObject({ projectId }),
    _meta: {
      ui: { resourceUri: uri, visibility },
      "openai/ui": { entrypoints: [{ type: "thread" }] },
    },
  },
  async ({ projectId }) => reply(await storeFor(projectId).read()),
);
registerAppTool(
  server,
  "canvas_ping",
  {
    description:
      "Read the current canvas brief and revision without opening another panel.",
    inputSchema: z.strictObject({ projectId }),
    annotations,
    _meta: { ui: { visibility } },
  },
  async ({ projectId }) => reply(await storeFor(projectId).read(), true),
);
registerAppTool(
  server,
  "canvas_set_brief",
  {
    description: "Save the project brief at the expected revision.",
    inputSchema: z.strictObject({
      projectId,
      brief,
      expectedRevision: revision,
    }),
    annotations: { ...annotations, readOnlyHint: false, idempotentHint: false },
    _meta: { ui: { visibility } },
  },
  async (args) =>
    reply(
      await storeFor(args.projectId).update(args.expectedRevision, {
        brief: args.brief,
      }),
    ),
);
registerAppTool(
  server,
  "canvas_set_layout",
  {
    description:
      "Save project frame positions, sizes and camera at the expected revision.",
    inputSchema: z.strictObject({
      projectId,
      layout,
      expectedRevision: revision,
    }),
    annotations: { ...annotations, readOnlyHint: false, idempotentHint: false },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args) =>
    reply(
      await storeFor(args.projectId).update(args.expectedRevision, {
        layout: args.layout,
      }),
    ),
);
const mutation = {
  annotations: { ...annotations, readOnlyHint: false, idempotentHint: false },
  _meta: { ui: { visibility } },
};
registerAppTool(
  server,
  "canvas_create_project",
  {
    ...mutation,
    description: "Create an empty project once. Use a new lowercase slug.",
    inputSchema: z.strictObject({
      projectId: identifier,
      name: project.shape.name,
      brief,
    }),
  },
  async (a) =>
    reply(
      await storeFor(a.projectId).update(
        0,
        { name: a.name, brief: a.brief, layout: { boards: [], camera: null } },
        true,
      ),
    ),
);
const target = { projectId, expectedRevision: revision };
const artboard = board.extend({ entry });
registerAppTool(
  server,
  "canvas_add_artboard",
  {
    ...mutation,
    description: "Add a frame. Reuse an entry for responsive sizes.",
    inputSchema: z.strictObject({ ...target, artboard }),
  },
  async (a) => {
    const store = storeFor(a.projectId),
      { layout } = await store.read();
    layout.boards.push(a.artboard);
    return reply(await store.update(a.expectedRevision, { layout }));
  },
);
for (const remove of [true, false]) {
  registerAppTool(
    server,
    remove ? "canvas_remove_artboard" : "canvas_update_artboard",
    {
      ...mutation,
      description: remove
        ? "Detach frame without deleting files"
        : "Change a frame or bind TSX",
      inputSchema: z.strictObject({
        ...target,
        artboardId: identifier,
        patch: board.omit({ id: true }).partial().optional(),
      }),
    },
    async (a) => {
      const store = storeFor(a.projectId),
        { layout } = await store.read();
      const i = layout.boards.findIndex((b) => b.id === a.artboardId);
      if (i < 0) throw Error("NOT_FOUND");
      if (remove) layout.boards.splice(i, 1);
      else if (a.patch) Object.assign(layout.boards[i], a.patch);
      else throw Error("INVALID_INPUT");
      return reply(await store.update(a.expectedRevision, { layout }));
    },
  );
}
for (const force of [false, true]) {
  registerAppTool(
    server,
    force ? "canvas_refresh" : "canvas_get_state",
    {
      annotations,
      description: force
        ? "Rebuild project previews"
        : "Read project and check dependency changes",
      inputSchema: z.strictObject({ projectId }),
      _meta: { ui: { visibility } },
    },
    async (a) => {
      const s = storeFor(a.projectId),
        data = await s.read();
      const state = await previews.state(await dir(s), data, force);
      // Some clients only show the agent content[]. Include enough information
      // to continue the brief and bind existing frames without fetching bundles.
      const summary = {
        projectId: data.id,
        revision: data.revision,
        brief: data.brief,
        boards: data.layout.boards,
        previews: state.previews,
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(summary) }],
        structuredContent: state,
      };
    },
  );
}
registerAppTool(
  server,
  "canvas_get_preview",
  {
    annotations,
    description: "Get a compiled frame for this UI only",
    inputSchema: z.strictObject({
      projectId,
      artboardId: identifier,
      revision: z.string().length(20),
    }),
    _meta: { ui: { visibility: ["app"] } },
  },
  async (a) => {
    const s = storeFor(a.projectId),
      b = (await s.read()).layout.boards.find((b) => b.id === a.artboardId);
    if (!b?.entry) throw Error("NOT_FOUND");
    return {
      content: [],
      structuredContent: previews.get(await dir(s), b.entry, a.revision),
    };
  },
);
import { registerEditor } from "./editor";
registerEditor(server, storeFor, previews);
import { registerStudio } from "./studio";
registerStudio(server, storeFor, previews);
import { registerScreenshot } from "./screenshot";
registerScreenshot(server, storeFor, previews);
registerProjects(server, root);
registerExports(server, root);
registerAppResource(server, "AI Design Canvas", uri, {}, async () => ({
  contents: [
    {
      uri,
      mimeType: RESOURCE_MIME_TYPE,
      text: readFileSync(join(__dirname, "app.html"), "utf8"),
      _meta: {
        "openai/ui": {
          availableDisplayModes: ["inline", "fullscreen"],
          preferredDisplayMode: "fullscreen",
        },
        ui: {
          csp: { resourceDomains: [], connectDomains: [], frameDomains: [] },
        },
      },
    },
  ],
}));
server.connect(new StdioServerTransport()).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
