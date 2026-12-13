import { lstat, realpath, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { createHash } from "node:crypto";
import type { build as esbuild } from "esbuild";
import type { Project } from "../contracts";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 20);
type Result = { revision: string; js: string; css: string };
type Cache = { files: Map<string, string>; output?: Result; error?: string };
import { instrument } from "./markup";
export async function source(root: string, file: string) {
  if (!/^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:tsx?|css)$/.test(file))
    throw Error("INVALID_PATH");
  let path = root;
  for (const part of file.split("/")) {
    path = join(path, part);
    const info = await lstat(path);
    if (info.isSymbolicLink() || (await realpath(path)) !== path)
      throw Error("INVALID_PATH");
    if (
      path === join(root, file) &&
      (!info.isFile() || info.nlink !== 1 || info.size > 440000)
    )
      throw Error("INVALID_FILE");
  }
  return readFile(path, "utf8");
}
export class Previews {
  private cache = new Map<string, Cache>();
  constructor(private build: typeof esbuild) {}
  private async compile(
    root: string,
    entry: string,
    force: boolean,
    reads: Map<string, Promise<string>>,
  ) {
    const key = join(root, entry),
      prev = this.cache.get(key);
    const files = new Map<string, string>();
    async function load(path: string) {
      if (files.size >= 48) throw Error("Too many files");
      try {
        if (!reads.has(path)) reads.set(path, source(root, path));
        const contents = await reads.get(path)!;
        files.set(path, hash(contents));
        return contents;
      } catch {
        files.set(path, "missing");
        throw Error("Missing or forbidden file " + path);
      }
    }
    if (prev && !force) {
      let changed = false;
      for (const [path, digest] of prev.files) {
        await load(path).catch(() => {});
        if (files.get(path) !== digest) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      files.clear();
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
                  contents: instrument(path, await load(path)),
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
        revision: hash(js + "\0" + css + JSON.stringify([...files].sort())),
        js,
        css,
      };
    } catch (e) {
      next.error = "BUILD_FAILED " + String(e).slice(0, 350);
    }
    if (this.cache.size >= 64 && !prev)
      this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, next);
    return next;
  }
  async state(root: string, project: Project, force = false) {
    const pages = new Map<string, Cache>();
    const reads = new Map<string, Promise<string>>();
    const previews = [];
    for (const b of project.layout.boards) {
      if (!b.entry) continue;
      if (!pages.has(b.entry))
        pages.set(b.entry, await this.compile(root, b.entry, force, reads));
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
