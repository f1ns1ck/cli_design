import type { AddressInfo } from "node:net";
import { MAX_PROJECT_BYTES, uri } from "../packages/contracts";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";
import { version } from "../package.json";

async function main() {
  const dist = __dirname;
  const host = await readFile(resolve(dist, "host.js"), "utf8");

  const client = new Client({ name: "canvas-local", version });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve(dist, "server.cjs"), ...process.argv.slice(2)],
    }),
  );
  const token = randomBytes(24).toString("hex");
  const tool = (await client.listTools()).tools.find(
    (t) => t.name === "canvas_open",
  )!;
  if ((tool._meta?.ui as { resourceUri?: string })?.resourceUri !== uri)
    throw Error("Missing canvas UI");
  const { contents } = await client.readResource({ uri });
  const page = `<!doctype html><meta charset="utf-8"><title>AI Design Canvas</title>
<style>body{margin:0}iframe{display:block;width:100%;height:100dvh;border:0}</style>
<iframe sandbox="allow-scripts" title="AI Design Canvas"></iframe>
<script>/*bootstrap*/${host.replaceAll(/<\/script/gi, "<\\/script")}</script>`;
  let origin: string;
  const server = createServer(async (req, res) => {
    const reject = () => {
      res.writeHead(403);
      res.end();
    };
    if ("http://" + req.headers.host !== origin) return reject();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (req.method === "GET" && req.url === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      if (
        !["none", "same-origin"].includes(
          req.headers["sec-fetch-site"] as string,
        ) ||
        req.headers["sec-fetch-dest"] !== "document"
      )
        return reject();
      return res.end(
        page.replace(
          "/*bootstrap*/",
          () => "const sessionKey=" + JSON.stringify(token) + ";",
        ),
      );
    }
    if (
      req.method !== "POST" ||
      req.headers.origin !== origin ||
      req.headers["x-preview"] !== token ||
      req.headers["content-type"] !== "application/json" ||
      !["/ui", "/call"].includes(req.url ?? "")
    )
      return reject();
    try {
      let body = "";
      let bytes = 0;
      req.setEncoding("utf8");
      for await (const chunk of req) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_PROJECT_BYTES + 65536) {
          res.writeHead(413);
          res.end();
          return;
        }
        body += chunk;
      }
      const call = JSON.parse(body);
      if (
        req.url === "/call" &&
        ![
          "canvas_open",
          "canvas_list_projects",
          "canvas_create_project",
          "canvas_duplicate_project",
          "canvas_rename_project",
          "canvas_ping",
          "canvas_set_brief",
          "canvas_set_layout",
          "canvas_get_state",
          "canvas_get_preview",
          "canvas_inspect",
          "canvas_edit_element",
          "canvas_edit_elements",
          "canvas_set_selection",
          "canvas_get_comments",
          "canvas_add_comment",
          "canvas_resolve_comment",
          "canvas_snapshot",
          "canvas_restore",
          "canvas_export",
          "canvas_export_frame",
          "canvas_export_html",
          "canvas_export_component",
          "canvas_tokens",
          "canvas_add_set",
        ].includes(call.name)
      )
        return reject();
      const result =
        req.url === "/ui"
          ? "text" in contents[0]
            ? contents[0].text
            : ""
          : await client.callTool({
              name: call.name,
              arguments: call.arguments,
            });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result));
    } catch {
      res.writeHead(400);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1", () => {
    origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    console.log(origin);
  });
  const close = async () => {
    server.close();
    await client.close();
  };
  process.once("SIGINT", close);
  setTimeout(close, 60 * 60 * 1000).unref();
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
