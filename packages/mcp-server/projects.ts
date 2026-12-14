import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { identifier, projectName, revision, type Project } from "../contracts";
import { Store } from "./storage";

const target = {
  projectId: identifier,
  expectedRevision: revision,
  name: projectName,
};
const meta = { ui: { visibility: ["app", "model"] as ("app" | "model")[] } };
const mutation = {
  _meta: meta,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
    idempotentHint: false,
  },
};

function reply(data: Project) {
  return {
    structuredContent: data,
    content: [
      {
        type: "text" as const,
        text: `${data.name ?? data.id} (${data.id}) · v${data.revision}`,
      },
    ],
  };
}

export function registerProjects(server: McpServer, root: string) {
  registerAppTool(
    server,
    "canvas_list_projects",
    {
      _meta: meta,
      annotations: {
        ...mutation.annotations,
        readOnlyHint: true,
        idempotentHint: true,
      },
      description: "List saved projects, briefs, revisions and board geometry.",
      inputSchema: z.strictObject({}),
    },
    async () => {
      const projects = await Store.list(root);
      return {
        structuredContent: { projects },
        content: [
          {
            type: "text" as const,
            text:
              projects
                .map(
                  (p) =>
                    `${p.name} (${p.id}) · v${p.revision} · ${p.boardCount} boards`,
                )
                .join("\n") || "No saved projects.",
          },
        ],
      };
    },
  );
  registerAppTool(
    server,
    "canvas_duplicate_project",
    {
      ...mutation,
      description:
        "Copy a project and its sources and assets to a new project ID at revision 1. Use the source revision.",
      inputSchema: z.strictObject({ ...target, newProjectId: identifier }),
    },
    async ({ projectId, expectedRevision, newProjectId, name }) =>
      reply(
        await new Store(root, projectId).duplicate(
          expectedRevision,
          newProjectId,
          name,
        ),
      ),
  );
  registerAppTool(
    server,
    "canvas_rename_project",
    {
      ...mutation,
      description:
        "Change the project display name, preserving its ID and directory.",
      inputSchema: z.strictObject(target),
    },
    async ({ projectId, expectedRevision, name }) =>
      reply(
        await new Store(root, projectId).update(expectedRevision, { name }),
      ),
  );
}
