import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { identifier, revision } from "../contracts";
import { source } from "../preview-runtime/compiler";
import {
  checkpoint,
  history,
  MAX_SNAPSHOT_BYTES,
  readCheckpoint,
  recoveryId,
} from "./checkpoints";
import { absent, atomicWrite, directory, info } from "./local-files";
import { Store } from "./storage";

async function original(root: string, file: string) {
  try {
    return await source(root, file);
  } catch (e) {
    if (!absent(e)) throw e;
    return undefined;
  }
}

// Snapshot IDs and redo records are also usable by canvas_restore. A snapshot
// may be one edit's preimage, so never delete files absent from its file map.
export async function restoreRecovery(
  store: Store,
  id: string,
  expectedRevision: number,
) {
  const root = dirname(await store.path(false));
  const { item, data, files } = await readCheckpoint(root, store.id, id);
  let undo: string | undefined;
  let recreatedCount = 0;
  const next = await store.update(
    expectedRevision,
    { name: data.name, brief: data.brief, layout: data.layout },
    false,
    async (current) => {
      if (item.kind === "manifest") return;
      const old: Record<string, string> = {};
      let bytes = 0;
      for (const file of Object.keys(files)) {
        const value = await original(root, file);
        if (value === undefined) {
          recreatedCount++;
          continue;
        }
        bytes += Buffer.byteLength(value);
        if (bytes > MAX_SNAPSHOT_BYTES) throw Error("SNAPSHOT_TOO_LARGE");
        old[file] = value;
      }
      undo = await checkpoint(root, current, old);
      const written: string[] = [],
        created: string[] = [];
      const rollback = async () => {
        let partial = false;
        for (const file of written.reverse()) {
          try {
            if ((await source(root, file)) !== files[file])
              throw Error("CONFLICT");
            if (old[file] === undefined) await unlink(join(root, file));
            else await atomicWrite(join(root, file), old[file]);
          } catch {
            // Keep the redo snapshot for explicit recovery and try the rest.
            partial = true;
          }
        }
        for (const path of created.reverse()) await rmdir(path).catch(() => {});
        if (partial) throw Error("PARTIAL_RECOVERY: " + undo);
      };
      try {
        for (const [file, value] of Object.entries(files)) {
          if (value === old[file]) continue;
          if (old[file] === undefined) {
            let parent = root;
            for (const part of file.split("/").slice(0, -1)) {
              parent = join(parent, part);
              const exists = await info(parent);
              await directory(parent, true);
              if (!exists) created.push(parent);
            }
          }
          await atomicWrite(
            join(root, file),
            value,
            async () => {
              if ((await original(root, file)) !== old[file])
                throw Error("CONFLICT: source changed");
            },
            old[file] === undefined,
          );
          written.push(file);
        }
      } catch (e) {
        await rollback();
        throw e;
      }
      return rollback;
    },
  );
  return {
    revision: next.revision,
    kind: item.kind,
    fileCount: item.fileCount,
    recreatedCount,
    ...(undo && { undo }),
  };
}

const appOnly = { ui: { visibility: ["app" as const] } };
const reply = (data: Record<string, unknown>) => ({
  structuredContent: data,
  content: [
    { type: "text" as const, text: JSON.stringify(data).slice(0, 2000) },
  ],
});

export function registerRecovery(server: McpServer, root: string) {
  registerAppTool(
    server,
    "canvas_list_recovery",
    {
      description:
        "List local manifest checkpoints and editor snapshots. Snapshots may cover only edited files.",
      _meta: appOnly,
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.strictObject({ projectId: identifier }),
    },
    async ({ projectId }) => {
      const path = await new Store(root, projectId).path(false);
      const { items } = await history(dirname(path), projectId);
      return reply({ items });
    },
  );
  registerAppTool(
    server,
    "canvas_restore_recovery",
    {
      description:
        "After explicit confirmation, restore project metadata and only the source files included in the selected checkpoint.",
      _meta: appOnly,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
        idempotentHint: false,
      },
      inputSchema: z.strictObject({
        projectId: identifier,
        id: recoveryId,
        expectedRevision: revision,
      }),
    },
    async ({ projectId, id, expectedRevision }) =>
      reply(
        await restoreRecovery(new Store(root, projectId), id, expectedRevision),
      ),
  );
}
