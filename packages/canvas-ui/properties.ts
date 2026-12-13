import type { App } from "@modelcontextprotocol/ext-apps";
import { isSegmentObject, type IframeProbe } from "../canvas-core";
import type { CanvasObject, Layout, Project } from "../contracts";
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
  type Layer = {
    key: string;
    instance: number;
    depth: number;
    tag: string;
    label: string;
  };
  const trees = new WeakMap<HTMLIFrameElement, Layer[]>();
  let group: Picked[] = [];
  const tree = get("tree"),
    layers = get("layers"),
    source = get("source"),
    presets = get("presets");
  function tab(name: string) {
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
  function showTree() {
    const frame = [...frames.keys()].find(
      (f) => f.parentElement?.dataset.id === id,
    );
    const list = frame && trees.get(frame);
    const top = layers.scrollTop;
    layers.replaceChildren();
    if (!frame || !list?.length) {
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
        if (!frame.dataset.rev) return;
        dragging = { item, frame, revision: frame.dataset.rev };
        e.dataTransfer?.setData("text/plain", item.tag);
      };
      btn.ondragend = () => {
        dragging = undefined;
        btn.removeAttribute("data-drop");
      };
      const direction = (e: DragEvent) =>
        e.clientY < btn.getBoundingClientRect().top + btn.offsetHeight / 2
          ? "before"
          : "after";
      btn.ondragover = (e) => {
        if (dragging?.frame !== frame || dragging.item.key === item.key) return;
        e.preventDefault();
        btn.dataset.drop = direction(e);
      };
      btn.ondragleave = () => btn.removeAttribute("data-drop");
      btn.ondrop = (e) => {
        e.preventDefault();
        btn.removeAttribute("data-drop");
        const from = dragging;
        dragging = undefined;
        if (
          !from ||
          from.frame !== frame ||
          frame.dataset.rev !== from.revision ||
          frame.parentElement?.dataset.id !== id ||
          from.item.key === item.key
        )
          return;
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
        const change = { action: direction(e), targetKey: item.key };
        guard(() =>
          commit(async (p) => {
            const r = await call("canvas_edit_element", {
              selection,
              expectedRevision: p.revision,
              change,
            });
            remember(r.undo);
          }, "Порядок слоёв сохранён"),
        );
      };
      btn.title = item.label;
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
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      dismiss();
    }
  };
  function contextual(frame: HTMLIFrameElement, data: any) {
    if (!["contextmenu", "dblclick"].includes(data.intent) || !data.rect)
      return;
    const rect = frame.getBoundingClientRect(),
      scale = rect.width / frame.offsetWidth;
    const inline = data.intent === "dblclick";
    const x = inline ? data.rect.left : data.x,
      y = inline ? data.rect.top : data.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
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
      popup.append(
        action("Родитель", () => post(frame, { type: "up" })),
        action("Код слоя", () => tab("code")),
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
  function clear() {
    dismiss();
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
    for (const k of ["fork", "export-png", "export-pdf"])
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
  for (const format of ["png", "pdf"])
    get("export-" + format).onclick = () =>
      runStudio(async () => {
        await flushLayout();
        const result = await call("canvas_export_frame", {
          artboardId: target.value,
          expectedRevision: current()!.revision,
          format,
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
  function renderAskSummary() {
    const parts: string[] = [];
    if (pick) {
      const loc = pickHint
        ? `<${pickHint.tag}> · ${pickHint.path.split("/").pop()}:${pickHint.line}`
        : `элемент (${pick.artboardId})`;
      const txt = pick.visible ? ` «${pick.visible.slice(0, 60)}»` : "";
      if (group.length > 1) parts.push("Группа из " + group.length + " слоёв");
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
        "Прочитай canvas_get_selection и проверь сохранённый вид через canvas_get_screenshot для " +
          pick.artboardId +
          ".",
      );
      if (group.length > 1)
        lines.push(
          "Общая правка через canvas_edit_elements для " +
            group.map((p) => p.key).join(", "),
        );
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
    const selection =
      group.length > 1
        ? { elements: group }
        : (selected ?? {
            boardIds: summary?.boards.map((b) => b.id) ?? [],
            annotationIds: summary?.annotations.map((a) => a.id) ?? [],
          });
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
          /^(Escape|Key[VHTFPROLAGS])$/.test(e.data.code)
        )
          shortcut(e.data.code);
      return;
    }
    if (!selecting() || history) return;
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
          trees.set(f, list);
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
      for (const other of frames.keys()) if (frame !== other) ready(other);
      canvasBridge?.clearSelection();
      panel.hidden = false;
      settings(false);
      inspect.setAttribute("aria-pressed", "true");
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
      group = [...prior, selection];
      showTree();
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
        contextual(frame, e.data);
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
      link?: string;
      href?: string;
    },
    styles: Record<string, string>,
    repeat: boolean,
  ) {
    const tag = hint.tag;
    const patch: Record<string, any> = {},
      style: Record<string, any> = {};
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
          await saveSelection();
          message("Группа сохранена для Codex");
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
      if (
        [
          "width",
          "height",
          "minHeight",
          "minWidth",
          "padding",
          "borderRadius",
          "gap",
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
        if (!e.value) return;
        const v = options || type === "color" ? e.value : Number(e.value);
        style[name] = v;
        post(frame, {
          type: "preview",
          style: {
            [name]:
              typeof v === "number" &&
              !["opacity", "fontWeight", "flexGrow"].includes(name)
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
    const rest = Array.from(fields.children).slice(1);
    for (const el of rest) el.remove();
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
      num.addEventListener("input", () => (mode.value = "px"));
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
    row(field("flexGrow", "Рост"));
    sizeMore.append(field("minWidth", "Мин. ширина"));
    fields.append(sizeMore);
    const layoutMore = expandable("Компоновка");
    row(
      field("display", "Режим", [
        "block",
        "flex",
        "grid",
        "inline-block",
        "inline-flex",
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
    if (container) {
      if (["grid", "inline-flex", "flex"].includes(styles.display))
        row(field("gap", "Интервал"));
      if (["flex", "inline-flex", "grid"].includes(styles.display))
        row(
          field("alignItems", "Поперёк", [
            "stretch",
            "center",
            "flex-start",
            "flex-end",
          ]),
        );
    }
    if (!get("prop-gap")) layoutMore.append(field("gap", "Интервал"));
    layoutMore.append(
      field("flexDirection", "Направление", ["row", "column"]),
      field("justifyContent", "По оси", [
        "flex-start",
        "center",
        "flex-end",
        "space-between",
      ]),
    );
    if (!get("prop-alignItems"))
      layoutMore.append(
        field("alignItems", "Поперёк", [
          "stretch",
          "center",
          "flex-start",
          "flex-end",
        ]),
      );
    fields.append(layoutMore);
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
      address.oninput = () => (patch.href = address.value);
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
    if (container) {
      const columns = input("columns", "Столбцы Grid", 2),
        count = columns.lastElementChild as HTMLInputElement;
      count.oninput = () => {
        style.gridTemplateColumns = "repeat(" + count.value + ", 1fr)";
        post(frame, {
          type: "preview",
          style: { gridTemplateColumns: style.gridTemplateColumns },
        });
      };
      extra.append(columns);
    }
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
        style.translate =
          get<HTMLInputElement>("prop-dx").value +
          "px " +
          get<HTMLInputElement>("prop-dy").value +
          "px";
        post(frame, { type: "preview", style: { translate: style.translate } });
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
  return { ready, sync, choose, remember, externalChange };
}
