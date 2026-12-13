import type { App } from "@modelcontextprotocol/ext-apps";
import { isSegmentObject, type IframeProbe } from "../canvas-core";
import type { CanvasObject, Layout, Project } from "../contracts";
type Board = Layout["boards"][number];
type Picked = {
  artboardId: string;
  key: string;
  previewRevision: string;
  visible: string;
};
type Request = (name: string, args?: Record<string, unknown>) => Promise<any>;
type Transaction = (fn: (project: Project) => Promise<void>) => Promise<void>;
type CanvasBridge = {
  onProbeResult: (probe: IframeProbe) => void;
  middlePanStart: (screenX: number, screenY: number) => void;
  middlePanMove: (screenX: number, screenY: number) => void;
  middlePanEnd: () => void;
  deleteSelected: () => boolean;
  clearSelection: () => void;
  getSelectedSummary: () => {
    annotations: CanvasObject[];
    boards: Board[];
  };
};
const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
function make<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
}
const color = (s: string) => {
  const a = s.match(/\d+/g);
  return a && a.length >= 3
    ? "#" +
        a
          .slice(0, 3)
          .map((v) => Number(v).toString(16).padStart(2, "0"))
          .join("")
    : "#000000";
};
async function photo(file: File) {
  if (
    !file ||
    !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
    file.size > 12000000
  )
    throw Error("Нужен PNG, JPEG или WebP до 12 МБ");
  const image = await createImageBitmap(file);
  try {
    const c = make("canvas");
    for (const size of [1600, 1200, 900, 640, 420]) {
      const scale = Math.min(1, size / Math.max(image.width, image.height));
      c.width = Math.max(1, Math.round(image.width * scale));
      c.height = Math.max(1, Math.round(image.height * scale));
      c.getContext("2d")!.drawImage(image, 0, 0, c.width, c.height);
      const data = c.toDataURL("image/webp", 0.84);
      if (data.length <= 160000) return data;
    }
    throw Error("Слишком большое изображение");
  } finally {
    image.close();
  }
}
export function properties(
  focus: (id: string) => void,
  setTool: (name: string) => void,
  frames: Map<HTMLIFrameElement, string>,
  current: () => Project | undefined,
  call: Request,
  transaction: Transaction,
  flushLayout: () => Promise<void>,
  canvasBridge?: CanvasBridge,
  appClient?: App,
) {
  const panel = get("panel"),
    fields = get("fields"),
    select = get<HTMLSelectElement>("boards"),
    inspect = get("inspect"),
    status = get("status"),
    share = get<HTMLButtonElement>("share"),
    apply = get<HTMLButtonElement>("apply");
  let id = "",
    pick: Picked | undefined,
    pickHint: { tag: string; path: string; line: number } | undefined,
    history = false,
    epoch = 0,
    base = 0;
  type Step = string | Layout;
  let undo: Step[] = [],
    redo: Step[] = [],
    projectId = "";
  const message = (s: string) => {
    status.textContent = s;
  };
  const guard = (fn: () => Promise<void>) => {
    fn().catch((e) => message(String(e)));
  };
  function post(frame: HTMLIFrameElement, data: object) {
    frame.contentWindow?.postMessage(
      { ...data, nonce: frames.get(frame) },
      "*",
    );
  }
  let tool = "arrow";
  const selecting = () => tool === "arrow";
  function ready(frame: HTMLIFrameElement) {
    post(frame, {
      type: "mode",
      enabled: selecting() && !history,
      textOnly: false,
    });
    if (
      pick &&
      frame.parentElement?.dataset.id === pick.artboardId &&
      pick.previewRevision !== frame.dataset.rev
    ) {
      board();
      message("Страница обновлена · выберите элемент заново");
    }
  }
  function modes() {
    inspect.setAttribute("aria-pressed", String(!panel.hidden && !history));
    get("workspace").classList.toggle("inspect", !panel.hidden && !history);
    for (const frame of frames.keys()) ready(frame);
  }
  function button(text: string, fn: () => void) {
    const b = make("button", text);
    b.onclick = fn;
    return b;
  }
  function row(...children: HTMLElement[]) {
    const d = make("div");
    d.className = "pair";
    d.append(...children);
    fields.append(d);
  }
  function heading(text: string) {
    fields.append(make("h4", text));
  }
  function note(text: string) {
    fields.append(make("p", text));
  }
  function input(
    name: string,
    title: string,
    value: string | number,
    type = "number",
    options?: string[],
  ) {
    const label = make("label", title);
    const e = options
      ? make("select")
      : type === "textarea"
        ? make("textarea")
        : make("input");
    if (e instanceof HTMLInputElement) e.type = type;
    if (options) for (const item of options) e.append(new Option(item, item));
    e.id = "prop-" + name;
    e.value = String(value);
    label.append(e);
    return label;
  }
  function clear() {
    epoch++;
    pick = undefined;
    pickHint = undefined;
    fields.replaceChildren();
    panel.querySelector(".scroll")!.scrollTop = 0;
    share.hidden = true;
    get("actions").hidden = select.hidden = history;
  }
  function mark() {
    for (const n of document.querySelectorAll<HTMLElement>(".board"))
      n.classList.toggle(
        "active",
        n.dataset.id === id && !history && !panel.hidden,
      );
  }
  function remember(key: Step) {
    undo = [...undo, key].slice(-18);
    redo = [];
  }
  async function commit(
    fn: (data: Project) => Promise<void>,
    done = "Изменения сохранены",
  ) {
    await transaction(async (data) => {
      if (data.revision !== base)
        throw Error("Версия изменилась · выберите объект заново");
      await fn(data);
    });
    board();
    message(done);
  }
  function board() {
    clear();
    modes();
    mark();
    const data = current(),
      b = data?.layout.boards.find((b) => b.id === id);
    if (!b || !data) {
      note("Добавьте страницу через Codex");
      apply.disabled = true;
      return;
    }
    base = data.revision;
    apply.disabled = false;
    select.value = id;
    row(button("Вписать эту рамку", () => focus(id)));
    note(
      "Клик по тексту, фото или блоку открывает его настройки. Для добавления выберите контейнер.",
    );
    heading("Рамка");
    row(
      input(
        "name",
        "Название",
        b.name ?? b.id[0].toUpperCase() + b.id.slice(1),
        "text",
      ),
    );
    const val = (k: string) => get<HTMLInputElement>("prop-" + k).value;
    row(input("x", "X", b.x), input("y", "Y", b.y));
    row(input("w", "Ширина", b.w), input("h", "Высота", b.h));
    row(
      ...[
        ["Desktop", 1440, 960],
        ["Tablet", 768, 1024],
        ["Mobile", 390, 844],
      ].map(([label, w, h]) =>
        button(String(label), () => {
          get<HTMLInputElement>("prop-w").value = String(w);
          get<HTMLInputElement>("prop-h").value = String(h);
        }),
      ),
    );
    let bg = b.background;
    row(
      input("bg", "Фон страницы", bg ?? "#ffffff", "color"),
      button("Из CSS", () => {
        bg = undefined;
        message("Примените для сброса фона");
      }),
    );
    get<HTMLInputElement>("prop-bg").oninput = () => {
      bg = val("bg");
    };
    note(b.entry ?? "Статическая рамка");
    const save = (action: string) =>
      guard(() =>
        commit(async (p) => {
          const layout = structuredClone(p.layout),
            items = layout.boards;
          const i = items.findIndex((n) => n.id === id);
          if (action === "edit") {
            const next: Board = {
              ...items[i],
              name: val("name"),
              x: +val("x"),
              y: +val("y"),
              w: +val("w"),
              h: +val("h"),
              background: bg,
            };
            if (
              !next.name?.trim() ||
              next.w < 300 ||
              next.w > 2560 ||
              next.h < 240 ||
              next.h > 2400
            )
              throw Error(
                "Укажите название, ширину 300–2560 и высоту 240–2400",
              );
            items[i] = next;
          } else if (action === "duplicate") {
            const copy = {
              ...items[i],
              id: "copy-" + crypto.randomUUID().slice(0, 8),
              name: (val("name") + " · копия").slice(0, 64),
              x: Math.max(...items.map((o) => o.x + o.w)) + 120,
            };
            items.push(copy);
          } else items.splice(i, 1);
          const args = { expectedRevision: p.revision };
          await call("canvas_set_layout", { ...args, layout });
          remember(p.layout);
        }),
      );
    apply.onclick = () => save("edit");
    const remove = button("Убрать", () => {
      if (remove.textContent === "Убрать") {
        remove.textContent = "Подтвердить";
        return;
      }
      save("delete");
    });
    remove.id = "remove";
    row(
      button("Дублировать", () => save("duplicate")),
      remove,
    );
  }
  function sync(data: Project) {
    if (projectId !== data.id) {
      projectId = data.id;
      undo = [];
      redo = [];
      id = "";
      pick = undefined;
    }
    select.replaceChildren(
      ...data.layout.boards.map(
        (b) =>
          new Option(b.name ?? b.id[0].toUpperCase() + b.id.slice(1), b.id),
      ),
    );
    if (!data.layout.boards.some((b) => b.id === id)) {
      id = data.layout.boards[0]?.id ?? "";
      pick = undefined;
    }
    select.value = id;
    if (!panel.hidden && !history && !pick) board();
    else if (pick && data.layout.boards.some((b) => b.id === id))
      base = data.revision;
  }
  function open(on: boolean) {
    if (on && !selecting() && tool !== "mode") choose("arrow");
    panel.hidden = !on;
    history = false;
    if (on) {
      board();
    } else {
      clear();
      modes();
      mark();
    }
  }
  const menu = get("menu"),
    options = get("options"),
    shapesMenu = get("shapes-menu"),
    shapeBtn = get("shape"),
    shapeCaret = get("shape-caret"),
    shapeIcon = get("shape-icon"),
    askComposer = get("ask-composer"),
    askSummary = get("ask-summary"),
    askNote = get<HTMLTextAreaElement>("ask-note");
  let lastShape = "arrow";
  const SHAPE_SVG: Record<string, string> = {
    rect: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
    circle: '<circle cx="12" cy="12" r="8.5"/>',
    line: '<path d="M5 19L19 5"/>',
    arrow: '<path d="M5 19L19 5M10 5h9v9"/>',
    grid: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M10 4v16"/>',
    section:
      '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/>',
  };
  function setShapesOpen(on: boolean) {
    shapesMenu.hidden = !on;
    shapeCaret.setAttribute("aria-expanded", String(on));
  }
  function settings(on: boolean) {
    options.hidden = !on;
    menu.setAttribute("aria-expanded", String(on));
  }
  menu.onclick = () => settings(Boolean(options.hidden));
  shapeCaret.onclick = (e) => {
    e.stopPropagation();
    setShapesOpen(Boolean(shapesMenu.hidden));
  };
  document.addEventListener("pointerdown", (e) => {
    const t = e.target as Node;
    if (!options.contains(t) && !menu.contains(t)) settings(false);
    if (!shapesMenu.contains(t) && !shapeCaret.contains(t))
      setShapesOpen(false);
  });
  function choose(name: string) {
    tool = name;
    if (name.startsWith("shape:")) {
      lastShape = name.slice(6);
      shapeIcon.innerHTML = SHAPE_SVG[lastShape] ?? SHAPE_SVG.arrow;
    }
    for (const k of ["arrow", "hand", "text", "mode", "play"])
      get(k).setAttribute("aria-pressed", String(k === tool));
    shapeBtn.setAttribute("aria-pressed", String(tool.startsWith("shape:")));
    for (const btn of shapesMenu.querySelectorAll<HTMLButtonElement>(
      "[data-shape]",
    )) {
      btn.setAttribute("aria-pressed", String(btn.dataset.shape === lastShape));
    }
    setShapesOpen(false);
    setTool(tool);
    open(false);
  }
  for (const name of ["arrow", "hand", "text", "mode", "play"])
    get(name).onclick = () => choose(tool === name ? "arrow" : name);
  shapeBtn.onclick = () =>
    choose(tool === `shape:${lastShape}` ? "arrow" : `shape:${lastShape}`);
  for (const btn of shapesMenu.querySelectorAll<HTMLButtonElement>(
    "[data-shape]",
  )) {
    btn.onclick = () => choose(`shape:${btn.dataset.shape}`);
  }
  function renderAskSummary() {
    const parts: string[] = [];
    if (pick) {
      const loc = pickHint
        ? `<${pickHint.tag}> · ${pickHint.path.split("/").pop()}:${pickHint.line}`
        : `элемент (${pick.artboardId})`;
      const txt = pick.visible ? ` «${pick.visible.slice(0, 60)}»` : "";
      parts.push(`• Внутри рамки ${pick.artboardId}: ${loc}${txt}`);
    }
    const summary = canvasBridge?.getSelectedSummary();
    if (summary) {
      for (const b of summary.boards) {
        parts.push(`• Рамка ${b.name ?? b.id} (${b.w}×${b.h})`);
      }
      for (const a of summary.annotations) {
        if (a.kind === "text")
          parts.push(`• [text] «${(a.text ?? "").trim()}» (${a.x}, ${a.y})`);
        else if (a.kind === "frame" || a.kind === "section")
          parts.push(`• [${a.kind}] "${a.label ?? a.kind}" (${a.w}×${a.h})`);
        else if (isSegmentObject(a))
          parts.push(`• [${a.kind}] (${a.x1}, ${a.y1}) → (${a.x2}, ${a.y2})`);
        else parts.push(`• [${a.kind}] (${a.w}×${a.h} @ ${a.x}, ${a.y})`);
      }
    }
    get("ask-submit").textContent = appClient?.getHostCapabilities()?.message
      ? "Передать в Codex"
      : "Подготовить для чата";
    get("ask-fallback").hidden = true;
    askSummary.textContent =
      parts.length > 0
        ? parts.join("\n")
        : "Выберите элемент внутри рамки (кликом в режиме V) или объекты на холсте.";
    askSummary.style.whiteSpace = "pre-wrap";
  }
  get("stage").addEventListener("lostpointercapture", () => {
    if (!askComposer.hidden) renderAskSummary();
  });
  function buildAskPrompt() {
    const lines: string[] = [];
    const proj = current();
    if (proj) lines.push(`Проект ${proj.id} (v${proj.revision}).`);
    if (askNote.value.trim()) lines.push(`Задача: ${askNote.value.trim()}`);
    if (pick) {
      const loc = pickHint
        ? `<${pickHint.tag}> (${pickHint.path}:${pickHint.line})`
        : pick.artboardId;
      lines.push(
        `Выбранный элемент: ${loc}${pick.visible ? ` "${pick.visible.slice(0, 120)}"` : ""} [key=${pick.key}]`,
      );
    }
    const summary = canvasBridge?.getSelectedSummary();
    if (
      summary &&
      (summary.boards.length > 0 || summary.annotations.length > 0)
    ) {
      lines.push("Элементы / аннотации на холсте:");
      for (const b of summary.boards) {
        lines.push(`- [artboard ${b.id}] ${b.name ?? b.id} (${b.w}×${b.h})`);
      }
      for (const a of summary.annotations) {
        if (a.kind === "text")
          lines.push(`- [text] "${(a.text ?? "").trim()}" @ (${a.x}, ${a.y})`);
        else if (a.kind === "frame" || a.kind === "section")
          lines.push(
            `- [${a.kind}] "${a.label ?? a.kind}" (${a.w}×${a.h} @ ${a.x}, ${a.y})`,
          );
        else if (isSegmentObject(a))
          lines.push(`- [${a.kind}] (${a.x1}, ${a.y1}) -> (${a.x2}, ${a.y2})`);
        else lines.push(`- [${a.kind}] (${a.w}×${a.h} @ ${a.x}, ${a.y})`);
      }
    }
    return lines.join("\n");
  }
  let sharing: Promise<void> | undefined;
  function shareCurrent() {
    const job = (sharing ?? Promise.resolve())
      .catch(() => {})
      .then(saveSelection);
    sharing = job;
    return job;
  }
  async function saveSelection() {
    const selected = pick;
    const summary = canvasBridge?.getSelectedSummary();
    const selection = selected ?? {
      boardIds: summary?.boards.map((b) => b.id) ?? [],
      annotationIds: summary?.annotations.map((a) => a.id) ?? [],
    };
    await flushLayout();
    if (selected !== pick)
      throw Error("Выделение изменилось. Повторите отправку.");
    await call("canvas_set_selection", { selection });
  }
  get("ask").onclick = () => {
    if (!askComposer.hidden) {
      askComposer.hidden = true;
      return;
    }
    if (!pick || !share.hidden) {
      guard(async () => {
        await shareCurrent();
        message("Выбор сохранён · опишите правку или продолжайте в чате Codex");
      });
    }
    askComposer.hidden = !askComposer.hidden;
    if (!askComposer.hidden) {
      renderAskSummary();
      requestAnimationFrame(() => askNote.focus());
    }
  };
  get("ask-close").onclick = () => {
    askComposer.hidden = true;
  };
  const copyFallback = get<HTMLTextAreaElement>("ask-fallback");
  function manualCopy(text: string) {
    copyFallback.hidden = false;
    copyFallback.value = text;
    copyFallback.focus();
    copyFallback.select();
    message("Нажмите Ctrl+C и вставьте текст в чат Codex");
  }
  if (!appClient?.getHostCapabilities()?.message)
    get("ask-submit").textContent = "Подготовить для чата";
  get("ask-copy").onclick = async () => {
    const promptText = buildAskPrompt();
    try {
      await navigator.clipboard.writeText(promptText);
      message("Промпт скопирован в буфер обмена");
    } catch {
      manualCopy(promptText);
    }
  };
  get("ask-submit").onclick = () =>
    guard(async () => {
      await shareCurrent();
      const promptText = buildAskPrompt();
      if (appClient?.getHostCapabilities()?.updateModelContext) {
        await appClient
          .updateModelContext({
            content: [{ type: "text", text: promptText }],
          })
          .catch(() => {});
      }
      if (appClient?.getHostCapabilities()?.message) {
        const res = await appClient.sendMessage({
          role: "user",
          content: [{ type: "text", text: promptText }],
        });
        if (!res.isError) {
          askComposer.hidden = true;
          askNote.value = "";
          message("Запрос передан в Codex");
          return;
        }
      }
      try {
        await navigator.clipboard.writeText(promptText);
        message("Выбор сохранён для Codex · промпт скопирован в буфер обмена");
      } catch {
        manualCopy(promptText);
        return;
      }
      askComposer.hidden = true;
    });
  function shortcut(code: string) {
    if (code === "Escape") {
      settings(false);
      setShapesOpen(false);
      askComposer.hidden = true;
      canvasBridge?.clearSelection();
      choose("arrow");
      return;
    }
    if (code === "Delete" || code === "Backspace") {
      if (!pick && !history) {
        canvasBridge?.deleteSelected();
        if (!askComposer.hidden) renderAskSummary();
      }
      return;
    }
    if (code === "KeyC") {
      get("ask").click();
      return;
    }
    const name = (
      {
        KeyV: "arrow",
        KeyH: "hand",
        KeyT: "text",
        KeyF: "mode",
        KeyP: "play",
        KeyR: "shape:rect",
        KeyO: "shape:circle",
        KeyL: "shape:line",
        KeyA: "shape:arrow",
        KeyG: "shape:grid",
        KeyS: "shape:section",
      } as Record<string, string>
    )[code];
    if (name) choose(name);
  }
  window.addEventListener("keydown", (e) => {
    if (
      !e.repeat &&
      !e.altKey &&
      (e.ctrlKey || e.metaKey) &&
      ["KeyZ", "KeyY"].includes(e.code) &&
      !(e.target as Element).closest("input,textarea,select,[contenteditable]")
    ) {
      e.preventDefault();
      restore(e.code === "KeyY" || e.shiftKey);
      return;
    }
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (
      e.code === "Escape" ||
      !(e.target as Element)?.closest?.(
        "input,textarea,select,[contenteditable]",
      )
    )
      shortcut(e.code);
  });
  inspect.onclick = () => open(Boolean(panel.hidden || history));
  get("close").onclick = () => open(false);
  select.onchange = () => {
    id = select.value;
    board();
  };
  get("stage").addEventListener("pointerdown", (e) => {
    const t = e.target as Element;
    const item = t.closest<HTMLElement>(".board");
    if (
      t.closest(
        "nav, #shapes-menu, #ask-composer, .co-inline-editor, .handle",
      ) ||
      tool !== "arrow" ||
      e.button !== 0 ||
      get("stage").classList.contains("space")
    )
      return;
    if (item) {
      id = item.dataset.id!;
      open(true);
    } else if (!panel.hidden) open(false);
  });
  function restore(forward: boolean, explicit?: string) {
    guard(async () => {
      await transaction(async (p) => {
        const from = forward ? redo : undo,
          to = forward ? undo : redo;
        const key = explicit ?? from.at(-1);
        if (!key)
          throw Error(
            forward ? "Нет действий для повтора" : "Нет действий для отмены",
          );
        let back: Step;
        if (typeof key === "string") {
          back = (
            await call("canvas_restore", {
              snapshotId: key,
              expectedRevision: p.revision,
            })
          ).undo;
        } else {
          back = p.layout;
          await call("canvas_set_layout", {
            layout: { ...key, camera: p.layout.camera },
            expectedRevision: p.revision,
          });
        }
        if (explicit !== undefined) {
          remember(back);
        } else {
          from.pop();
          to.push(back);
        }
      });
      if (history) showHistory();
      else open(false);
      message("Версия восстановлена");
    });
  }
  function showHistory() {
    history = true;
    panel.hidden = false;
    clear();
    modes();
    mark();
    heading("История проекта");
    note(
      "Последние 20 снимков хранятся локально. Отмена восстанавливает исходники и расположение. Сохраните внешние правки перед откатом.",
    );
    const prev = button("↶ Отмена", () => restore(false)),
      next = button("↷ Повтор", () => restore(true));
    prev.disabled = !undo.length;
    next.disabled = !redo.length;
    row(prev, next);
    row(
      button("Сохранить снимок", () =>
        guard(async () => {
          const { snapshotId } = await call("canvas_snapshot", {
            expectedRevision: current()!.revision,
          });
          remember(snapshotId);
          showHistory();
          message("Снимок · " + snapshotId);
        }),
      ),
    );
    row(
      input(
        "snap",
        "Идентификатор снимка",
        undo.filter((v): v is string => typeof v === "string").at(-1) ?? "",
        "text",
      ),
    );
    row(
      button("Восстановить по ID", () =>
        restore(false, get<HTMLInputElement>("prop-snap").value.trim()),
      ),
    );
    heading("Экспорт");
    row(
      button("Исходники ZIP", () =>
        guard(async () =>
          message(
            (
              await call("canvas_export", {
                expectedRevision: current()!.revision,
              })
            ).path,
          ),
        ),
      ),
    );
    row(button("Вернуться к свойствам", () => open(true)));
  }
  get("history").onclick = showHistory;
  window.addEventListener("message", (e) => {
    if (e.origin !== "null" || !current()) return;
    if (
      typeof e.data?.kind === "string" &&
      e.data.kind.startsWith("middle-pan-") &&
      e.data.kind !== "middle-pan-end" &&
      (!Number.isFinite(e.data.screenX) || !Number.isFinite(e.data.screenY))
    )
      return;
    if (e.data?.kind === "middle-pan-start") {
      for (const [frame, nonce] of frames)
        if (frame.contentWindow === e.source && e.data.nonce === nonce) {
          canvasBridge?.middlePanStart(
            Number(e.data.screenX ?? 0),
            Number(e.data.screenY ?? 0),
          );
        }
      return;
    }
    if (e.data?.kind === "middle-pan-move") {
      for (const [frame, nonce] of frames)
        if (frame.contentWindow === e.source && e.data.nonce === nonce) {
          canvasBridge?.middlePanMove(
            Number(e.data.screenX ?? 0),
            Number(e.data.screenY ?? 0),
          );
        }
      return;
    }
    if (e.data?.kind === "middle-pan-end") {
      for (const [frame, nonce] of frames)
        if (frame.contentWindow === e.source && e.data.nonce === nonce) {
          canvasBridge?.middlePanEnd();
        }
      return;
    }
    if (e.data?.kind === "probe-result") {
      for (const [frame, nonce] of frames)
        if (frame.contentWindow === e.source && e.data.nonce === nonce) {
          const boardId = frame.parentElement?.dataset.id;
          if (boardId) {
            canvasBridge?.onProbeResult({
              boardId,
              element: e.data.element ?? null,
              spaceRect: e.data.spaceRect,
              guides: e.data.guides,
            });
          }
        }
      return;
    }
    if (e.data?.kind === "shortcut") {
      for (const [frame, nonce] of frames)
        if (
          frame.contentWindow === e.source &&
          e.data.nonce === nonce &&
          typeof e.data.code === "string" &&
          /^(Escape|Key[VHTFPROLAGS])$/.test(e.data.code)
        )
          shortcut(e.data.code);
      return;
    }
    if (!selecting() || history) return;
    if (e.data?.kind === "move" && pick && pick.key === e.data.key) {
      const { x, y } = e.data;
      if (
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        Math.abs(x) > 9999 ||
        Math.abs(y) > 9999
      )
        return;
      for (const [frame, nonce] of frames)
        if (
          e.source === frame.contentWindow &&
          nonce === e.data.nonce &&
          frame.parentElement?.dataset.id === id
        ) {
          const a = get<HTMLInputElement>("prop-dx"),
            b = get<HTMLInputElement>("prop-dy");
          if (a && b) {
            a.value = String(x);
            b.value = String(y);
            a.dispatchEvent(new Event("input"));
          }
        }
      return;
    }
    if (e.data?.kind !== "pick") return;
    for (const [frame, nonce] of frames) {
      if (
        frame.contentWindow !== e.source ||
        nonce !== e.data.nonce ||
        !frame.isConnected ||
        !frame.dataset.rev
      )
        continue;
      const { key, visible, styles, repeat } = e.data;
      if (
        typeof key !== "string" ||
        !/^[a-f0-9]{20}$/.test(key) ||
        typeof visible !== "string" ||
        visible.length > 2000 ||
        !styles ||
        Object.values(styles).some(
          (v) => typeof v !== "string" || v.length > 512,
        )
      )
        return;
      for (const other of frames.keys()) if (frame !== other) ready(other);
      canvasBridge?.clearSelection();
      panel.hidden = false;
      settings(false);
      inspect.setAttribute("aria-pressed", "true");
      clear();
      id = frame.parentElement!.dataset.id!;
      select.value = id;
      mark();
      const selection = {
        artboardId: id,
        key,
        previewRevision: frame.dataset.rev,
        visible,
      };
      pick = selection;
      const token = epoch;
      apply.disabled = true;
      guard(async () => {
        const { hint } = await call("canvas_inspect", { selection });
        if (token !== epoch) return;
        base = current()!.revision;
        element(frame, selection, hint, styles, repeat);
        pickHint = hint;
        if (!askComposer.hidden) renderAskSummary();
      });
    }
  });
  function element(
    frame: HTMLIFrameElement,
    selection: Picked,
    hint: {
      tag: string;
      path: string;
      line: number;
      text?: string;
      alt?: string;
    },
    styles: Record<string, string>,
    repeat: boolean,
  ) {
    const tag = hint.tag;
    const patch: Record<string, any> = {},
      style: Record<string, any> = {};
    apply.disabled = false;
    share.hidden = false;
    heading(
      "<" + tag + "> · " + hint.path.split("/").pop() + " · " + hint.line,
    );
    row(
      button("↑ Родитель", () => post(frame, { type: "up" })),
      button("К рамке", board),
    );
    if (!hint.path.startsWith("src/pages/"))
      note("Общий компонент. Правка затронет страницы с этим компонентом.");
    if (repeat)
      note("Повторяющийся шаблон. Изменения затронут все его экземпляры.");
    if (
      current()!.layout.boards.filter(
        (b) =>
          b.entry === current()!.layout.boards.find((x) => x.id === id)?.entry,
      ).length > 1
    )
      note("Общий исходник для нескольких рамок.");
    share.onclick = () =>
      guard(async () => {
        await call("canvas_set_selection", { selection });
        message("Выбор сохранён · напишите команду в чате Codex");
      });
    const send = (action: string, extra: Record<string, unknown> = {}) =>
      guard(() =>
        commit(async (p) => {
          const result = await call("canvas_edit_element", {
            selection,
            expectedRevision: p.revision,
            change: { action, ...extra },
          });
          remember(result.undo);
        }),
      );
    apply.onclick = () => send("edit", { ...patch, style });
    function field(
      name: string,
      title: string,
      options?: string[],
      type = "number",
    ) {
      const raw =
        name === "textAlign" && styles[name] === "start"
          ? "left"
          : (styles[name] ?? "");
      const label = input(
        name,
        title,
        options
          ? raw.split(",")[0].replaceAll('"', "")
          : type === "color"
            ? color(raw)
            : Number.isFinite(parseFloat(raw))
              ? Math.round(parseFloat(raw) * 100) / 100
              : "",
        type,
        options,
      );
      const e = label.lastElementChild as HTMLInputElement;
      if (e.type === "number") e.step = "any";
      if (name === "opacity") e.step = ".05";
      e.oninput = () => {
        if (!e.value) return;
        const v = options || type === "color" ? e.value : Number(e.value);
        style[name] = v;
        post(frame, {
          type: "preview",
          style: {
            [name]:
              typeof v === "number" && !["opacity", "fontWeight"].includes(name)
                ? v + "px"
                : v,
          },
        });
      };
      return label;
    }
    if (hint.text !== undefined) {
      heading("Текст");
      row(input("text", "Содержание", hint.text, "textarea"));
      get("prop-text").oninput = (e) => {
        patch.text = (e.target as HTMLTextAreaElement).value;
        post(frame, { type: "text", value: patch.text, previous: hint.text });
      };
    }
    if (tag !== "img" && tag !== "svg") {
      row(
        field("fontFamily", "Шрифт", [
          "Arial",
          "Georgia",
          "Tahoma",
          "Verdana",
          "Times New Roman",
          "monospace",
          "system-ui",
        ]),
        field("fontSize", "Размер"),
      );
      row(
        field("fontWeight", "Насыщенность"),
        field("lineHeight", "Высота строки"),
      );
      row(
        field("letterSpacing", "Интервал"),
        field("textAlign", "Выравнивание", [
          "left",
          "center",
          "right",
          "justify",
        ]),
      );
    }
    const container = [
      "section",
      "div",
      "header",
      "main",
      "footer",
      "article",
      "aside",
      "nav",
      "figure",
      "form",
    ].includes(tag);
    if (tag === "img" || container) {
      heading(tag === "img" ? "Фотография" : "Добавить в контейнер");
      row(input("alt", "Описание фото", hint.alt ?? "", "text"));
      const alt = get<HTMLInputElement>("prop-alt");
      if (tag === "img") alt.oninput = () => (patch.alt = alt.value);
      const file = make("input");
      file.id = "photo";
      file.type = "file";
      file.accept = "image/jpeg,image/png,image/webp";
      file.onchange = () =>
        guard(async () => {
          const epochBefore = epoch;
          apply.disabled = true;
          try {
            const image = await photo(file.files![0]);
            if (epochBefore !== epoch) return;
            patch.image = image;
            if (tag === "img") post(frame, { type: "photo", image });
            message("Фото подготовлено · подтвердите изменение");
          } finally {
            if (epochBefore === epoch) apply.disabled = false;
          }
        });
      row(file);
      if (container) {
        row(
          button("+ Фото", () =>
            send("insertPhoto", { image: patch.image, alt: alt.value }),
          ),
          button("+ Текст", () => send("insertText")),
          button("+ Кнопка", () => send("insertButton")),
        );
      } else {
        row(
          field("objectFit", "Кадрирование", [
            "cover",
            "contain",
            "fill",
            "none",
          ]),
        );
        const [x, y] = styles.objectPosition.split(" ");
        row(
          input("fx", "Фокус X %", parseInt(x) || 0),
          input("fy", "Фокус Y %", parseInt(y) || 0),
        );
        for (const k of ["fx", "fy"])
          get("prop-" + k).oninput = () => {
            style.objectPosition =
              get<HTMLInputElement>("prop-fx").value +
              "% " +
              get<HTMLInputElement>("prop-fy").value +
              "%";
            post(frame, {
              type: "preview",
              style: { objectPosition: style.objectPosition },
            });
          };
      }
    }
    heading("Размер и положение");
    note("Перетащите выбранный элемент на странице или задайте сдвиг.");
    row(field("width", "Ширина"), field("height", "Высота"));
    const [x, y] = styles.translate.split(" ");
    row(
      input("dx", "Сдвиг X", parseInt(x) || 0),
      input("dy", "Сдвиг Y", parseInt(y) || 0),
    );
    for (const k of ["dx", "dy"])
      get("prop-" + k).oninput = () => {
        style.translate =
          get<HTMLInputElement>("prop-dx").value +
          "px " +
          get<HTMLInputElement>("prop-dy").value +
          "px";
        post(frame, { type: "preview", style: { translate: style.translate } });
      };
    row(field("padding", "Внутри"), field("margin", "Снаружи"));
    heading("Оформление");
    row(
      field("color", "Текст", undefined, "color"),
      field("backgroundColor", "Заливка", undefined, "color"),
    );
    row(field("opacity", "Прозрачность"), field("borderRadius", "Скругление"));
    row(
      field("borderWidth", "Обводка"),
      field("borderColor", "Цвет", undefined, "color"),
    );
    row(
      field("borderStyle", "Стиль", ["none", "solid", "dashed"]),
      field("boxShadow", "Тень", [
        "none",
        "0 4px 16px #00000026",
        "0 12px 40px #00000040",
      ]),
    );
    if (container) {
      heading("Компоновка");
      row(
        field("display", "Режим", [
          "block",
          "flex",
          "grid",
          "inline-block",
          "inline-flex",
          "inline",
        ]),
        field("gap", "Промежуток"),
      );
      row(
        field("flexDirection", "Направление", ["row", "column"]),
        field("alignItems", "Поперёк", [
          "stretch",
          "center",
          "flex-start",
          "flex-end",
        ]),
      );
      row(
        field("justifyContent", "По оси", [
          "flex-start",
          "center",
          "flex-end",
          "space-between",
        ]),
      );
      row(input("columns", "Столбцы Grid", 2));
      get("prop-columns").oninput = (e) => {
        style.gridTemplateColumns =
          "repeat(" + (e.target as HTMLInputElement).value + ", 1fr)";
        post(frame, {
          type: "preview",
          style: { gridTemplateColumns: style.gridTemplateColumns },
        });
      };
    }
    const del = button("Удалить", () => {
      if (del.textContent === "Удалить") {
        del.textContent = "Подтвердить";
        return;
      }
      send("delete");
    });
    del.id = "remove";
    row(
      button("Дублировать", () => send("duplicate")),
      del,
    );
  }
  function externalChange() {
    undo = [];
    redo = [];
    if (history) showHistory();
  }
  return { ready, sync, choose, remember, externalChange };
}
