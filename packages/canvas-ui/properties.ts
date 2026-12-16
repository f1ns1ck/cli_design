import type { App } from "@modelcontextprotocol/ext-apps";
import type { IframeProbe } from "../canvas-core";
import { installAsk } from "./ask";
import type { CanvasObject, Layout, Project } from "../contracts";
import { isContainer } from "../preview-runtime/containers";
import { layoutFields } from "./layout-fields";
import { imageFields, type Photo } from "./image-fields";
type Board = Layout["boards"][number];
type Picked = {
  instance: number;
  artboardId: string;
  key: string;
  previewRevision: string;
  visible: string;
};
type Request = (name: string, args?: Record<string, unknown>) => Promise<any>;
type Transaction = (fn: (project: Project) => Promise<void>) => Promise<void>;
type CanvasBridge = {
  resizeBoard:(id:string,axis:"w"|"h"|"x"|"y",value:number)=>void;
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
  refreshFrames?: () => Promise<void>,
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
  type SizeStep = { snapshot: string; before: Picked; after: Picked };
  type Step = string | Layout | SizeStep;
  const dimensionFields = "#prop-width,#prop-height,#prop-dx,#prop-dy,#prop-w,#prop-h,#prop-x,#prop-y,#mode-width,#mode-height";
  let resume: { layer: Picked; field: string; scroll: number; epoch: number } | undefined;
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
    if (resume && resume.epoch === epoch && !panel.hidden &&
        resume.layer.artboardId === frame.parentElement?.dataset.id &&
        resume.layer.previewRevision === frame.dataset.rev && !frame.dataset.updating) {
      post(frame, { type:"layer-pick", key:resume.layer.key, instance:resume.layer.instance ?? 0, restore:true });
      return;
    }
    if (
      pick &&
      frame.parentElement?.dataset.id === pick.artboardId &&
      pick.previewRevision !== frame.dataset.rev
    ) {
      board();
      void ask.refresh();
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
  type Layer = {
    key: string;
    instance: number;
    depth: number;
    tag: string;
    label: string;
  };
  const trees = new WeakMap<
    HTMLIFrameElement,
    { list: Layer[]; revision: string }
  >();
  let clipboard: Picked | undefined,
    repeated = false;
  let group: Picked[] = [];
  const tree = get("tree"),
    layers = get("layers"),
    source = get("source"),
    presets = get("presets");
  function tab(name: string) {
    get<HTMLButtonElement>("export-component").disabled = !pick || group.length > 1;
    for (const b of get("tabs").children)
      b.setAttribute("aria-pressed", String(name === b.id));
    fields.hidden = name !== "properties";
    panel.dataset.tab = name;
    get("code-view").hidden = name !== "code";
    get("tweak-view").hidden = name !== "tweaks";
    get("actions").hidden =
      history || name === "code" || (name === "tweaks" && !pick);
    select.hidden = tree.hidden = history || name === "tweaks";
    if (name === "tweaks") void variables();
    if (name === "code" && pick)
      for (const f of frames.keys())
        if (f.parentElement?.dataset.id === id)
          post(f, { type: "computed", key: pick.key });
    panel.querySelector(".scroll")!.scrollTop = 0;
  }
  for (const name of ["properties", "code", "tweaks"])
    get(name).onclick = () => tab(name);
  let dragging:
    { item: Layer; frame: HTMLIFrameElement; revision: string } | undefined;
  function structuralEdit(
    selection: Picked,
    targetKey: string,
    action: "before" | "after" | "inside" | "paste" | "pasteAfter",
  ) {
    const copying = action === "paste" || action === "pasteAfter";
    const stamp = epoch;
    guard(async () => {
      try {
        await commit(async (p) => {
          if (stamp !== epoch || id !== selection.artboardId)
            throw Error("Выбор изменился. Повторите действие");
          const r = await call("canvas_edit_element", {
            selection,
            expectedRevision: p.revision,
            change: { action, targetKey },
          });
          remember(r.undo);
          // Only our own paste can advance the clipboard to a new revision.
          if (copying && clipboard === selection && r.pasted)
            clipboard = { ...selection, ...r.pasted, instance: 0 };
        }, copying ? "Слой вставлен" : "Слой перемещён");
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        if (/STALE_SELECTION|CONFLICT/.test(text))
          message(copying
            ? "Страница изменилась. Скопируйте слой заново"
            : "Страница изменилась. Выберите слои заново");
        else if (text.includes("SOURCE_TOO_LARGE"))
          message("Файл слишком большой. Выберите слой меньшего размера");
        else if (text.includes("BUILD_FAILED"))
          message("Не удалось собрать страницу. Изменения отменены");
        else message(text);
      }
    });
  }
  function clipboardAction(copy: boolean) {
    if (!pick || group.length !== 1) return message("Выберите один слой");
    if (repeated || pick.instance)
      return message("Выберите слой вне повторяющегося шаблона");
    if (copy) {
      clipboard = pick;
      return message("Слой скопирован. Выберите место и нажмите Ctrl+V");
    }
    if (!clipboard) return message("Сначала скопируйте слой");
    if (clipboard.artboardId !== pick.artboardId)
      return message("Выберите место для вставки в той же рамке");
    if (clipboard.previewRevision !== pick.previewRevision)
      return message("Страница изменилась. Скопируйте слой заново");
    if (!pickHint) return message("Дождитесь загрузки свойств слоя");
    const inside = isContainer(pickHint.tag) && clipboard.key !== pick.key;
    structuralEdit(clipboard, pick.key, inside ? "paste" : "pasteAfter");
  }
  function showTree() {
    const frame = [...frames.keys()].find(
      (f) => f.parentElement?.dataset.id === id,
    );
    const snapshot = frame && trees.get(frame);
    const list = snapshot?.list;
    const top = layers.scrollTop;
    layers.replaceChildren();
    if (!frame || !list?.length || snapshot?.revision !== frame.dataset.rev) {
      layers.textContent = "Нет доступных слоёв";
      return;
    }
    const stack: HTMLElement[] = [layers];
    list.forEach((item, index) => {
      const depth = Math.min(stack.length - 1, item.depth);
      stack.length = depth + 1;
      const row = make("div"),
        btn = make("button");
      row.className = "layer";
      btn.dataset.tag = item.tag;
      btn.draggable = true;
      btn.ondragstart = (e) => {
        if (!frame.dataset.rev || snapshot?.revision !== frame.dataset.rev) {
          e.preventDefault();
          return message("Дерево обновляется. Повторите перенос");
        }
        dragging = { item, frame, revision: frame.dataset.rev };
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", item.tag);
        }
      };
      const resetDrop = () => {
        btn.removeAttribute("data-drop");
        btn.style.boxShadow = "";
      };
      btn.ondragend = () => {
        dragging = undefined;
        resetDrop();
      };
      const direction = (e: DragEvent) => {
        const rect = btn.getBoundingClientRect();
        const y = (e.clientY - rect.top) / rect.height;
        if (isContainer(item.tag) && y >= 0.25 && y <= 0.75) return "inside";
        return y < 0.5 ? "before" : "after";
      };
      btn.ondragover = (e) => {
        if (dragging?.frame !== frame || dragging.item.key === item.key) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        btn.dataset.drop = direction(e);
        btn.style.boxShadow =
          btn.dataset.drop === "inside" ? "inset 0 0 0 2px #a48aff" : "";
      };
      btn.ondragleave = (e) => {
        if (!btn.contains(e.relatedTarget as Node | null)) resetDrop();
      };
      btn.ondrop = (e) => {
        e.preventDefault();
        resetDrop();
        const from = dragging;
        dragging = undefined;
        if (!from || from.frame !== frame || from.item.key === item.key) return;
        if (
          !frame.isConnected ||
          frame.dataset.rev !== from.revision ||
          frame.parentElement?.dataset.id !== id
        )
          return message("Страница изменилась. Повторите перенос");
        if (
          list.some(
            (x) =>
              (x.key === from.item.key || x.key === item.key) && x.instance > 0,
          )
        ) {
          message("Нельзя менять порядок экземпляров шаблона");
          return;
        }
        const selection = {
          artboardId: id,
          key: from.item.key,
          instance: from.item.instance,
          visible: from.item.label,
          previewRevision: from.revision,
        };
        structuralEdit(selection, item.key, direction(e));
      };
      btn.title = [
        item.label,
        isContainer(item.tag)
          ? "Перенос: в центр — внутрь, к краю — до или после слоя"
          : "Перенос: к верхнему краю — до слоя, к нижнему — после",
      ].filter(Boolean).join("\n");
      const names: Record<string, string> = {
        section: "Section",
        div: "Group",
        header: "Header",
        main: "Main",
        footer: "Footer",
        p: "Text",
        img: "Image",
        a: "Link",
        button: "Button",
        svg: "Vector",
        nav: "Nav",
        article: "Article",
      };
      const icon = /^(h[1-6]|span|strong|em|small|p)$/.test(item.tag)
        ? "T"
        : item.tag === "img"
          ? "▧"
          : item.tag === "button"
            ? "▭"
            : item.tag === "a"
              ? "↗"
              : item.tag === "svg"
                ? "◇"
                : "#";
      btn.append(
        make("i", icon),
        make("span", names[item.tag] ?? item.tag),
        document.createTextNode(item.label),
      );
      btn.setAttribute(
        "aria-pressed",
        String(
          group.some((p) => p.key === item.key && p.instance === item.instance),
        ),
      );
      btn.onclick = (e) =>
        post(frame, {
          type: "layer-pick",
          key: item.key,
          instance: item.instance,
          additive: e.shiftKey,
        });
      stack[depth]!.append(row);
      if ((list[index + 1]?.depth ?? 0) > item.depth) {
        const branch = make("div"),
          toggle = button("⌄", () => {
            branch.hidden = !branch.hidden;
            toggle.textContent = branch.hidden ? "›" : "⌄";
          });
        toggle.setAttribute("aria-label", "Вложенные слои");
        row.append(toggle);
        branch.className = "branch";
        stack[depth]!.append(branch);
        stack.push(branch);
      } else btn.style.marginLeft = "17px";
      row.append(btn);
    });
    layers.scrollTop = top;
    layers
      .querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }
  async function variables() {
    const area = get("variables"),
      boardId = id,
      stamp = epoch,
      data = current();
    get<HTMLDetailsElement>("quick").open = group.length > 1;
    get("quick").hidden = !pick;
    area.textContent = "Загрузка…";
    if (!data) return;
    try {
      const info = await call("canvas_tokens", {
        artboardId: boardId,
        expectedRevision: data.revision,
      });
      if (stamp !== epoch || id !== boardId) return;
      area.replaceChildren();
      if (!info.items.length)
        area.textContent = "В :root нет доступных переменных";
      for (const { name, value } of info.items) {
        const line = make("div"),
          title = make("span", name.slice(2)),
          box = make("div"),
          text = make("input");
        line.className = "variable";
        box.className = "value-box";
        title.title = info.path + " · " + name;
        text.value = value.startsWith("#") ? value.toUpperCase() : value;
        text.setAttribute("aria-label", name);
        const confirm = button("✓", () =>
          guard(async () => {
            await transaction(async (p) => {
              const r = await call("canvas_tokens", {
                artboardId: boardId,
                expectedRevision: p.revision,
                patch: { name, value: text.value, checksum: info.checksum },
              });
              remember(r.undo);
            });
            board();
            await refreshFrames?.();
            tab("tweaks");
            message("Сохранено · " + name);
          }),
        );
        confirm.title = "Сохранить " + name;
        confirm.hidden = true;
        const swatch = make("input");
        if (value.startsWith("#")) {
          swatch.type = "color";
          swatch.value = value;
          swatch.setAttribute("aria-label", "Цвет " + name);
          swatch.oninput = () => {
            text.value = swatch.value.toUpperCase();
            confirm.hidden = false;
          };
          box.append(swatch);
        }
        text.oninput = () => {
          confirm.hidden = false;
          if (/^#[a-f0-9]{6}$/i.test(text.value)) swatch.value = text.value;
        };
        text.onkeydown = (e) => {
          if (e.key === "Enter" && !confirm.hidden) confirm.click();
        };
        box.append(text, confirm);
        line.append(title, box);
        area.append(line);
      }
    } catch (e) {
      if (stamp === epoch) area.textContent = String(e);
    }
  }
  function showCSS(styles: Record<string, string>) {
    const area = get("css-view");
    const title = make(
      "div",
      pickHint
        ? "<" + pickHint.tag + ">  " + (pick?.visible ?? "").slice(0, 55)
        : "CSS",
    );
    title.className = "code-title";
    const css = make("pre");
    for (const key of [
      "display",
      "position",
      "width",
      "height",
      "minHeight",
      "flexGrow",
      "padding",
      "margin",
      "gap",
      "overflow",
      "borderRadius",
      "backgroundColor",
      "opacity",
      "fontSize",
      "fontWeight",
      "lineHeight",
      "letterSpacing",
      "textAlign",
      "boxShadow",
      "translate",
    ]) {
      const v = styles[key];
      if (
        !v ||
        ["normal", "none", "static", "rgba(0, 0, 0, 0)", "visible"].includes(
          v,
        ) ||
        (v === "0px" && key !== "minHeight") ||
        (key === "opacity" && v === "1") ||
        (key === "flexGrow" && v === "0")
      )
        continue;
      css.textContent +=
        key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) + ": " + v + ";\n";
    }
    area.replaceChildren(title, css);
    if (styles.parentTag) {
      area.append(make("h4", "Родитель  <" + styles.parentTag + ">"));
      for (const [key, val] of [
        ["font-family", styles.parentFont],
        ["color", styles.parentColor],
      ]) {
        const row = make("div"),
          v = make("span", key === "color" ? color(val).toUpperCase() : val);
        row.className = "variable";
        v.title = val;
        if (key === "color") v.style.borderLeft = "14px solid " + color(val);
        row.append(make("span", key), v);
        area.append(row);
      }
    }
  }
  function quick() {
    presets.replaceChildren(
      make(
        "p",
        group.length > 1
          ? "Для всей группы · " + group.length
          : "Предпросмотр до применения",
      ),
    );
    for (const [key, title, values] of [
      [
        "color",
        "Текст",
        ["#ffffff", "#19191c", "#a48aff", "#50cda1", "#ff835f"],
      ],
      [
        "backgroundColor",
        "Заливка",
        ["#ffffff", "#19191c", "#a48aff", "#50cda1", "#ff835f"],
      ],
      ["fontSize", "Кегль", ["14", "16", "24", "36", "48"]],
      ["padding", "Отступ", ["0", "8", "16", "24", "32"]],
      ["borderRadius", "Скругление", ["0", "4", "8", "16", "32"]],
      ["opacity", "Непрозрачность", ["0.25", "0.5", "0.75", "1"]],
    ] as const) {
      const input = get<HTMLInputElement>("prop-" + key);
      if (!input) continue;
      const line = make("div");
      line.className = "pair";
      for (const value of values) {
        const b = button(value.startsWith("#") ? "" : value, () => {
          input.value = value;
          input.dispatchEvent(new Event("input"));
          for (const other of line.children)
            other.setAttribute("aria-pressed", String(other === b));
        });
        b.title = title + " " + value;
        if (value.startsWith("#")) b.style.background = value;
        line.append(b);
      }
      presets.append(make("h4", title), line);
    }
  }
  const popup = make("div");
  popup.id = "element-popup";
  popup.hidden = true;
  document.body.append(popup);
  function dismiss() {
    popup.hidden = true;
    popup.replaceChildren();
  }
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!popup.contains(e.target as Node)) dismiss();
    },
    true,
  );
  popup.onkeydown = (e) => {
    if (clipboardShortcut(e)) return;
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      dismiss();
    }
  };
  function contextual(frame: HTMLIFrameElement, data: any) {
    if (!["contextmenu", "dblclick", "comment"].includes(data.intent) || !data.rect)
      return;
    const rect = frame.getBoundingClientRect(),
      scale = rect.width / frame.offsetWidth;
    const inline = data.intent === "dblclick";
    const x = inline ? data.rect.left : data.x,
      y = inline ? data.rect.top : data.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (data.intent === "comment")
      return ask.annotate(rect.left + x * scale, rect.top + y * scale);
    if (inline) {
      const field = get<HTMLTextAreaElement>("prop-text");
      if (!field) {
        message("Двойной клик доступен для редактируемого текста");
        return;
      }
      const editor = make("textarea");
      editor.maxLength = 2000;
      editor.value = field.value;
      editor.setAttribute("aria-label", "Текст на холсте");
      editor.style.width =
        Math.min(
          innerWidth - 40,
          Math.max(200, Math.min(460, data.rect.width * scale)),
        ) + "px";
      const accept = () => {
        field.value = editor.value;
        field.dispatchEvent(new Event("input"));
        dismiss();
        apply.click();
      };
      editor.onkeydown = (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          accept();
        }
      };
      popup.append(
        editor,
        button("Сохранить ↵", accept),
        button("Отмена", dismiss),
      );
    } else {
      const action = (title: string, fn: () => void) =>
        button(title, () => {
          dismiss();
          fn();
        });
      const copy = action("Копировать", () => clipboardAction(true));
      const paste = action("Вставить", () => clipboardAction(false));
      copy.title = "Копировать со всеми вложенными слоями (Ctrl+C)";
      paste.disabled = !clipboard;
      paste.title = !clipboard
        ? "Сначала скопируйте слой"
        : pickHint && isContainer(pickHint.tag) && clipboard.key !== pick?.key
          ? "Вставить внутрь (Ctrl+V)"
          : "Вставить после слоя (Ctrl+V)";
      popup.append(
        action("Родитель", () => post(frame, { type: "up" })),
        action("Код слоя", () => tab("code")),
        copy,
        paste,
        action("Дублировать", () => get("duplicate").click()),
        action("Ask Codex", () => get("ask").click()),
        action("Удалить…", () => {
          const del = get("remove");
          del.click();
          del.scrollIntoView({ block: "nearest" });
          del.focus();
        }),
      );
    }
    popup.className = inline ? "inline-edit" : "context-actions";
    popup.hidden = false;
    popup.style.left =
      Math.max(
        6,
        Math.min(innerWidth - popup.offsetWidth - 6, rect.left + x * scale),
      ) + "px";
    popup.style.top =
      Math.max(
        6,
        Math.min(innerHeight - popup.offsetHeight - 6, rect.top + y * scale),
      ) + "px";
    popup.querySelector("textarea")?.select();
    if (!inline) popup.querySelector("button")?.focus({ preventScroll: true });
  }
  let localHistory: ((forward: boolean) => boolean) | undefined;
  let trackingGeometry = false;
  let sizeTimer: number | undefined;
  let queuedSize: (() => Promise<void>) | undefined;
  let savingSize: Promise<void> | undefined;
  function cancelSize() {
    window.clearTimeout(sizeTimer);
    queuedSize = undefined;
  }
  async function flushSize(): Promise<void> {
    while (savingSize) await savingSize;
    if (!queuedSize) return;
    const task = queuedSize;
    cancelSize();
    savingSize = task();
    try {
      await savingSize;
    } finally {
      savingSize = undefined;
    }
  }
  function clear() {
    localHistory = undefined;
    trackingGeometry = false;
    apply.hidden = false;
    if(queuedSize)guard(flushSize);
    dismiss();
    get("component-report").textContent = "";
    group = [];
    fields.className = "";
    get("css-view").replaceChildren();
    get<HTMLDetailsElement>("tsx").open = false;
    tree.hidden = get("tabs").hidden = history;
    source.textContent = presets.textContent =
      "Выберите слой на странице или в дереве.";
    tab("properties");
    epoch++;
    pick = undefined;
    pickHint = undefined;
    ask.changed();
    fields.replaceChildren();
    panel.querySelector(".scroll")!.scrollTop = 0;
    share.hidden = true;
    get("actions").hidden = select.hidden = history;
  }
  function mark() {
    for (const n of document.querySelectorAll<HTMLElement>(".board"))
      n.classList.toggle(
        "inspected",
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
    await refreshFrames?.();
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
    showTree();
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
    apply.hidden = true;
    get("prop-name").oninput = () => { apply.hidden = false; };
    for (const axis of ["w", "h", "x", "y"] as const) {
      const field = get<HTMLInputElement>("prop-" + axis);
      let validValue = field.value;
      const position = axis === "x" || axis === "y";
      field.min = position ? "-100000" : axis === "w" ? "300" : "240";
      field.max = position ? "100000" : axis === "w" ? "2560" : "2400";
      if (position) field.step = "any";
      field.title = "Сохраняется автоматически";
      field.oninput = () => {
        if (field.value && field.validity.valid) {
          validValue = field.value;
          canvasBridge?.resizeBoard(b.id, axis, field.valueAsNumber);
        }
      };
      field.onblur = () => {
        if (!field.value || !field.validity.valid) {
          field.value = validValue;
          message(
            "Допустимое значение от " + field.min + " до " + field.max + " px",
          );
        }
      };
    }
    row(
      ...[
        ["Desktop", 1440, 960],
        ["Tablet", 768, 1024],
        ["Mobile", 390, 844],
      ].map(([label, w, h]) =>
        button(String(label), () => {
          get<HTMLInputElement>("prop-w").value = String(w);
          get<HTMLInputElement>("prop-h").value = String(h);
          canvasBridge?.resizeBoard(b.id, "w", Number(w));
          canvasBridge?.resizeBoard(b.id, "h", Number(h));
        }),
      ),
    );
    let bg = b.background;
    row(
      input("bg", "Фон страницы", bg ?? "#ffffff", "color"),
      button("Из CSS", () => {
        apply.hidden = false;
        bg = undefined;
        message("Примените для сброса фона");
      }),
    );
    get<HTMLInputElement>("prop-bg").oninput = () => {
      apply.hidden = false;
      bg = val("bg");
    };
    note(b.entry ?? "Статическая рамка");
    row(button("Варианты · Токены · Экспорт", showStudio));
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
  function sync(data: Project,localLayout=false) {
    if (projectId !== data.id) {
      recentPhotos.length = 0;
      if (projectId) {
        ask.reset();
        studio.close();
        requestId++;
        layers.replaceChildren();
        get("variables").replaceChildren();
      }
      projectId = data.id;
      clipboard = undefined;
      dragging = undefined;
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
    if(localLayout&&!pick&&!panel.hidden&&!history&&get("prop-w")&&data.layout.boards.some(b=>b.id===id)){
      base=data.revision;
      const boardData=data.layout.boards.find(b=>b.id===id)!;
      for(const axis of ["x","y","w","h"] as const){
        const field=get<HTMLInputElement>("prop-"+axis);
        if(document.activeElement!==field)field.value=String(boardData[axis]);
      }
    }else if (!panel.hidden && !history && !pick) board();
    else if (pick && data.layout.boards.some((b) => b.id === id))
      base = data.revision;
    ask.sync(localLayout);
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
    shapeIcon = get("shape-icon");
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
  const studio = get<HTMLDialogElement>("studio"),
    target = get<HTMLSelectElement>("studio-target"),
    report = get("studio-report"),
    dir = get<HTMLInputElement>("import-dir"),
    importBtn = get<HTMLButtonElement>("import-set");
  let running = false,
    requestId = 0;
  async function runStudio(action: () => Promise<void>) {
    if (running) return;
    running = true;
    studio.setAttribute("aria-busy", "true");
    report.textContent = "Выполняется…";
    try {
      await action();
    } catch (e) {
      report.textContent = String(e);
    } finally {
      running = false;
      studio.removeAttribute("aria-busy");
    }
  }
  async function loadTokens() {
    const seq = ++requestId,
      artboardId = target.value,
      expectedRevision = current()!.revision;
    const list = get("token-list"),
      file = get("token-file");
    list.replaceChildren();
    file.textContent = "";
    for (const k of ["fork", "export-png", "export-pdf", "export-html"])
      get<HTMLButtonElement>(k).disabled = !artboardId;
    if (!artboardId) return;
    try {
      const data = await call("canvas_tokens", {
        artboardId,
        expectedRevision,
      });
      if (seq !== requestId) return;
      file.textContent = data.path;
      if (!data.items.length)
        list.textContent = "Нет простых переменных в :root";
      for (const { name, value } of data.items) {
        const line = make("div"),
          field = make("input"),
          label = make("label", name);
        line.className = "token";
        field.type = value.startsWith("#") ? "color" : "text";
        field.value = value;
        field.dataset.token = name;
        label.append(field);
        const update = button("Применить", () =>
          runStudio(async () => {
            await transaction(async (p) => {
              if (p.revision !== expectedRevision)
                throw Error("Страница обновилась. Откройте настройки заново");
              const r = await call("canvas_tokens", {
                artboardId,
                expectedRevision,
                patch: { name, value: field.value, checksum: data.checksum },
              });
              remember(r.undo);
            });
            report.textContent = "Сохранено · " + name + " " + field.value;
            await loadTokens();
          }),
        );
        update.disabled = true;
        field.oninput = () => (update.disabled = field.value === value);
        line.append(label, update);
        list.append(line);
      }
    } catch (e) {
      if (seq === requestId) file.textContent = String(e);
    }
  }
  function showStudio() {
    settings(false);
    const boards = current()?.layout.boards.filter((b) => b.entry) ?? [];
    target.replaceChildren(
      ...boards.map(
        (b) =>
          new Option(b.name ?? b.id[0].toUpperCase() + b.id.slice(1), b.id),
      ),
    );
    if (boards.some((b) => b.id === id)) target.value = id;
    dir.value = "";
    importBtn.disabled = true;
    report.textContent = "";
    studio.showModal();
    void loadTokens();
  }
  get("studio-open").onclick = showStudio;
  get("studio-close").onclick = () => studio.close();
  studio.onkeydown = (e) => e.stopPropagation();
  target.onchange = () => {
    report.textContent = "";
    void loadTokens();
  };
  const componentButton = get<HTMLButtonElement>("export-component");
  componentButton.onclick = async () => {
    if (!pick || group.length > 1) return;
    const selection = pick, output = get("component-report");
    componentButton.disabled = true;
    output.textContent = "Сохраняем компонент…";
    try {
      await flushLayout();
      if (pick !== selection) return;
      const result = await call("canvas_export_component", { selection, expectedRevision: current()!.revision });
      if (pick === selection) output.textContent = result.path;
    } catch (error) {
      if (pick === selection) {
        const text = String(error);
        output.textContent = text.includes("UNSUPPORTED_COMPONENT")
          ? "Выберите целый компонент или слой вне цикла и условия. " + text.split("UNSUPPORTED_COMPONENT:").pop()
          : text.includes("STALE_SELECTION") ? "Макет изменился. Выберите слой заново." : text;
      }
    } finally {
      componentButton.disabled = !pick || group.length > 1;
    }
  };
  for (const format of ["png", "pdf", "html"])
    get("export-" + format).onclick = () =>
      runStudio(async () => {
        await flushLayout();
        const result = await call(format === "html" ? "canvas_export_html" : "canvas_export_frame", {
          artboardId: target.value,
          expectedRevision: current()!.revision,
          ...(format === "html" ? {} : { format }),
        });
        report.textContent = result.path;
      });
  async function addSet(args: Record<string, unknown>) {
    let added: Board[] = [];
    await transaction(async (p) => {
      const result = await call("canvas_add_set", {
        ...args,
        expectedRevision: p.revision,
      });
      added = result.boards;
      remember(p.layout);
    });
    studio.close();
    id = added[0].id;
    open(false);
    focus(id);
    message("Добавлено рамок · " + added.length);
  }
  get("fork").onclick = () =>
    runStudio(() => addSet({ artboardId: target.value }));
  function candidates() {
    return Array.from(dir.files ?? [])
      .map((file) => ({
        file,
        path: file.webkitRelativePath.split("/").slice(1).join("/"),
      }))
      .filter(
        ({ path }) =>
          /\.(tsx?|css)$/.test(path) &&
          !/(^|\/)(node_modules|dist|build|\.[^/]+)\//.test(path) &&
          !path.endsWith(".d.ts"),
      );
  }
  dir.onchange = () => {
    const files = candidates();
    importBtn.disabled =
      !files.length ||
      files.length > 48 ||
      files.some((f) => f.file.size > 440000) ||
      files.reduce((n, f) => n + f.file.size, 0) > 3000000 ||
      !files.some(
        (f) => f.path === "App.tsx" || /^pages\/[\w-]+\.tsx$/.test(f.path),
      );
    report.textContent = importBtn.disabled
      ? "Проверьте объём и структуру папки src"
      : "Будет скопировано файлов · " + files.length;
  };
  importBtn.onclick = () =>
    runStudio(async () => {
      const files = await Promise.all(
        candidates().map(async ({ path, file }) => ({
          path,
          text: await file.text(),
        })),
      );
      await addSet({ files });
    });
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
  const ask = installAsk({
    app: appClient, current, message, call, transaction, flushLayout,
    capture() {
      if (pick) return {
        selection: group.length > 1 ? { elements: group } : pick,
        hint: pickHint,
      };
      const canvas = canvasBridge?.getSelectedSummary();
      return {
        selection: {
          boardIds: canvas?.boards.map((b) => b.id) ?? [],
          annotationIds: canvas?.annotations.map((a) => a.id) ?? [],
        },
        canvas,
      };
    },
  });
  function shortcut(code: string) {
    if (code === "Undo" || code === "Redo") return restore(code === "Redo");
    if (code === "KeyM") {
      get("map-toggle").click();
      return;
    }
    if (code === "Escape") {
      settings(false);
      setShapesOpen(false);
      ask.close();
      canvasBridge?.clearSelection();
      choose("arrow");
      return;
    }
    if (code === "Delete" || code === "Backspace") {
      if (!pick && !history) {
        canvasBridge?.deleteSelected();
        ask.changed();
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
  function focusCanvas() {
    get("stage").focus({ preventScroll: true });
  }
  function clipboardShortcut(e: KeyboardEvent) {
    if (
      !pick || history || !selecting() || e.defaultPrevented || e.isComposing ||
      e.repeat || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) ||
      (e.code !== "KeyC" && e.code !== "KeyV") ||
      (e.target as Element)?.closest?.("input,textarea,select,[contenteditable]") ||
      (e.code === "KeyC" && window.getSelection()?.toString())
    ) return false;
    e.preventDefault();
    e.stopPropagation();
    dismiss();
    clipboardAction(e.code === "KeyC");
    return true;
  }
  window.addEventListener("keydown", (e) => {
    if (clipboardShortcut(e)) return;
    if (
      !e.repeat &&
      !e.altKey &&
      (e.ctrlKey || e.metaKey) &&
      ["KeyZ", "KeyY"].includes(e.code) &&
      ((e.target as Element).matches(dimensionFields) ||
        !(e.target as Element).closest("input,textarea,select,[contenteditable]"))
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
        "nav, #comment-inbox, #shapes-menu, #ask-composer, .co-inline-editor, .handle",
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
  for (const action of ["quick-undo", "quick-redo"]) {
    get(action).onmousedown = e => e.preventDefault();
    get(action).onclick = () => restore(action === "quick-redo");
  }
  // A second shortcut can arrive before canvas_restore and the preview complete.
  let restoring: Promise<void> | undefined;
  function restore(forward: boolean, explicit?: string) {
    const owner = projectId;
    const run = async () => {
      if (owner === projectId) await restoreStep(forward, explicit);
    };
    const job = (restoring ? restoring.then(run) : run()).catch(e => message(String(e)));
    restoring = job;
    void job.then(() => { if (restoring === job) restoring = undefined; });
  }
  async function restoreStep(forward: boolean, explicit?: string) {
    if (!explicit && !history && localHistory?.(forward)) {
      message(forward ? "Правка повторена" : "Правка отменена");
      return;
    }
    const active = document.activeElement;
    const pendingPick = resume?.epoch === epoch ? resume : undefined;
    const field = active?.matches(dimensionFields) ? active.id : pendingPick?.field ?? "";
    const scroll = pendingPick?.scroll ?? panel.querySelector(".scroll")!.scrollTop;
    let layer: Picked | undefined;
    await flushSize();
    const selected = pick ?? pendingPick?.layer;
    const start = epoch;
    resume = undefined;
    await transaction(async (p) => {
      const from = forward ? redo : undo,
        to = forward ? undo : redo;
      const key = explicit ?? from.at(-1);
      if (!key)
        throw Error(
          forward ? "Нет действий для повтора" : "Нет действий для отмены",
        );
      let back: Step;
      if (typeof key === "string" || "snapshot" in key) {
        const snapshot = (
          await call("canvas_restore", {
            snapshotId: typeof key === "string" ? key : key.snapshot,
            expectedRevision: p.revision,
          })
        ).undo;
        if (typeof key === "string") back = snapshot;
        else {
          back = { snapshot, before:key.after, after:key.before };
          if (selected?.key === key.after.key && selected.artboardId === key.after.artboardId &&
              selected.previewRevision === key.after.previewRevision) layer = key.before;
        }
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
    else if ((start === epoch || (pendingPick && !pick && !panel.hidden)) && layer) {
      clear();
      resume = { layer, field, scroll, epoch };
    } else if (["prop-w","prop-h","prop-x","prop-y"].includes(field)) {
      get(field)?.focus({preventScroll:true});
      panel.querySelector(".scroll")!.scrollTop = scroll;
    } else open(false);
    await refreshFrames?.();
    message("Версия восстановлена");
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
        undo.flatMap(v => typeof v === "string" ? [v] : "snapshot" in v ? [v.snapshot] : []).at(-1) ?? "",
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
    if (e.data?.kind === "computed" && pick && pick.key === e.data.key) {
      for (const [f, nonce] of frames)
        if (
          f.contentWindow === e.source &&
          nonce === e.data.nonce &&
          f.parentElement?.dataset.id === id &&
          e.data.styles &&
          Object.values(e.data.styles).every(
            (v) => typeof v === "string" && v.length <= 512,
          )
        )
          showCSS(e.data.styles);
      return;
    }
    if (e.data?.kind === "navigate" && tool === "play") {
      for (const [frame, nonce] of frames)
        if (
          frame.contentWindow === e.source &&
          nonce === e.data.nonce &&
          frame.isConnected
        ) {
          const dest = current()!.layout.boards.find((b) => b.id === e.data.to);
          if (dest) {
            id = dest.id;
            focus(id);
            message(
              "Переход · " +
                (dest.name ?? dest.id[0].toUpperCase() + dest.id.slice(1)),
            );
          } else message("Связанная рамка отсутствует");
        }
      return;
    }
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
          /^(Escape|Undo|Redo|Key[VHTFPROLAGSM])$/.test(e.data.code)
        )
          shortcut(e.data.code);
      return;
    }
    if (!selecting() || history) return;
    if (e.data?.kind === "geometry-end" && trackingGeometry && pick) {
      for (const [frame, nonce] of frames)
        if (frame.contentWindow === e.source && nonce === e.data.nonce &&
            frame.parentElement?.dataset.id === pick.artboardId && pick.key === e.data.key) {
          trackingGeometry = false;
          guard(flushSize);
        }
      return;
    }
    if (
      e.data?.kind === "size" &&
      pick &&
      pick.key === e.data.key &&
      group.length === 1
    ) {
      for (const [f, nonce] of frames)
        if (
          f.contentWindow === e.source &&
          nonce === e.data.nonce &&
          f.dataset.rev === pick.previewRevision &&
          f.parentElement?.dataset.id === id
        ) {
          if (!trackingGeometry) focusCanvas();
          trackingGeometry = true;
          for (const key of ["width", "height"]) {
            const value = e.data[key],
              field = get<HTMLInputElement>("prop-" + key);
            if (
              field &&
              Number.isInteger(value) &&
              value >= 1 &&
              value <= 5000
            ) {
              field.value = String(value);
              field.dispatchEvent(new Event("input"));
            }
          }
        }
      return;
    }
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
            if (!trackingGeometry && e.data.dragging) focusCanvas();
            trackingGeometry = e.data.dragging === true;
            a.value = String(x);
            b.value = String(y);
            a.dispatchEvent(new Event("input"));
          }
        }
      return;
    }
    if (e.data?.kind === "layers") {
      const list = e.data.list;
      if (
        !Array.isArray(list) ||
        list.length > 300 ||
        !list.every(
          (i) =>
            i &&
            typeof i.key === "string" &&
            /^[a-f0-9]{20}$/.test(i.key) &&
            Number.isInteger(i.instance) &&
            i.instance >= 0 &&
            i.instance <= 999 &&
            Number.isInteger(i.depth) &&
            i.depth >= 0 &&
            typeof i.tag === "string" &&
            i.tag.length <= 64 &&
            typeof i.label === "string" &&
            i.label.length <= 60,
        )
      )
        return;
      for (const [f, nonce] of frames)
        if (f.contentWindow === e.source && nonce === e.data.nonce) {
          if (!f.dataset.rev) return;
          trees.set(f, { list, revision: f.dataset.rev });
          if (f.parentElement?.dataset.id === id && !panel.hidden) showTree();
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
      const { key, visible, styles, repeat, instance } = e.data;
      if (!Number.isInteger(instance) || instance < 0 || instance > 999) return;
      const prior = e.data.reselect
        ? group.slice(0, -1)
        : e.data.additive &&
            pick?.artboardId === frame.parentElement?.dataset.id &&
            pick?.previewRevision === frame.dataset.rev
          ? group
          : [];
      const remaining = prior.filter((p) => p.key !== key);
      if (remaining.length !== prior.length || remaining.length >= 12) {
        if (!remaining.length) {
          board();
          return;
        }
        if (remaining.length >= 12) message("До 12 слоёв в группе");
        group = remaining;
        pick = remaining.at(-1)!;
        post(frame, {
          type: "layer-pick",
          key: pick.key,
          instance: pick.instance,
          additive: false,
          reselect: true,
        });
        return;
      }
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
      if (e.data.intent === "restore" && (resume?.epoch !== epoch ||
          resume.layer.key !== key || resume.layer.previewRevision !== frame.dataset.rev)) return;
      for (const other of frames.keys()) if (frame !== other) ready(other);
      canvasBridge?.clearSelection();
      panel.hidden = false;
      settings(false);
      inspect.setAttribute("aria-pressed", "true");
      const restoreFocus = e.data.intent === "restore" && resume?.epoch === epoch &&
        resume.layer.key === key && resume.layer.previewRevision === frame.dataset.rev ? resume : undefined;
      resume = undefined;
      const keepCode =
        panel.dataset.tab === "code" && !e.data.additive && !e.data.intent;
      clear();
      id = frame.parentElement!.dataset.id!;
      select.value = id;
      mark();
      const selection = {
        artboardId: id,
        instance,
        key,
        previewRevision: frame.dataset.rev,
        visible,
      };
      pick = selection;
      repeated = !!repeat;
      group = [...prior, selection];
      ask.changed();
      showTree();
      // A prevented pointerdown in the sandbox can leave focus in the outer host.
      if (!restoreFocus) focusCanvas();
      if (group.length > 1) post(frame, { type: "group", items: prior });
      const token = epoch;
      apply.disabled = true;
      guard(async () => {
        const info = await call("canvas_inspect", {
          selection: group.length > 1 ? { elements: group } : selection,
        });
        if (token !== epoch) return;
        const hints = info.hints ?? [info.hint],
          snippets = info.snippets ?? [info.snippet],
          hint = hints.at(-1);
        source.textContent = hints
          .map(
            (h: typeof hint, i: number) =>
              h.path + ":" + h.line + "\n" + snippets[i],
          )
          .join("\n\n");
        base = current()!.revision;
        element(frame, selection, hint, styles, repeat);
        quick();
        pickHint = hint;
        showCSS(styles);
        if (keepCode) tab("code");
        if (restoreFocus) {
          if (restoreFocus.field) get(restoreFocus.field)?.focus({preventScroll:true});
          panel.querySelector(".scroll")!.scrollTop = restoreFocus.scroll;
        }
        contextual(frame, e.data);
        ask.changed();
      });
    }
  });
  const recentPhotos: Photo[] = [];
  function element(
    frame: HTMLIFrameElement,
    selection: Picked,
    hint: {
      tag: string;
      path: string;
      line: number;
      text?: string;
      alt?: string;
      link?: string;
      href?: string;
    },
    styles: Record<string, string>,
    repeat: boolean,
  ) {
    const tag = hint.tag;
    // Only non-geometric edits need the manual Apply action.
    apply.hidden = group.length === 1;
    const patch: Record<string, any> = {}, style: Record<string, any> = {};
    function manualEdit() {
      if (pick === selection) apply.hidden = false;
    }
    apply.disabled = false;
    share.hidden = false;
    if (group.length > 1) {
      heading("Общие стили · " + group.length + " слоя");
      note(
        "Показаны значения последнего слоя. Меняются только заданные свойства во всех экземплярах.",
      );
      row(
        field("color", "Текст", undefined, "color"),
        field("backgroundColor", "Фон", undefined, "color"),
      );
      row(field("fontSize", "Кегль"), field("padding", "Отступ"));
      row(
        field("opacity", "Непрозрачность"),
        field("borderRadius", "Скругление"),
      );
      const elements = group;
      share.onclick = () =>
        guard(async () => {
          await ask.share();
          message(`Группа сохранена для Codex · проект ${current()!.id}`);
        });
      apply.onclick = () =>
        guard(() =>
          commit(async (p) => {
            if (!Object.keys(style).length) throw Error("Задайте общий стиль");
            const r = await call("canvas_edit_elements", {
              expectedRevision: p.revision,
              elements,
              style,
            });
            remember(r.undo);
          }),
        );
      return;
    }
    fields.className = "inspector";
    const align = make("div");
    align.className = "align-bar";
    [
      "Слева",
      "По центру горизонтали",
      "Справа",
      "Сверху",
      "По центру вертикали",
      "Снизу",
    ].forEach((title, index) => {
      const b = button("", () =>
        post(frame, { type: "align", index, key: selection.key }),
      );
      b.title = title;
      b.setAttribute("aria-label", title);
      const x = [4, 12, 20][index % 3];
      b.innerHTML =
        '<svg viewBox="0 0 24 24"><g transform="rotate(' +
        (index > 2 ? 90 : 0) +
        ' 12 12)"><path d="M' +
        x +
        ' 3v18"/><rect x="' +
        (index % 3 === 0 ? 6 : index % 3 === 1 ? 5 : 4) +
        '" y="6" width="14" height="4"/><rect x="' +
        (index % 3 === 0 ? 6 : index % 3 === 1 ? 8 : 10) +
        '" y="14" width="8" height="4"/></g></svg>';
      align.append(b);
    });
    fields.append(align);
    const link = make("select"),
      linkLabel = make("label", "Переход в режиме ▶");
    link.id = "screen-link";
    link.append(new Option("Без перехода", ""));
    for (const b of current()!.layout.boards)
      link.append(
        new Option(b.name ?? b.id[0].toUpperCase() + b.id.slice(1), b.id),
      );
    link.value = hint.link ?? "";
    link.onchange = () => {
      manualEdit();
      patch.link = link.value;
    };
    linkLabel.append(link);
    const warnings = make("div");
    if (!hint.path.includes("/pages/"))
      warnings.append(
        make("p", "Общий компонент. Изменения затронут все экземпляры."),
      );
    if (repeat)
      warnings.append(
        make("p", "Повторяющийся шаблон. Изменения затронут все экземпляры."),
      );
    if (
      current()!.layout.boards.filter(
        (b) =>
          b.entry === current()!.layout.boards.find((x) => x.id === id)?.entry,
      ).length > 1
    )
      warnings.append(make("p", "Общий исходник для нескольких рамок."));
    share.onclick = () =>
      guard(async () => {
        await ask.share({ selection });
        message(`Выбор сохранён · укажите проект ${current()!.id} в чате Codex`);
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
    apply.onclick = () => {
      const invalid = fields.querySelector<HTMLInputElement>(
        ":is(.layout-fields, #image-fields) input:invalid, #prop-flexGrow:invalid",
      );
      if (invalid) {
        invalid.reportValidity();
        return;
      }
      const insert = fields.querySelector<HTMLButtonElement>("#insert-photo:enabled");
      if (insert && !Object.keys(patch).length && !Object.keys(style).length) {
        insert.click();
        return;
      }
      cancelSize();
      if(savingSize){guard(async()=>{await savingSize;if(pick===selection)apply.click()});return}
      if(!Object.keys(patch).length&&!Object.keys(style).length){board();return}
      send("edit", { ...patch, style });
    };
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
      if (["gap", "rowGap", "columnGap", "flexGrow", "flexShrink"].includes(name)) {
        e.min = "0";
        e.max = name.startsWith("flex") ? "100" : "5000";
      }
      if (name === "order") {
        e.min = "-999";
        e.max = "999";
        e.step = "1";
      }
      if (
        [
          "width",
          "height",
          "minHeight",
          "minWidth",
          "padding",
          "borderRadius",
          "gap",
          "rowGap",
          "columnGap",
          "margin",
          "borderWidth",
          "fontSize",
          "lineHeight",
          "letterSpacing",
        ].includes(name)
      )
        label.classList.add("px-field");
      if (name === "opacity") e.step = ".05";
      e.oninput = () => {
        if (!e.value || !e.validity.valid) return;
        const v = options || type === "color" ? e.value : Number(e.value);
        if (name !== "width" && name !== "height") manualEdit();
        style[name] = v;
        post(frame, {
          type: "preview",
          style: {
            [name]:
              typeof v === "number" &&
              !["opacity", "fontWeight", "flexGrow", "flexShrink", "order"].includes(name)
                ? v + "px"
                : v,
          },
        });
      };
      return label;
    }
    if (hint.text === undefined && !["img", "svg"].includes(tag))
      heading("Типографика");
    if (hint.text !== undefined) {
      heading("Текст");
      row(input("text", "Содержание", hint.text, "textarea"));
      get("prop-text").oninput = (e) => {
        manualEdit();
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
    const rest = Array.from(fields.children).slice(1);
    for (const el of rest) el.remove();
    const container = isContainer(tag) && !["ul", "ol", "menu"].includes(tag);
    if (tag === "img" || container) {
      const photoFields = imageFields({
        insert: container, styles, alt: styles.imageAlt ?? hint.alt ?? "",
        recent: recentPhotos, apply, input, button, message, send,
        active: () => pick === selection && frame.dataset.rev === selection.previewRevision,
        preview: (data) => post(frame, { ...data, key: selection.key }),
        edit: (attributes, values) => {
          manualEdit();
          Object.assign(patch, attributes);
          Object.assign(style, values);
        },
      });
      if (container) rest.unshift(photoFields);
      else fields.append(photoFields);
    }
    const owner = projectId;
    type Geometry = "width" | "height" | "translate";
    const pendingAxes = new Set<Geometry>();
    let cancelled: { axis:Geometry; value:string; mode:string }[] = [];
    const dx = () => get<HTMLInputElement>("prop-dx");
    const dy = () => get<HTMLInputElement>("prop-dy");
    localHistory = forward => {
      if (savingSize || pick !== selection || trackingGeometry) return false;
      if (!forward && queuedSize && pendingAxes.size) {
        cancelSize();
        cancelled = [...pendingAxes].map(axis => {
          delete style[axis];
          if (axis === "translate") {
            const prev = {axis, value:dx().value, mode:dy().value};
            const [x,y] = styles.translate.split(" ");
            dx().value = String(parseInt(x) || 0);
            dy().value = String(parseInt(y) || 0);
            return prev;
          }
          const num = get<HTMLInputElement>("prop-" + axis);
          const mode = get<HTMLSelectElement>("mode-" + axis);
          const prev = {axis, value:num.value, mode:mode.value};
          num.value = styles[axis].endsWith("px") ? String(Math.round(parseFloat(styles[axis]) * 100) / 100) : "";
          mode.value = styles[axis + "Mode"] || "px";
          return prev;
        });
        post(frame, { type:"reset-size", key:selection.key, axes:[...pendingAxes] });
        pendingAxes.clear();
        return true;
      }
      if (!forward || !cancelled.length) return false;
      for (const {axis, value, mode} of cancelled) {
        if (axis === "translate") {
          dx().value = value;
          dy().value = mode;
          dx().dispatchEvent(new Event("input"));
          continue;
        }
        const num = get<HTMLInputElement>("prop-" + axis);
        const select = get<HTMLSelectElement>("mode-" + axis);
        num.value = value;
        select.value = mode;
        if (mode === "px") num.dispatchEvent(new Event("input"));
        else select.dispatchEvent(new Event("change"));
      }
      return true;
    };
    function scheduleSize(axis: Geometry) {
      cancelled = [];
      pendingAxes.add(axis);
      window.clearTimeout(sizeTimer);
      queuedSize = async () => {
        if (current()?.id !== owner) return;
        const axes = [...pendingAxes];
        pendingAxes.clear();
        const dimensions = Object.fromEntries(axes.map((k) => [k, style[k]]));
        if (!axes.length) return;
        await transaction(async (p) => {
          if (p.id !== owner) throw Error("Проект изменился");
          const previous = selection.key;
          const result = await call("canvas_edit_element", {
            selection,
            expectedRevision: p.revision,
            change: { action: "edit", style: dimensions },
          });
          remember(result.edited ? {
            snapshot:result.undo, before:{...selection}, after:{...selection, ...result.edited}
          } : result.undo);
          if (!result.edited) return;
          for (const k of axes) {
            styles[k] =
              typeof dimensions[k] === "number"
                ? dimensions[k] + "px"
                : String(dimensions[k]);
            styles[k + "Mode"] =
              typeof dimensions[k] === "number" ? "px" : String(dimensions[k]);
          }
          if (
            frame.isConnected &&
            frame.dataset.rev === selection.previewRevision &&
            frame.parentElement?.dataset.id === selection.artboardId
          ) {
            Object.assign(selection, result.edited);
            frame.dataset.rev = selection.previewRevision;
            post(frame, {
              type: "saved-size",
              previous,
              key: selection.key,
              style: Object.fromEntries(
                axes.map((k) => [
                  k,
                  typeof dimensions[k] === "number"
                    ? dimensions[k] + "px"
                    : dimensions[k],
                ]),
              ),
            });
            if (pick === selection) {
              for (const k of axes) if (!pendingAxes.has(k)) delete style[k];
              ask.changed();
              const info = await call("canvas_inspect", { selection });
              if (pick === selection)
                source.textContent =
                  info.hint.path + ":" + info.hint.line + "\n" + info.snippet;
            }
          }
        });
        if (pick === selection) message(axes.includes("translate") ? "Положение сохранено" : "Размер сохранён");
      };
      if (!trackingGeometry) sizeTimer = window.setTimeout(() => guard(flushSize), 450);
    }
    function size(axis: "width" | "height", title: string) {
      const label = field(axis, title),
        num = label.lastElementChild as HTMLInputElement,
        mode = make("select");
      mode.id = "mode-" + axis;
      mode.setAttribute("aria-label", title + " · режим");
      for (const [text, value] of [
        ["Fixed", "px"],
        ["Hug", "fit-content"],
        ["Fill", "100%"],
        ["Auto", "auto"],
      ])
        mode.append(new Option(text, value));
      mode.value = styles[axis + "Mode"] || "px";
      mode.onchange = () => {
        if (mode.value === "px") num.dispatchEvent(new Event("input"));
        else {
          style[axis] = mode.value;
          post(frame, { type: "preview", style: { [axis]: mode.value } });
        }
      };
      num.min = "0";
      num.max = "5000";
      num.title = "Размер сохраняется автоматически";
      num.addEventListener("input", () => {
        if (!num.value || !num.validity.valid) {
          pendingAxes.delete(axis);
          delete style[axis];
          if (!pendingAxes.size) cancelSize();
          return;
        }
        mode.value = "px";
        scheduleSize(axis);
      });
      mode.addEventListener("change", () => {
        if (mode.value !== "px") scheduleSize(axis);
      });
      num.onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          guard(flushSize);
        }
      };
      num.onblur = () => {
        if (!num.value || !num.validity.valid) {
          num.value = styles[axis].endsWith("px")
            ? String(Math.round(parseFloat(styles[axis]) * 100) / 100)
            : "";
          mode.value = styles[axis + "Mode"] || "px";
          post(frame, { type: "preview", style: { [axis]: styles[axis] } });
        }
      };
      row(label, mode);
    }
    function expandable(title: string) {
      const h = make("h4", title),
        more = make("div");
      more.hidden = true;
      more.className = "more-fields";
      const plus = button("+", () => {
        more.hidden = !more.hidden;
        plus.textContent = more.hidden ? "+" : "−";
        plus.setAttribute("aria-expanded", String(!more.hidden));
      });
      plus.title = "Дополнительные поля · " + title;
      plus.setAttribute("aria-expanded", "false");
      h.append(plus);
      fields.append(h);
      return more;
    }
    const sizeMore = expandable("Размер");
    size("width", "Ширина");
    size("height", "Высота");
    row(field("minHeight", "Мин. высота"));
    row(
      field("position", "Позиция", [
        "static",
        "relative",
        "absolute",
        "fixed",
        "sticky",
      ]),
    );
    if (!["flex", "inline-flex", "grid", "inline-grid"].includes(styles.parentDisplay))
      row(field("flexGrow", "Рост"));
    sizeMore.append(field("minWidth", "Мин. ширина"));
    fields.append(sizeMore);
    heading("Компоновка");
    row(
      field("display", "Режим", [
        "block",
        "flex",
        "grid",
        "inline-block",
        "inline-flex",
        "inline-grid",
        "inline",
      ]),
    );
    function individual(
      key: string,
      title: string,
      keys: string[],
      labels: string[],
      expanded = false,
    ) {
      const label = field(key, title),
        num = label.lastElementChild as HTMLInputElement;
      const grid = make("div");
      grid.className = "individual";
      grid.hidden = !expanded;
      const toggle = button("⛶", () => {
        grid.hidden = !grid.hidden;
        toggle.setAttribute("aria-pressed", String(!grid.hidden));
      });
      toggle.title = "По отдельности";
      toggle.setAttribute("aria-pressed", String(expanded));
      const inputs = keys.map((k, i) => {
        const part = field(k, labels[i]),
          input = part.lastElementChild as HTMLInputElement;
        part.title = labels[i];
        grid.append(part);
        input.addEventListener("input", () => {
          num.value = "";
          num.placeholder = "Раздельно";
          for (const [j, key] of keys.entries())
            if (inputs[j].value !== "") style[key] = Number(inputs[j].value);
          delete style[key];
        });
        return input;
      });
      if (new Set(inputs.map((n) => n.value)).size > 1) {
        num.value = "";
        num.placeholder = "Раздельно";
      }
      num.addEventListener("input", () => {
        for (const [i, k] of keys.entries()) {
          delete style[k];
          inputs[i].value = num.value;
        }
      });
      row(label, toggle);
      fields.append(grid);
    }
    individual(
      "padding",
      "Отступы",
      ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"],
      ["Верх", "Справа", "Низ", "Слева"],
      true,
    );
    layoutFields(fields, styles, style, field, input, (values) => {
      manualEdit();
      post(frame, { type: "preview", style: values });
    });
    const appearanceMore = expandable("Оформление");
    function swatch(key: string, title: string) {
      const label = field(key, title, undefined, "color"),
        picker = label.lastElementChild as HTMLInputElement;
      const box = make("div"),
        hex = make("input");
      box.className = "value-box";
      hex.value =
        styles[key] === "rgba(0, 0, 0, 0)"
          ? "None"
          : picker.value.toUpperCase();
      hex.setAttribute("aria-label", title + " HEX");
      hex.maxLength = 7;
      box.classList.toggle("no-fill", hex.value === "None");
      picker.addEventListener("input", () => box.classList.remove("no-fill"));
      picker.addEventListener(
        "input",
        () => (hex.value = picker.value.toUpperCase()),
      );
      hex.onchange = () => {
        if (/^#?[0-9a-f]{6}$/i.test(hex.value)) {
          picker.value = "#" + hex.value.replace("#", "");
          picker.dispatchEvent(new Event("input"));
        } else hex.value = picker.value.toUpperCase();
      };
      box.append(picker, hex);
      label.append(box);
      if (key === "backgroundColor") {
        const reset = button("×", () => {
          manualEdit();
          style.backgroundColor = "transparent";
          hex.value = "None";
          box.classList.add("no-fill");
          post(frame, {
            type: "preview",
            style: { backgroundColor: "transparent" },
          });
        });
        reset.title = "Без заливки";
        box.append(reset);
      }
      row(label);
    }
    swatch("backgroundColor", "Заливка");
    const opacity = field("opacity", "Непрозр."),
      alpha = opacity.lastElementChild as HTMLInputElement,
      range = make("input"),
      percent = make("input");
    alpha.hidden = true;
    percent.type = "number";
    range.type = "range";
    for (const el of [range, percent]) {
      el.min = "0";
      el.max = "100";
      el.value = String(Math.round(Number(alpha.value) * 100));
      el.setAttribute("aria-label", "Непрозрачность %");
      el.oninput = () => {
        alpha.value = String(Math.min(100, Math.max(0, +el.value)) / 100);
        alpha.dispatchEvent(new Event("input"));
      };
    }
    alpha.addEventListener(
      "input",
      () =>
        (range.value = percent.value = String(Math.round(+alpha.value * 100))),
    );
    const opacityBox = make("div");
    opacityBox.className = "opacity-box";
    opacityBox.append(percent, make("span", "%"), range);
    opacity.append(opacityBox);
    row(opacity);
    individual(
      "borderRadius",
      "Радиус",
      [
        "borderTopLeftRadius",
        "borderTopRightRadius",
        "borderBottomLeftRadius",
        "borderBottomRightRadius",
      ],
      ["↖", "↗", "↙", "↘"],
    );
    const border = field("borderStyle", "Обводка", [
        "none",
        "solid",
        "dashed",
        "dotted",
      ]),
      kind = border.lastElementChild as HTMLSelectElement,
      segments = make("div");
    kind.hidden = true;
    segments.className = "segments";
    for (const option of kind.options) {
      const btn = button(option.value === "none" ? "⊘" : "", () => {
        kind.value = option.value;
        kind.dispatchEvent(new Event("input"));
        for (const el of segments.children)
          el.setAttribute("aria-pressed", String(el === btn));
        const width = get<HTMLInputElement>("prop-borderWidth");
        if (option.value !== "none" && !Number(width.value)) {
          width.value = "1";
          width.dispatchEvent(new Event("input"));
        }
        borderExtra.hidden = option.value === "none";
      });
      btn.setAttribute("aria-pressed", String(option.selected));
      btn.title = option.value;
      if (option.value !== "none") {
        const line = make("i");
        line.style.borderTop = "2px " + option.value + " currentColor";
        btn.append(line);
      }
      segments.append(btn);
    }
    border.append(segments);
    row(border);
    const borderExtra = make("div");
    borderExtra.hidden = kind.value === "none";
    borderExtra.className = "border-extra";
    borderExtra.append(
      field("borderWidth", "Толщина"),
      field("borderColor", "Цвет", undefined, "color"),
    );
    fields.append(borderExtra);
    function fold(title: string, children: Element[]) {
      const details = make("details");
      details.append(make("summary", title), ...children);
      fields.append(details);
    }
    appearanceMore.append(field("color", "Цвет текста", undefined, "color"));
    fields.append(appearanceMore);
    fold("Эффекты", [
      field("boxShadow", "Тень", [
        "none",
        "0 4px 16px #00000026",
        "0 12px 40px #00000040",
      ]),
    ]);
    heading("Ссылка");
    row(linkLabel);
    if (tag === "a") {
      row(input("href", "Адрес", hint.href ?? "", "url"));
      const address = get<HTMLInputElement>("prop-href");
      address.placeholder = "https://…";
      address.oninput = () => { manualEdit(); patch.href = address.value; };
    }
    fold("Экспорт", [button("PNG / PDF страницы", showStudio)]);
    const extra = make("div");
    extra.append(
      field("overflow", "Переполнение", [
        "visible",
        "hidden",
        "auto",
        "scroll",
        "clip",
      ]),
      field("margin", "Внешний отступ"),
    );
    fold("Дополнительно", [extra]);
    if (rest.length) {
      fields.append(...rest);
    }
    if (hint.text !== undefined) {
      fields.insertBefore(
        get("prop-text").closest(".pair")!,
        align.nextSibling,
      );
      const colorField = get("prop-color").closest("label")!;
      get("prop-text").closest(".pair")!.after(colorField);
      appearanceMore.append(
        field("visibility", "Видимость", ["visible", "hidden"]),
      );
    }
    heading("Смещение");
    const [x, y] = styles.translate.split(" ");
    row(
      input("dx", "Сдвиг X", parseInt(x) || 0),
      input("dy", "Сдвиг Y", parseInt(y) || 0),
    );
    for (const k of ["dx", "dy"])
      get("prop-" + k).oninput = () => {
        if (![dx(),dy()].every(n => n.value && Number.isInteger(n.valueAsNumber) && Math.abs(n.valueAsNumber) <= 9999)) return;
        style.translate =
          get<HTMLInputElement>("prop-dx").value +
          "px " +
          get<HTMLInputElement>("prop-dy").value +
          "px";
        post(frame, { type: "preview", style: { translate: style.translate } });
        scheduleSize("translate");
      };
    row(
      button("↑ Родитель", () => post(frame, { type: "up" })),
      button("К рамке", board),
    );
    fields.append(warnings);
    const del = button("Удалить", () => {
      if (del.textContent === "Удалить") {
        del.textContent = "Подтвердить";
        return;
      }
      send("delete");
    });
    del.id = "remove";
    const duplicate = button("Дублировать", () => send("duplicate"));
    duplicate.id = "duplicate";
    row(duplicate, del);
  }
  function externalChange() {
    undo = [];
    redo = [];
    if (history) showHistory();
  }
  return { ready, sync, choose, remember, externalChange,flushSize };
}
