import assert from "node:assert/strict";

export async function checkTeardown({ page, ui, bridge }, call, projectId) {
  const savedZoom = async () => {
    const { structuredContent } = await call("canvas_get_state", { projectId });
    return structuredContent.layout.camera.zoom;
  };
  const before = await savedZoom();
  await page.evaluate(() => {
    window.addEventListener("message", ({ source, data }) => {
      if (source !== frames[0] || data?.method !== "tools/call") return;
      if (data.params.name === "canvas_set_layout")
        window.layoutZoom = data.params.arguments.layout.camera.zoom;
    });
  });
  await ui.locator("#plus").click();
  await bridge.teardownResource({});
  const sent = await page.evaluate(() => window.layoutZoom);
  assert.equal(sent, before * 1.25, "canvas_set_layout zoom on teardown");
  const after = await savedZoom();
  assert.ok(after > before);
  assert.equal(after, sent);
}
