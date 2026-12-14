import type { App } from "@modelcontextprotocol/ext-apps";
import type { Project } from "../contracts";
import type { CanvasComment } from "../mcp-server/comments";
import { askPrompt, hasTarget, relevant, summary, type Target } from "./ask-context";
import { sendToChat, updateContext } from "./chat";

type Options = {
  app?: App;
  current: () => Project | undefined;
  capture: () => Target;
  message: (text: string) => void;
  call: (name: string, args: Record<string, unknown>) => Promise<any>;
  transaction: (fn: (data: Project) => Promise<void>) => Promise<void>;
  flushLayout: () => Promise<void>;
};
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => get<HTMLButtonElement>(id);

export function installAsk({ app, current, capture, message, call, transaction, flushLayout }: Options) {
  const composer = get("ask-composer"), note = get<HTMLTextAreaElement>("ask-note"),
    fallback = get<HTMLTextAreaElement>("ask-fallback"), save = button("comment-save"),
    open = button("comment-open"), resolved = button("comment-resolved"),
    list = get("comment-list"), status = get("comment-status"), back = button("comment-return"),
    submit = button("ask-submit"), copy = button("ask-copy");
  let comments: CanvasComment[] = [], recalled: CanvasComment | undefined;
  let showResolved = false, busy = false, session = 0, request = 0;
  let target: Target;
  const active = (ticket: number) => ticket === session && !composer.hidden;
  function invalidateCopy() {
    fallback.hidden = true;
    fallback.value = "";
  }
  function controls() {
    const size = note.value.trim().length;
    save.disabled = busy || !hasTarget(target.selection) || !size || size > 2000;
    save.title = !hasTarget(target.selection) ? "Сначала выберите объект" : "Сохранить в проекте без отправки в чат";
    submit.disabled = copy.disabled = back.disabled = busy;
    const count = relevant(target.selection, comments).length;
    get("comment-count").textContent = size > 2000 ? "Лимит комментария — 2000 знаков" : count ? `В запросе: ${count}` : "";
  }
  function render() {
    const project = current();
    if (!project || composer.hidden) return;
    if (recalled && !relevant(recalled.selection, comments).some((c) => c.id === recalled?.id)) {
      recalled = undefined;
      target = capture();
      invalidateCopy();
    }
    back.hidden = !recalled;
    get("ask-summary").textContent = summary(target, project.layout) + (recalled ? `\nКомментарий: ${recalled.text}` : "");
    controls();
    const done = comments.filter((c) => c.resolved).length;
    open.textContent = `Открытые (${comments.length - done})`;
    resolved.textContent = `Решённые (${done})`;
    open.setAttribute("aria-pressed", String(!showResolved));
    resolved.setAttribute("aria-pressed", String(showResolved));
    list.replaceChildren();
    const matches = relevant(target.selection, comments);
    for (const c of comments.filter((c) => c.resolved === showResolved)) {
      const item = document.createElement("article"), label = document.createElement("small"),
        body = document.createElement("div"), actions = document.createElement("div");
      item.dataset.commentId = c.id;
      item.dataset.stale = String(c.stale);
      label.textContent = (c.stale ? "Привязка устарела · " : matches.includes(c) ? "В запросе · " : "") +
        summary(c, project.layout).slice(0, 120);
      body.className = "comment-text";
      body.textContent = c.text;
      actions.className = "comment-actions";
      function action(name: string, text: string, onClick: () => void) {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.action = name;
        b.textContent = text;
        b.onclick = onClick;
        actions.append(b);
      }
      if (!c.stale && !c.resolved)
        action("recall", "Выбрать для Codex", () => recall(c));
      action(c.resolved ? "reopen" : "resolve", c.resolved ? "Открыть снова" : "Решить", () => change(c));
      item.append(label, body, actions);
      list.append(item);
    }
    if (!list.childElementCount) {
      const empty = document.createElement("small");
      empty.textContent = showResolved ? "Нет решённых комментариев" : "Нет открытых комментариев";
      list.append(empty);
    }
  }
  function changed() {
    if (composer.hidden || recalled) return;
    const next = capture();
    if (JSON.stringify(target.selection) !== JSON.stringify(next.selection)) invalidateCopy();
    target = next;
    render();
  }
  function sync() {
    if (composer.hidden) return;
    changed();
    invalidateCopy();
    if (!busy) void refresh();
  }
  async function readComments(project: Project): Promise<CanvasComment[]> {
    const data = await call("canvas_get_comments", { projectId: project.id });
    if (data.projectId !== project.id || data.revision !== project.revision)
      throw Error("Проект изменился. Обновите холст и повторите действие.");
    return data.comments;
  }
  async function refresh() {
    const project = current(), ticket = session, seq = ++request;
    if (!project || composer.hidden) return;
    status.textContent = "Загрузка комментариев…";
    try {
      const data = await readComments(project);
      if (!active(ticket) || seq !== request) return;
      comments = data;
      status.textContent = "";
      render();
    } catch (e) {
      if (active(ticket) && request === seq) status.textContent = "Не удалось загрузить комментарии. " + String(e);
    }
  }
  function close() {
    ++session;
    composer.hidden = true;
    busy = false;
    recalled = undefined;
    status.textContent = "";
    invalidateCopy();
  }
  function reset() {
    close();
    comments = [];
    showResolved = false;
    note.value = "";
    list.replaceChildren();
    get("ask-summary").replaceChildren();
  }
  // Serialize the inspector, composer and recall writes. Capture the target at
  // the click, before waiting for pending layout or selection writes.
  let sharing: Promise<void> | undefined;
  function share(t = capture(), check?: () => void, attach = false) {
    const projectId = current()!.id;
    sharing = (sharing ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (current()?.id !== projectId) throw Error("Проект изменился");
      // Handoff and recall flush before fetching the comments for this revision.
      if (check) check();
      else await flushLayout();
      if (current()?.id !== projectId) throw Error("Проект изменился");
      await call("canvas_set_selection", { projectId, selection: t.selection });
      if (attach && current()?.id === projectId) {
        await updateContext(app, { projectId, selection: t.selection });
      }
    });
    return sharing;
  }
  async function run(job: (check: () => void) => Promise<void>) {
    if (busy || composer.hidden || !current()) return;
    const ticket = session, projectId = current()!.id, selection = JSON.stringify(target.selection);
    const check = () => {
      if (!active(ticket) || current()?.id !== projectId || JSON.stringify(target.selection) !== selection)
        throw Error("Выделение изменилось. Повторите действие.");
    };
    busy = true;
    list.inert = true;
    status.textContent = "";
    controls();
    try {
      await sharing?.catch(() => {});
      check();
      await job(check);
    } catch (error) {
      if (active(ticket)) {
        const errorText = String(error);
        status.textContent = /STALE_SELECTION|CONFLICT/.test(errorText)
          ? "Объект изменился. Выберите его заново."
          : /COMMENT_LIMIT|COMMENTS_TOO_LARGE/.test(errorText)
            ? "Достигнут лимит комментариев проекта."
            : errorText;
      }
    } finally {
      if (active(ticket)) {
        busy = false;
        list.inert = false;
        controls();
      }
    }
  }
  function change(comment?: CanvasComment) {
    const draft = note.value, { selection } = target;
    void run(async (check) => {
      await transaction(async (project) => {
        check();
        const args = { projectId: project.id, expectedRevision: project.revision };
        if (comment) {
          await call("canvas_resolve_comment", { ...args, commentId: comment.id, resolved: !comment.resolved });
        } else {
          if (recalled) await validateRecall(recalled, project);
          check();
          await call("canvas_add_comment", { ...args, selection, text: draft.trim() });
        }
      });
      check();
      if (!comment) {
        if (note.value === draft) note.value = "";
        showResolved = false;
        list.scrollTop = 0;
      }
      invalidateCopy();
      await refresh();
    });
  }
  async function validateRecall(comment: CanvasComment, project: Project) {
    const latest = await readComments(project);
    if (!relevant(comment.selection, latest).some((c) => c.id === comment.id)) {
      if (project.id === current()?.id) {
        comments = latest;
        render();
      }
      throw Error("STALE_SELECTION");
    }
  }
  function recall(c: CanvasComment) {
    void run(async (check) => {
      await flushLayout();
      check();
      await validateRecall(c, current()!);
      check();
      const next = { selection: c.selection };
      await share(next, check);
      check();
      recalled = c;
      target = next;
      invalidateCopy();
      render();
      composer.scrollTop = 0;
      note.focus({ preventScroll: true });
    });
  }
  async function handoff(send: boolean, draft: string, check: () => void) {
    const selected = target, fromComment = recalled;
    await flushLayout();
    check();
    const project = current()!;
    const latest = await readComments(project);
    check();
    comments = latest;
    render();
    const confirm = () => {
      check();
      if (current()?.revision !== project.revision || draft !== note.value ||
          (fromComment && !relevant(selected.selection, latest).some((c) => c.id === fromComment.id)))
        throw Error("Данные изменились. Проверьте запрос и повторите отправку.");
    };
    confirm();
    await share(selected, confirm);
    confirm();
    const text = askPrompt(project, selected, draft, latest, fromComment?.id);
    if (send && app?.getHostCapabilities()?.message?.text) {
      await updateContext(app, { projectId: project.id, selection: selected.selection });
      confirm();
      const ticket = session;
      if (await sendToChat(app, text)) {
        if (!active(ticket)) return;
        if (note.value === draft) {
          note.value = "";
          close();
        }
        message("Запрос передан в Codex");
        return;
      }
      confirm();
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      confirm();
      fallback.value = text;
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
      message("Нажмите Ctrl+C и вставьте текст в чат Codex");
      return;
    }
    confirm();
    if (send) {
      fallback.value = text;
      fallback.hidden = false;
    }
    message("Промпт скопирован в буфер обмена");
  }
  button("ask").onclick = () => {
    if (!composer.hidden) return close();
    if (!current()) return;
    const ticket = ++session;
    composer.hidden = false;
    list.inert = false;
    target = capture();
    submit.textContent = app?.getHostCapabilities()?.message?.text ? "Передать в Codex" : "Подготовить для чата";
    render();
    void refresh();
    if ("boardIds" in target.selection || !get("share").hidden)
      void share(target).then(() => {
        if (active(ticket)) message("Выбор сохранён · опишите правку или продолжайте в чате Codex");
      }).catch((e) => { if (active(ticket)) message(String(e)); });
    requestAnimationFrame(() => { if (active(ticket)) note.focus(); });
  };
  open.onclick = resolved.onclick = (event) => {
    showResolved = event.currentTarget === resolved;
    render();
    list.scrollTop = 0;
  };
  back.onclick = () => {
    recalled = undefined;
    changed();
  };
  note.oninput = () => { invalidateCopy(); controls(); };
  save.onclick = () => change();
  button("ask-close").onclick = close;
  copy.onclick = submit.onclick = (event) => {
    const draft = note.value, send = event.currentTarget === submit;
    void run((check) => handoff(send, draft, check));
  };
  get("stage").addEventListener("lostpointercapture", (e) => {
    if (!composer.contains(e.target as Node)) changed();
  });
  return { changed, close, reset, share: (t?: Target) => share(t, undefined, true), refresh, sync };
}
