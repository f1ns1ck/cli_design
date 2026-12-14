declare const sessionKey: string;
import { version } from "../../package.json";
import {
  AppBridge,
  PostMessageTransport,
} from "@modelcontextprotocol/ext-apps/app-bridge";

async function main() {
  const token = sessionKey;
  const request = async (path: string, args: Record<string, unknown>) => {
    const response = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Preview": token,
      },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw Error("MCP preview: " + response.status);
    return response.json();
  };
  const frame = document.querySelector("iframe")!;
  const html = await request("/ui", {});
  const bridge = new AppBridge(
    null,
    { name: "Codex Browser", version },
    { serverTools: {} },
  );
  bridge.oncalltool = async ({ name, arguments: args }) => {
    const result = await request("/call", { name, arguments: args ?? {} });
    const id = result.structuredContent?.id;
    if (
      name === "canvas_open" &&
      typeof id === "string" &&
      /^[a-z][a-z0-9-]{0,39}$/.test(id)
    )
      history.replaceState(null, "", "#" + id);
    return result;
  };
  bridge.oninitialized = async () => {
    const args = { projectId: location.hash.slice(1) || "nexus" };
    await bridge.sendToolInput({ arguments: args });
    await bridge.sendToolResult(
      await request("/call", { name: "canvas_open", arguments: args }),
    );
  };
  await bridge.connect(
    new PostMessageTransport(frame.contentWindow!, frame.contentWindow!),
  );
  frame.srcdoc = html;
}
main().catch((error) => {
  document.body.textContent = String(error);
});
