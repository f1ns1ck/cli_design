import type { Project, Layout, ProjectSummary as Summary } from "../contracts";
import { overviewTransform } from "../canvas-core";

const plurals = new Intl.PluralRules("ru");
type Action = "create" | "duplicate" | "rename";
const titles = {
  create: "Новый проект",
  duplicate: "Копия проекта",
  rename: "Переименовать проект",
};
const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

function thumbnail(boards: Summary["boards"]) {
  const preview = document.createElement("span");
  preview.className = "project-preview";
  preview.setAttribute("aria-hidden", "true");
  if (!boards.length) {
    preview.textContent = "Пустой холст";
    return preview;
  }
  const { x, y, zoom } = overviewTransform(boards, boards[0], 230, 110);
  for (const b of boards) {
    const shape = document.createElement("i");
    Object.assign(shape.style, {
      left: (x + b.x * zoom) / 2.3 + "%",
      top: (y + b.y * zoom) / 1.1 + "%",
      width: (b.w * zoom) / 2.3 + "%",
      height: (b.h * zoom) / 1.1 + "%",
      background: b.background ?? "",
    });
    preview.append(shape);
  }
  return preview;
}

export function installGallery(
  current: () => Project | undefined,
  call: (name: string, args?: Record<string, unknown>) => Promise<unknown>,
  prepare: () => Promise<void>,
  activate: (project: Project) => void,
) {
  const dialog = get<HTMLDialogElement>("gallery"),
    list = get("project-list"),
    browse = get("gallery-browse"),
    form = get<HTMLFormElement>("project-form"),
    title = get("gallery-title"),
    status = get("gallery-status"),
    search = get<HTMLInputElement>("gallery-search"),
    name = get<HTMLInputElement>("project-name"),
    slug = get<HTMLInputElement>("project-id"),
    task = get<HTMLTextAreaElement>("project-brief"),
    confirm = get<HTMLButtonElement>("project-confirm");
  let items: Summary[] = [],
    action: Action = "create",
    source: Summary | undefined;

  async function run(fn: () => Promise<void>) {
    if (dialog.hasAttribute("aria-busy")) return;
    dialog.setAttribute("aria-busy", "true");
    status.textContent = "";
    try {
      await fn();
    } catch (error) {
      const text = String(error).replace(/^Error: /, "");
      status.textContent = text.includes("CONFLICT")
        ? "Папка уже занята или проект изменился. Проверьте идентификатор и откройте список заново."
        : text;
    } finally {
      dialog.removeAttribute("aria-busy");
    }
  }
  function showList() {
    form.hidden = true;
    browse.hidden = false;
    title.textContent = "Мои проекты";
    list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    const filtered = items.filter((p) =>
      `${p.name ?? ""} ${p.id} ${p.brief.prompt}`.toLowerCase().includes(query),
    );
    status.textContent = filtered.length
      ? ""
      : query
        ? "Ничего не найдено"
        : "Здесь появятся сохранённые проекты";
    for (const p of filtered) {
      const tile = document.createElement("article");
      tile.dataset.project = p.id;
      const open = document.createElement("button"),
        label = document.createElement("b"),
        brief = document.createElement("span"),
        meta = document.createElement("small");
      label.textContent = p.name ?? p.id;
      brief.className = "project-task";
      brief.textContent = p.brief.prompt;
      const plural = plurals.select(p.boardCount);
      meta.textContent = `${p.id} · ${p.boardCount} ${plural === "one" ? "экран" : plural === "few" ? "экрана" : "экранов"}`;
      open.title = p.brief.prompt;
      open.className = "project-open";
      if (current()?.id === p.id) open.setAttribute("aria-current", "true");
      open.append(thumbnail(p.boards), label, brief, meta);
      open.onclick = () => run(() => openProject(p.id));
      tile.append(open);
      for (const mode of ["rename", "duplicate"] as const) {
        const button = document.createElement("button");
        button.dataset.action = mode;
        button.textContent =
          mode === "rename" ? "Переименовать" : "Дублировать";
        button.onclick = () => edit(mode, p);
        tile.append(button);
      }
      list.append(tile);
    }
  }
  async function refresh() {
    const data = (await call("canvas_list_projects")) as {
      projects: Summary[];
    };
    items = data.projects;
    const active = current();
    if (active && !items.some((p) => p.id === active.id))
      items.unshift({
        ...active,
        name: active.name ?? active.id,
        boards: active.layout.boards,
        boardCount: active.layout.boards.length,
      });
    showList();
  }
  async function openProject(projectId: string) {
    await prepare();
    const data = (await call("canvas_open", { projectId })) as Project;
    activate(data);
    dialog.close();
  }
  function edit(mode: Action, p?: Summary) {
    action = mode;
    source = p;
    status.textContent = "";
    browse.hidden = true;
    form.hidden = false;
    title.textContent = titles[mode];
    confirm.textContent =
      mode === "rename"
        ? "Сохранить"
        : mode === "duplicate"
          ? "Создать копию"
          : "Создать";
    const base = p?.name ?? p?.id ?? "";
    name.value = mode === "duplicate" ? base.slice(0, 56) + " · копия" : base;
    const prefix = p ? p.id.slice(0, 29) + "-copy" : "project";
    let id = prefix,
      i = 1;
    while (items.some((item) => item.id === id)) id = `${prefix}-${++i}`;
    slug.value = mode === "rename" ? p!.id : id;
    slug.parentElement!.hidden = slug.disabled = mode === "rename";
    task.value = "";
    task.parentElement!.hidden = task.disabled = mode !== "create";
    get("project-location").textContent =
      mode === "rename"
        ? `Папка ${p!.id} сохранит своё имя.`
        : "Латинские строчные буквы, цифры и дефисы. Начните с буквы.";
    name.select();
  }
  // Native form submission is disabled inside the MCP Apps sandbox.
  confirm.onclick = (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    void run(async () => {
      const display = name.value.trim();
      if (!display) throw Error("Заполните название проекта");
      if (action === "create" && !task.value.trim())
        throw Error("Опишите задачу");
      await prepare();
      if (action === "create") {
        const result = (await call("canvas_create_project", {
          projectId: slug.value,
          name: display,
          brief: {
            prompt: task.value.trim(),
            style: "tech",
            theme: "dark",
            variants: 1,
          },
        })) as Project;
        await openProject(result.id);
      } else if (source) {
        const args = {
          projectId: source.id,
          expectedRevision: source.revision,
          name: display,
        };
        if (action === "duplicate") {
          const result = (await call("canvas_duplicate_project", {
            ...args,
            newProjectId: slug.value,
          })) as Project;
          await openProject(result.id);
        } else {
          const result = (await call("canvas_rename_project", args)) as Project;
          if (current()?.id === result.id) activate(result);
          search.value = "";
          await refresh();
        }
      }
    });
  };
  function show() {
    void run(async () => {
      await prepare();
      dialog.showModal();
      search.value = "";
      form.hidden = true;
      browse.hidden = false;
      title.textContent = "Мои проекты";
      list.replaceChildren();
      status.textContent = "Загружаем проекты…";
      await refresh();
      search.focus();
    }).then(() => {
      if (!dialog.open && status.textContent)
        get("status").textContent = status.textContent;
    });
  }
  search.oninput = showList;
  get("gallery-open").onclick = get("gallery-menu").onclick = show;
  get("project-new").onclick = () => edit("create");
  get("project-back").onclick = showList;
  get("gallery-close").onclick = () => {
    if (!dialog.hasAttribute("aria-busy")) dialog.close();
  };
  dialog.onkeydown = (event) => event.stopPropagation();
  dialog.oncancel = (event) => {
    if (dialog.hasAttribute("aria-busy")) event.preventDefault();
    else if (!form.hidden) {
      event.preventDefault();
      showList();
    }
  };
}
