import { lstat, realpath, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import type { build as esbuild } from "esbuild";
import type { Project } from "../contracts";
import { digest, instrument } from "./markup";

type Result = { revision: string; js: string; css: string };
type Cache = { files: Map<string, string>; output?: Result; error?: string };

export async function source(root: string, file: string) {
  if (!/^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:tsx?|css)$/.test(file))
    throw Error("INVALID_PATH");
  const target = join(root, file);
  let path = root;
  for (const part of file.split("/")) {
    path = join(path, part);
    const info = await lstat(path);
    if (info.isSymbolicLink() || (await realpath(path)) !== path)
      throw Error("INVALID_PATH");
    if (
      path === target &&
      (!info.isFile() || info.nlink !== 1 || info.size > 440000)
    )
      throw Error("INVALID_FILE");
  }
  return readFile(path, "utf8");
}

// Only share work inside one state request. Every poll revalidates the entire
// path and hashes the contents, even when the size and mtime are unchanged.
function sources(root: string) {
  async function read(path: string) {
    const contents = await source(root, path).catch(() => undefined);
    if (contents === undefined) return;
    let code: string | undefined;
    return {
      checksum: digest(contents),
      code: () => (code ??= instrument(path, contents)),
    };
  }
  const reads = new Map<string, ReturnType<typeof read>>();
  return (path: string) => {
    if (!reads.has(path)) reads.set(path, read(path));
    return reads.get(path)!;
  };
}

export class Previews {
  private cache = new Map<string, Cache>();
  private pending = new Map<string, Promise<void>>();
  constructor(private build: typeof esbuild) {}
  private async compile(
    entry: string,
    prev: Cache | undefined,
    force: boolean,
    read: ReturnType<typeof sources>,
  ) {
    if (prev?.files.size && !force) {
      let changed = false;
      for (const [path, checksum] of prev.files) {
        if (((await read(path))?.checksum ?? "missing") !== checksum) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
    }
    const files = new Map<string, string>();
    async function load(path: string) {
      if (files.size >= 48 && !files.has(path)) throw Error("Too many files");
      // Reserve the dependency before other concurrent esbuild callbacks run.
      files.set(path, "missing");
      const file = await read(path);
      if (!file) throw Error("Missing or forbidden file " + path);
      files.set(path, file.checksum);
      return file.code();
    }
    const next: Cache = { files, output: prev?.output };
    try {
      const result = await this.build({
        stdin: {
          contents:
            'import Page from "./' + entry + '"; window.renderCanvas(Page);',
          loader: "js",
        },
        write: false,
        bundle: true,
        outfile: "preview.js",
        platform: "browser",
        minify: true,
        logLevel: "silent",
        tsconfigRaw: {},
        plugins: [
          {
            name: "workspace-only",
            setup(api) {
              api.onResolve({ filter: /.*/ }, (args) => {
                // CSS url(#id) refers to an inline SVG definition in this iframe.
                if (args.kind === "url-token" && /^#[\w.:-]+$/.test(args.path))
                  return { path: args.path, external: true };
                if (args.path === "react")
                  return { namespace: "react", path: "react" };
                if (!/^\.{1,2}\//.test(args.path))
                  throw Error("Forbidden import " + args.path);
                let path = posix.join(posix.dirname(args.importer), args.path);
                if (!posix.extname(path)) path += ".tsx";
                const scope = entry.match(/^src\/sets\/[^/]+\//)?.[0] ?? "src/";
                if (
                  !path.startsWith(scope) ||
                  (scope === "src/" && path.startsWith("src/sets/"))
                )
                  throw Error("Outside src");
                return { namespace: "local", path };
              });
              api.onLoad({ filter: /.*/, namespace: "react" }, () => ({
                contents: "module.exports=window.React",
              }));
              api.onLoad(
                { filter: /.*/, namespace: "local" },
                async ({ path }) => ({
                  contents: await load(path),
                  loader: path.endsWith(".css")
                    ? "css"
                    : path.endsWith(".ts")
                      ? "ts"
                      : "tsx",
                }),
              );
            },
          },
        ],
      });
      const output = (ext: string) =>
        result.outputFiles.find((f) => f.path.endsWith(ext))?.text ?? "";
      const js = output(".js"),
        css = output(".css");
      if (!js || js.length + css.length > 512000)
        throw Error("Invalid preview size");
      next.output = {
        revision: digest(js + "\0" + css + JSON.stringify([...files].sort())),
        js,
        css,
      };
    } catch (e) {
      next.error = "BUILD_FAILED " + String(e).slice(0, 350);
    }
    return next;
  }
  async state(root: string, project: Project, force = false) {
    // A slower poll must not replace the result of a later edit. Queue only
    // requests for the same project, never reuse their dependency snapshots.
    const previous = this.pending.get(root) ?? Promise.resolve();
    const result = previous.then(() => this.snapshot(root, project, force));
    const done = result.then(() => {}, () => {});
    this.pending.set(root, done);
    try {
      return await result;
    } finally {
      if (this.pending.get(root) === done) this.pending.delete(root);
    }
  }
  private async snapshot(root: string, project: Project, force: boolean) {
    const pages = new Map<string, Cache>();
    const read = sources(root);
    const entries = new Set<string>();
    for (const b of project.layout.boards) if (b.entry) entries.add(b.entry);
    const queue = entries.values();
    const worker = async () => {
      for (const entry of queue) {
        const prev = this.cache.get(join(root, entry));
        pages.set(entry, await this.compile(entry, prev, force, read));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, entries.size) }, worker));
    // Keep all active entries together, including hits near the eviction limit.
    for (const [entry, item] of pages) {
      const key = join(root, entry);
      this.cache.delete(key);
      this.cache.set(key, item);
    }
    while (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
    const previews = [];
    for (const b of project.layout.boards) {
      if (!b.entry) continue;
      const item = pages.get(b.entry)!;
      previews.push({
        id: b.id,
        revision: item.output?.revision,
        error: item.error,
      });
    }
    return { ...project, previews };
  }
  dependencies(root: string, entry: string) {
    const c = this.cache.get(join(root, entry));
    if (!c || c.error) throw Error("BUILD_FAILED");
    return c.files;
  }
  get(root: string, entry: string, revision: string) {
    const output = this.cache.get(join(root, entry))?.output;
    if (!output || output.revision !== revision)
      throw Error("CONFLICT: preview");
    return output;
  }
}
