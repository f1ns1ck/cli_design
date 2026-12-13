declare const sessionKey: string;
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
    { name: "Codex Browser", version: "0.5.2" },
    { serverTools: {} },
  );
  bridge.oncalltool = async ({ name, arguments: args }) => {
    return request("/call", { name, arguments: args ?? {} });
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
