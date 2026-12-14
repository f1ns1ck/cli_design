import type { App } from "@modelcontextprotocol/ext-apps";

// Keep the local handoff usable if the host rejects or stops answering a request.
const options = { timeout: 5000 };

export async function updateContext(app: App | undefined, data: object) {
  if (!app?.getHostCapabilities()?.updateModelContext?.text) return;
  try {
    await app.updateModelContext(
      { content: [{ type: "text", text: JSON.stringify(data) }] },
      options,
    );
    return true;
  } catch {
    return false;
  }
}

export async function sendToChat(app: App | undefined, text: string) {
  if (!app?.getHostCapabilities()?.message?.text) return false;
  try {
    const result = await app.sendMessage(
      { role: "user", content: [{ type: "text", text }] },
      options,
    );
    return !result.isError;
  } catch {
    return false;
  }
}
