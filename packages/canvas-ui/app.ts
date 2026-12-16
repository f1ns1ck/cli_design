import { previewDocument } from "../preview-runtime/document";
import { createCanvas } from "./camera";
import type { Layout } from "../contracts";
import { App } from "@modelcontextprotocol/ext-apps";
import type { Project } from "../contracts";
import { fixture } from "../preview-runtime/fixtures";
import { installGallery } from "./gallery";
import { version } from "../../package.json";
import { sendToChat, updateContext } from "./chat";

const app = new App(
  { name: "AI Design Canvas", version },
  { availableDisplayModes: ["inline", "fullscreen"] },
);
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
  variants = el<HTMLSelectElement>("variants"),
  theme = el<HTMLSelectElement>("theme");
let current: Project | undefined;
let dirty = false;
const frames = new Map<HTMLIFrameElement, string>();
const ready = new Set<HTMLIFrameElement>();
window.addEventListener("message", (e) => {
  if (e.origin !== "null" || !["fixture-ready","page-updated"].includes(e.data?.kind)) return;
  for (const [frame, nonce] of frames)
    if (frame.contentWindow === e.source && e.data.nonce === nonce) {
      if (e.data.kind === "page-updated") {
        if (e.data.revision !== frame.dataset.updating) return;
        delete frame.dataset.updating;
        frame.style.pointerEvents = "";
      }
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
  writing: Promise<void> | undefined,
  closing = false;
function schedule(layout: Layout) {
  el("empty-project").hidden = !!(
    layout.boards.length || layout.annotations?.length
  );
  pending = layout;
  window.clearTimeout(timer);
  if (!closing) timer = window.setTimeout(() => flush(), 320);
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
    if(writing)await writing;
    if (ping.disabled || canvas.busy())
      throw Error("Дождитесь сохранения");
    save.disabled = ping.disabled = send.disabled = true;
    try {
      await flush(true);
      if (!current) throw Error("Нет проекта");
      await fn(current);
      show(await call("canvas_ping"));
    } finally {
      save.disabled = ping.disabled = false;
      send.disabled = dirty || !current?.revision;
    }
  },
  async () => {
    if (writing || ping.disabled) throw Error("Дождитесь сохранения");
    await flush(true);
  },
  canvas,
  app,
  async () => {
    const state = (await call("canvas_get_state")) as unknown as State;
    await render(state);
  },
);
async function flush(strict = false) {
  if (!writing && pending && current) {
    const layout = pending;
    pending = undefined;
    writing = saveLayout(current, layout);
  }
  try {
    await writing;
  } catch (error) {
    if (strict) throw error;
  }
}
async function saveLayout(project: Project, layout: Layout) {
  try {
    const previous = project.layout;
    current = await call("canvas_set_layout", {
      layout,
      expectedRevision: project.revision,
    });
    if (
      JSON.stringify([previous.boards, previous.annotations ?? []]) !==
      JSON.stringify([layout.boards, layout.annotations ?? []])
    )
      editor.remember(previous);
    editor.sync(current,true);
    if (!dirty) status.textContent = "Холст сохранён · v" + current.revision;
  } catch (error) {
    pending = undefined;
    canvas.load(project.layout);
    status.textContent =
      String(error) + " · Не сохранено. Обновите холст через Ping";
    throw error;
  } finally {
    writing = undefined;
    if (pending) schedule(pending);
  }
}
app.onteardown = async () => {
  closing = true;
  window.clearTimeout(timer);
  try {
    await writing;
    await flush(true);
    await editor.flushSize();
    return {};
  } catch (error) {
    closing = false;
    throw error;
  }
};
let session = 0;
function show(data: Project) {
  if (current && current.id !== data.id) {
    session++;
    canvas.cancelInteractions();
    canvas.load({ boards: [], camera: null });
    ready.clear();
    frames.clear();
    el("isolation").textContent = "";
    el("diagnostics").hidden = true;
  }
  el("project").textContent = data.name ?? data.id;
  el("gallery-open").title = "Проекты · " + (data.name ?? data.id);
  const empty = el("empty-project");
  empty.hidden = !!(
    data.layout.boards.length || data.layout.annotations?.length
  );
  empty.querySelector("b")!.textContent = data.name ?? data.id;
  empty.querySelector("p")!.textContent =
    `В чате Codex напишите «Создай страницы проекта ${data.id} по сохранённому брифу» или импортируйте папку src.`;
  current = data;
  dirty = false;
  if (!pending && !writing && !canvas.busy()) canvas.load(data.layout);
  editor.sync(data);
  promptField.value = data.brief.prompt;
  style.value = data.brief.style;
  theme.value = data.brief.theme;
  variants.value = String(data.brief.variants);
  document.querySelector("#options summary span")!.textContent =
    style.selectedOptions[0].text +
    " · " +
    theme.selectedOptions[0].text +
    " · Вариантов " +
    data.brief.variants;
  status.textContent =
    data.id +
    " · v" +
    data.revision +
    " · " +
    (app.getHostVersion()?.name ?? "MCP");
  send.disabled = ping.disabled || !data.revision;
}
app.ontoolresult = (result) => {
  if (!result.structuredContent || !result.structuredContent.layout) {
    status.textContent = "Не удалось открыть проект. Выберите его в галерее.";
    return;
  }
  if (dirty || writing || pending || canvas.busy()) {
    status.textContent =
      "Завершите текущую правку и откройте проект через галерею.";
    return;
  }
  const opened = result.structuredContent as Project;
  if (current?.id === opened.id && opened.revision < current.revision) return;
  show(opened);
};
el("empty-brief").onclick = () => el("menu").click();
el("empty-import").onclick = () => el("studio-open").click();
el("empty-project").onpointerdown = (e) => e.stopPropagation();
installGallery(
  () => current,
  call,
  async () => {
    if (dirty) throw Error("Сначала сохраните бриф");
    if (writing || ping.disabled || canvas.busy())
      throw Error("Дождитесь сохранения холста");
    await flush(true);
    el("options").hidden = true;
    el("menu").setAttribute("aria-expanded", "false");
  },
  show,
);
for (const input of [promptField, style, theme, variants])
  input.oninput = () => {
    dirty = true;
    send.disabled = true;
    status.textContent = "Бриф изменён";
  };
async function call(name: string, args: Record<string, unknown> = {}) {
  const response = await app.callServerTool({
    name,
    arguments:
      name === "canvas_list_projects"
        ? {}
        : { projectId: current?.id ?? "nexus", ...args },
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
  if (writing || ping.disabled) {
    status.textContent = "Сохранение расположения…";
    return;
  }
  save.disabled = ping.disabled = send.disabled = true;
  try {
    await flush(true);
    await fn();
  } catch (e) {
    status.textContent = String(e);
  } finally {
    save.disabled = ping.disabled = false;
    send.disabled = dirty || !current?.revision;
  }
}
const continuation = (id: string) => `Напишите «Продолжай проект ${id}» в чате`;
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
        variants: Number(variants.value),
      },
    });
    show(data);
    status.textContent =
      `Бриф сохранён · v${data.revision}` +
      (send.hidden ? " · " + continuation(data.id) : "");
    const updated = await updateContext(app, {
      projectId: data.id,
      revision: data.revision,
      brief: data.brief,
    });
    if (updated === false) status.textContent += " · Контекст не передан";
  });
send.onclick = () =>
  run(async () => {
    if (!current || dirty) throw Error("Сначала сохраните бриф");
    const sent = await sendToChat(
      app,
      `Продолжи проект ${current.id} по сохранённому брифу.`,
    );
    status.textContent = sent ? "Хост принял запрос" : continuation(current.id);
  });
type State = Project & {
  previews: { id: string; revision?: string; error?: string }[];
};
let runtime: Promise<string> | undefined;
function loadRuntime() {
  if (!runtime) {
    const bytes = Uint8Array.from(atob("__CANVAS_RUNTIME__"), (char) =>
      char.charCodeAt(0),
    );
    runtime = new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
    ).text();
  }
  return runtime;
}
let renderId = 0;
async function render(data: State) {
  const ticket = session;
  if (data.id !== current?.id || data.revision !== current.revision) return;
  const job = ++renderId;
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
          projectId: data.id,
          artboardId: p.id,
          revision: p.revision,
        })) as unknown as { js: string; css: string },
      );
    const code = await loadRuntime();
    if (ticket !== session || job !== renderId || data.revision !== current?.revision || !frame.isConnected) return;
    const { js, css } = assets.get(p.revision)!;
    const bg = data.layout.boards.find((b) => b.id === p.id)?.background ?? "";
    if (ready.has(frame) && frame.dataset.rev && frame.contentWindow) {
      frame.dataset.rev = frame.dataset.updating = p.revision;
      frame.dataset.bg = bg;
      frame.style.pointerEvents = "none";
      frame.contentWindow.postMessage({
        type: "update-page", nonce: frames.get(frame), js, revision: p.revision,
        css: css + (bg ? "body{background-color:" + bg + "!important}" : ""),
      }, "*");
      // A broken page must not leave the preview permanently unresponsive.
      window.setTimeout(() => {
        if (frame.isConnected && frame.dataset.updating === p.revision) {
          delete frame.dataset.updating;
          delete frame.dataset.rev;
          frame.style.pointerEvents = "";
          ready.delete(frame);
        }
      }, 3000);
      continue;
    }
    const nonce = crypto.randomUUID();
    ready.delete(frame);
    frames.set(frame, nonce);
    frame.dataset.rev = p.revision;
    frame.dataset.bg = bg;
    const check =
      "window.installCanvasPicker('" +
      nonce +
      "');try{void parent.document}catch{if(typeof process==='undefined'&&typeof require==='undefined')parent.postMessage({kind:'fixture-ready',nonce:'" +
      nonce +
      "'},'*')}";
    frame.srcdoc = previewDocument(code, js, css, bg, check);
  }
  el("isolation").textContent =
    ready.size + " / " + frames.size + " изолировано";
}
let delay = 900;
async function poll() {
  try {
    if (
      !closing &&
      !document.hidden &&
      !el<HTMLDialogElement>("gallery").open &&
      !ping.disabled &&
      !pending &&
      !writing &&
      !canvas.busy() &&
      current
    ) {
      const data = (await call("canvas_get_state")) as unknown as State;
      if (
        (!dirty || data.revision === current.revision) &&
        !el<HTMLDialogElement>("gallery").open &&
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
    if (!closing) setTimeout(poll, delay);
  }
}
function describeHost() {
  const caps = app.getHostCapabilities();
  const host = app.getHostVersion();
  el("host-info").textContent = [
    `Canvas ${version}`,
    host?.name,
    app.getHostContext()?.displayMode,
    caps?.serverTools ? "MCP" : "нет связи с MCP",
    caps?.message?.text ? "отправка в чат" : "ручная отправка",
    caps?.updateModelContext?.text ? "контекст доступен" : "без контекста",
  ]
    .filter(Boolean)
    .join(" · ");
}
app.onhostcontextchanged = describeHost;
app
  .connect()
  .then(() => {
    const caps = app.getHostCapabilities();
    describeHost();
    send.hidden = !caps?.message?.text || !caps.serverTools;
    save.disabled = ping.disabled = !caps?.serverTools;
    send.disabled = dirty || !current?.revision;
    setTimeout(poll, 100);
  })
  .catch((e) => {
    status.textContent = String(e);
  });
