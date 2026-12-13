import { createCanvas } from "./camera";
import type { Layout } from "../contracts";
import { App } from "@modelcontextprotocol/ext-apps";
import type { Project } from "../contracts";
import { fixture } from "../preview-runtime/fixtures";

const app = new App({ name: "AI Design Canvas", version: "0.3.5" });
const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const world = el("world"),
  stage = el("stage"),
  status = el("status");
let hideTimer: number;
new MutationObserver(() => {
  const text = status.textContent ?? "";
  if (/^(Холст сохранён|.* · v\d+ · )/.test(text)) return;
  status.classList.add("toast");
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => status.classList.remove("toast"), 4200);
}).observe(status, { childList: true });
const save = el<HTMLButtonElement>("save"),
  send = el<HTMLButtonElement>("send"),
  ping = el<HTMLButtonElement>("ping");
const promptField = el<HTMLInputElement>("prompt"),
  style = el<HTMLSelectElement>("style"),
  theme = el<HTMLSelectElement>("theme");
let current: Project | undefined;
let dirty = false;
const frames = new Map<HTMLIFrameElement, string>();
const ready = new Set<HTMLIFrameElement>();
window.addEventListener("message", (e) => {
  if (e.origin !== "null" || e.data?.kind !== "fixture-ready") return;
  for (const [frame, nonce] of frames)
    if (frame.contentWindow === e.source && e.data.nonce === nonce) {
      ready.add(frame);
      editor.ready(frame);
      el("isolation").textContent =
        ready.size + " / " + frames.size + " изолировано";
    }
});
function add(id: string, title: string) {
  const board = document.createElement("section"),
    label = document.createElement("div"),
    frame = document.createElement("iframe");
  board.className = "board";

  frame.title = title;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  const nonce = crypto.randomUUID();
  frames.set(frame, nonce);
  if (!current?.layout.boards.find((b) => b.id === id)?.entry)
    frame.srcdoc = fixture(id, nonce);
  board.append(label, frame);
  world.append(board);
  return board;
}
let pending: Layout | undefined,
  timer: number | undefined,
  writing = false;
function schedule(layout: Layout) {
  pending = layout;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => flush(), 320);
}
import { properties } from "./properties";
function probeBoard(boardId: string, x: number, y: number) {
  const frame = world.querySelector<HTMLIFrameElement>(
    '[data-id="' + CSS.escape(boardId) + '"] iframe',
  );
  if (!frame) return;
  const nonce = frames.get(frame);
  if (!nonce) return;
  frame.contentWindow?.postMessage({ type: "probe", nonce, x, y }, "*");
}
const canvas = createCanvas(
  add,
  schedule,
  () => editor.choose("arrow"),
  probeBoard,
);
const editor = properties(
  canvas.focus,
  canvas.setTool,
  frames,
  () => current,
  call,
  async (fn) => {
    if (dirty) throw Error("Сначала сохраните бриф");
    if (writing || ping.disabled || canvas.busy())
      throw Error("Дождитесь сохранения");
    save.disabled = ping.disabled = true;
    try {
      await flush(true);
      if (!current) throw Error("Нет проекта");
      await fn(current);
      show(await call("canvas_ping"));
    } finally {
      save.disabled = ping.disabled = false;
    }
  },
  async () => {
    if (writing || ping.disabled) throw Error("Дождитесь сохранения");
    await flush(true);
  },
  canvas,
  app,
);
async function flush(strict = false) {
  if (!pending || !current || writing) return;
  writing = true;
  const layout = pending;
  pending = undefined;
  try {
    const previous = current.layout;
    current = await call("canvas_set_layout", {
      layout,
      expectedRevision: current.revision,
    });
    if (
      JSON.stringify([previous.boards, previous.annotations ?? []]) !==
      JSON.stringify([layout.boards, layout.annotations ?? []])
    )
      editor.remember(previous);
    editor.sync(current);
    if (!dirty) status.textContent = "Холст сохранён · v" + current.revision;
  } catch (error) {
    pending = undefined;
    canvas.load(current.layout);
    status.textContent =
      String(error) + " · Не сохранено. Обновите холст через Ping";
    if (strict) throw error;
  } finally {
    writing = false;
    if (pending) schedule(pending);
  }
}
function show(data: Project) {
  el("project").textContent = " / " + data.id;
  current = data;
  dirty = false;
  if (!pending && !writing && !canvas.busy()) canvas.load(data.layout);
  editor.sync(data);
  promptField.value = data.brief.prompt;
  style.value = data.brief.style;
  theme.value = data.brief.theme;
  document.querySelector("summary span")!.textContent =
    style.selectedOptions[0].text +
    " · " +
    theme.selectedOptions[0].text +
    " · 1 вариант";
  status.textContent =
    data.id +
    " · v" +
    data.revision +
    " · " +
    (app.getHostVersion()?.name ?? "MCP");
  send.disabled = data.revision === 0;
}
app.ontoolresult = (result) => {
  if (result.structuredContent) show(result.structuredContent as Project);
};
for (const input of [promptField, style, theme])
  input.oninput = () => {
    dirty = true;
    send.disabled = true;
    status.textContent = "Бриф изменён";
  };
async function call(name: string, args: Record<string, unknown> = {}) {
  const response = await app.callServerTool({
    name,
    arguments: { projectId: current?.id ?? "nexus", ...args },
  });
  if (response.isError || !response.structuredContent) {
    const first = response.content[0];
    throw Error(
      first?.type === "text" ? first.text.slice(0, 200) : "Ошибка MCP",
    );
  }
  return response.structuredContent as Project & { pong?: boolean };
}
async function run(fn: () => Promise<void>) {
  if (writing) {
    status.textContent = "Сохранение расположения…";
    return;
  }
  save.disabled = ping.disabled = true;
  try {
    await flush(true);
    await fn();
  } catch (e) {
    status.textContent = String(e);
  } finally {
    save.disabled = ping.disabled = false;
  }
}
ping.onclick = () =>
  run(async () => {
    const data = await call("canvas_ping");
    if (!data.pong) throw Error("Нет Pong");
    if (!dirty) show(data);
    status.textContent = "Pong · MCP · v" + data.revision;
  });
save.onclick = () =>
  run(async () => {
    if (!current || !promptField.value.trim()) throw Error("Заполните задачу");
    const data = await call("canvas_set_brief", {
      expectedRevision: current.revision,
      brief: {
        prompt: promptField.value,
        style: style.value,
        theme: theme.value,
        variants: 1,
      },
    });
    show(data);
    status.textContent =
      "Бриф сохранён · v" +
      data.revision +
      (send.hidden ? " · Напишите «Продолжай» в чате" : "");
    if (app.getHostCapabilities()?.updateModelContext)
      await app
        .updateModelContext({
          content: [{ type: "text", text: JSON.stringify(data.brief) }],
        })
        .catch(() => {
          status.textContent += " · Контекст не передан";
        });
  });
send.onclick = () =>
  run(async () => {
    const result = await app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: "Продолжи проект " + current?.id + " по сохранённому брифу.",
        },
      ],
    });
    status.textContent = result.isError
      ? "Напишите «Продолжай» в чате"
      : "Хост принял запрос";
  });
type State = Project & {
  previews: { id: string; revision?: string; error?: string }[];
};
const runtime = "__CANVAS_RUNTIME__";
async function render(data: State) {
  const errors = el("diagnostics");
  errors.textContent = data.previews
    .filter((p) => p.error)
    .map((p) => p.id + " · " + p.error)
    .join(" / ");
  errors.hidden = !errors.textContent;
  for (const frame of frames.keys())
    if (!frame.isConnected) {
      frames.delete(frame);
      ready.delete(frame);
    }
  const assets = new Map<string, { js: string; css: string }>();
  for (const p of data.previews) {
    const frame = world.querySelector<HTMLIFrameElement>(
      '[data-id="' + CSS.escape(p.id) + '"] iframe',
    );
    if (
      !frame ||
      !p.revision ||
      (frame.dataset.rev === p.revision &&
        frame.dataset.bg ===
          (data.layout.boards.find((b) => b.id === p.id)?.background ?? ""))
    )
      continue;
    if (!assets.has(p.revision))
      assets.set(
        p.revision,
        (await call("canvas_get_preview", {
          artboardId: p.id,
          revision: p.revision,
        })) as unknown as { js: string; css: string },
      );
    const { js, css } = assets.get(p.revision)!;
    const nonce = crypto.randomUUID();
    ready.delete(frame);
    frames.set(frame, nonce);
    frame.dataset.rev = p.revision;
    const bg = data.layout.boards.find((b) => b.id === p.id)?.background ?? "";
    frame.dataset.bg = bg;
    const check =
      "window.installCanvasPicker('" +
      nonce +
      "');try{void parent.document}catch{if(typeof process==='undefined'&&typeof require==='undefined')parent.postMessage({kind:'fixture-ready',nonce:'" +
      nonce +
      "'},'*')}";
    frame.srcdoc = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'"><style>${css.replace(/<\/style/gi, "<\\/style")}${bg ? "body{background-color:" + bg + "!important}" : ""}</style><body><div id="root"></div><script>${(runtime + ";" + js + ";" + check).replace(/<\/script/gi, "<\\/script")}</script>`;
  }
  el("isolation").textContent =
    ready.size + " / " + frames.size + " изолировано";
}
let delay = 900;
async function poll() {
  try {
    if (
      !document.hidden &&
      !ping.disabled &&
      !pending &&
      !writing &&
      !canvas.busy() &&
      current
    ) {
      const data = (await call("canvas_get_state")) as unknown as State;
      if (
        (!dirty || data.revision === current.revision) &&
        !ping.disabled &&
        !pending &&
        !writing &&
        !canvas.busy() &&
        data.id === current.id &&
        data.revision >= current.revision
      ) {
        if (data.revision > current.revision) {
          editor.externalChange();
          show(data);
        }
        await render(data);
        delay = 900;
      }
    }
  } catch (e) {
    delay = Math.min(12000, delay * 2);
    status.textContent = "Ошибка обновления · " + String(e);
  } finally {
    setTimeout(poll, delay);
  }
}
app
  .connect()
  .then(() => {
    const caps = app.getHostCapabilities();
    send.hidden = !caps?.message;
    save.disabled = ping.disabled = !caps?.serverTools;
    setTimeout(poll, 100);
  })
  .catch((e) => {
    status.textContent = String(e);
  });
