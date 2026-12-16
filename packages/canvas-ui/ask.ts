import type { App } from "@modelcontextprotocol/ext-apps";
import type { Project } from "../contracts";
import type { CanvasComment } from "../mcp-server/comments";
import { commentGroup, commentPrompt, askPrompt, hasTarget, relevant, summary, type Target } from "./ask-context";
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
  const direct = get<HTMLInputElement>("comment-chat"), all = button("comment-all");
  const checked = new Set<string>();
  const inboxButton = button("comment-inbox"), badge = get("comment-badge");
  let inbox = false;
  function updateCount() {
    const count = comments.filter(c => !c.resolved).length;
    badge.textContent = String(count);
    inboxButton.classList.toggle("has-open", count > 0);
    inboxButton.setAttribute("aria-label", "Открытые комментарии · " + count);
  }
  let quick = false, previousDraft = "";
  let target: Target;
  function chooseQuick(value: boolean) {
    quick = value;
    composer.classList.toggle("quick", value);
    get("ask-title").textContent = value ? "Комментарий" : "Ask Codex";
    direct.checked = false;
  }
  const active = (ticket: number) => ticket === session && !composer.hidden;
  function invalidateCopy() {
    fallback.hidden = true;
    fallback.value = "";
  }
  function controls() {
    const size = note.value.trim().length;
    direct.disabled = note.readOnly = busy;
    all.disabled = open.disabled = resolved.disabled = busy;
    const native = app?.getHostCapabilities()?.message?.text;
    submit.textContent = checked.size || inbox
      ? (native ? "Отправить в чат" : "Подготовить для чата") + (checked.size ? " (" + checked.size + ")" : "")
      : native ? "Передать в Codex" : "Подготовить для чата";
    save.textContent = quick ? direct.checked ? native ? "Отправить" : "Подготовить" : "Сохранить" : "Сохранить комментарий";
    const stale = comments.some(c => c.stale && checked.has(c.id));
    get("comment-info").textContent = [
      quick && size > 2000 ? "До 2000 знаков" : "",
      inbox && !checked.size ? "Отметьте комментарии для отправки." : "",
      checked.size > 1 ? "Выбрано " + checked.size + " · одно сообщение" : "",
      stale ? "Устаревшие привязки передаются только как текст. Уточните объект в чате." : "",
      !native && (direct.checked || checked.size) ? "В браузере вставьте подготовленное сообщение в чат Codex через Ctrl+V." : "",
    ].filter(Boolean).join(" ");
    save.disabled = busy || !hasTarget(target.selection) || !size || size > 2000;
    save.title = direct.checked ? "Сохранить и передать в чат" : !hasTarget(target.selection) ? "Сначала выберите объект" : "Сохранить в проекте без отправки в чат";
    back.disabled = busy;
    submit.disabled = copy.disabled = busy || (inbox && !checked.size);
    const count = checked.size || (recalled ? 1 : 0);
    get("comment-count").textContent = size > 2000 ? "Лимит комментария — 2000 знаков" : count ? `В запросе: ${count}` : "";
  }
  function render() {
    const project = current();
    updateCount();
    if (!project || composer.hidden) return;
    if (recalled && !relevant(recalled.selection, comments).some((c) => c.id === recalled?.id)) {
      recalled = undefined;
      target = capture();
      invalidateCopy();
    }
    for (const id of checked)
      if (!comments.some(c => c.id === id && !c.resolved)) checked.delete(id);
    back.hidden = !recalled;
    get("ask-summary").textContent = summary(target, project.layout) + (recalled ? `\nКомментарий: ${recalled.text}` : "");
    controls();
    const done = comments.filter((c) => c.resolved).length;
    open.textContent = `Открытые (${comments.length - done})`;
    resolved.textContent = `Решённые (${done})`;
    open.setAttribute("aria-pressed", String(!showResolved));
    resolved.setAttribute("aria-pressed", String(showResolved));
    list.replaceChildren();
    const eligible = comments.filter(c => !c.resolved);
    all.hidden = showResolved || !eligible.length;
    all.textContent = checked.size ? "Снять выбор (" + checked.size + ")" : "Выбрать все";
    all.onclick = () => {
      if (checked.size) checked.clear();
      else for (const c of eligible) checked.add(c.id);
      invalidateCopy();
      render();
    };
    const group = (c: CanvasComment) => commentGroup(c, project.layout);
    let lastGroup = "";
    for (const c of comments.filter(c => c.resolved === showResolved)
      .sort((a,b) => group(a).localeCompare(group(b)))) {
      if (lastGroup !== group(c)) {
        const heading = document.createElement("h4");
        heading.textContent = lastGroup = group(c);
        list.append(heading);
      }
      const item = document.createElement("article"), label = document.createElement("small"),
        body = document.createElement("div"), actions = document.createElement("div");
      item.dataset.commentId = c.id;
      item.dataset.stale = String(c.stale);
      label.textContent = (c.stale ? "Уточнить объект · " : (checked.size ? checked.has(c.id) : recalled?.id === c.id) ? "В запросе · " : "") +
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
      if (!c.resolved) {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = checked.has(c.id);
        box.setAttribute("aria-label", "Включить в сообщение: " + c.text.slice(0, 60));
        box.onchange = () => {
          if (box.checked) checked.add(c.id);
          else checked.delete(c.id);
          invalidateCopy();
          render();
        };
        item.append(box);
        item.onclick = event => {
          if (!(event.target as Element).closest("button,input") && !window.getSelection()?.toString()) box.click();
        };
        if (!c.stale) action("recall", "Выбрать для Codex", () => recall(c));
      }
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
    if (composer.hidden || recalled || quick || inbox) return;
    const next = capture();
    if (JSON.stringify(target.selection) !== JSON.stringify(next.selection)) invalidateCopy();
    target = next;
    render();
  }
  function sync(localLayout = false) {
    if (composer.hidden && localLayout && /^\d+$/.test(badge.textContent ?? "")) return;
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
    if (!project) return;
    if (!composer.hidden) status.textContent = "Загрузка комментариев…";
    try {
      const data = await readComments(project);
      if (current()?.id !== project.id || seq !== request) return;
      if (current()?.revision !== project.revision) return void refresh();
      comments = data;
      status.textContent = "";
      render();
    } catch (e) {
      if (request === seq && current()?.id === project.id && current()?.revision !== project.revision) return void refresh();
      if (request === seq) badge.textContent = "!";
      if (active(ticket) && request === seq) status.textContent = "Не удалось загрузить комментарии. " + String(e);
    }
  }
  function close() {
    ++session;
    composer.hidden = true;
    if (quick || inbox) note.value = previousDraft;
    inbox = false;
    composer.classList.remove("inbox");
    inboxButton.setAttribute("aria-expanded", "false");
    chooseQuick(false);
    checked.clear();
    busy = false;
    recalled = undefined;
    status.textContent = "";
    invalidateCopy();
  }
  function reset() {
    close();
    ++request;
    comments = [];
    badge.textContent = "…";
    inboxButton.classList.remove("has-open");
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
    ++request;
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
    const sendNow = quick && direct.checked;
    let added: string | undefined;
    void run(async (check) => {
      await transaction(async (project) => {
        check();
        const args = { projectId: project.id, expectedRevision: project.revision };
        if (comment) {
          await call("canvas_resolve_comment", { ...args, commentId: comment.id, resolved: !comment.resolved });
        } else {
          if (recalled) await validateRecall(recalled, project);
          check();
          const result = await call("canvas_add_comment", { ...args, selection, text: draft.trim() });
          added = result.comment.id;
          if (current()?.id === project.id) {
            ++request;
            comments = [result.comment, ...comments.filter(c => c.id !== added)];
            updateCount();
          }
        }
      });
      check();
      if (!comment) {
        if (note.value === draft) note.value = "";
        showResolved = false;
        list.scrollTop = 0;
      }
      invalidateCopy();
      if (quick && added) {
        message("Комментарий добавлен в список");
        if (!sendNow) {
          close();
          void refresh();
          return;
        }
        chooseQuick(false);
        inbox = true;
        composer.classList.add("inbox");
        inboxButton.setAttribute("aria-expanded", "true");
        get("ask-title").textContent = "Комментарии";
        checked.add(added);
        await handoff(true, "", check);
        return;
      }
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
      checked.clear();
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
    const ids = new Set(checked);
    const staleAtClick = new Set(comments.filter(c => c.stale).map(c => c.id));
    if (inbox && !ids.size) return;
    await flushLayout();
    check();
    const project = current()!;
    const latest = await readComments(project);
    check();
    comments = latest;
    render();
    const batch = latest.filter(c => ids.has(c.id) && !c.resolved && c.stale === staleAtClick.has(c.id));
    if (batch.length !== ids.size) throw Error("Один из комментариев устарел. Проверьте выбор.");
    const confirm = () => {
      check();
      if (current()?.revision !== project.revision || draft !== note.value ||
          (!ids.size && fromComment && !relevant(selected.selection, latest).some((c) => c.id === fromComment.id)))
        throw Error("Данные изменились. Проверьте запрос и повторите отправку.");
    };
    confirm();
    if (!ids.size) await share(selected, confirm);
    confirm();
    const text = ids.size ? commentPrompt(project, batch, draft) : askPrompt(project, selected, draft, fromComment ? [fromComment] : [], fromComment?.id);
    if (send && app?.getHostCapabilities()?.message?.text) {
      await updateContext(app, ids.size ? { projectId: project.id, commentIds: [...ids] } :
        { projectId: project.id, selection: selected.selection });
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
  inboxButton.onclick = () => {
    if (busy || !current()) return;
    if (inbox) return close();
    if (quick && note.value.trim()) {
      message("Сохраните или закройте текущий комментарий");
      return;
    }
    close();
    previousDraft = note.value;
    note.value = "";
    target = capture();
    inbox = true;
    showResolved = false;
    composer.hidden = false;
    composer.classList.add("inbox");
    inboxButton.setAttribute("aria-expanded", "true");
    get("ask-title").textContent = "Комментарии";
    list.inert = false;
    render();
    list.scrollTop = 0;
    void refresh();
  };
  note.onkeydown = e => {
    if (quick && e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault();
      save.click();
    }
  };
  direct.onchange = controls;
  function annotate(x: number, y: number) {
    if (busy || !current()) return;
    if (quick && note.value.trim()) {
      message("Сначала сохраните или закройте текущий комментарий");
      return;
    }
    close();
    previousDraft = note.value;
    note.value = "";
    target = capture();
    chooseQuick(true);
    composer.style.setProperty("--click-x", x + 12 + "px");
    composer.style.setProperty("--click-y", y + 12 + "px");
    composer.hidden = false;
    list.inert = false;
    render();
    note.focus({preventScroll:true});
  }
  button("ask").onclick = () => {
    if (busy) return;
    if (!composer.hidden && !inbox) return close();
    if (inbox) close();
    if (!current()) return;
    const ticket = ++session;
    composer.hidden = false;
    list.inert = false;
    target = capture();
    render();
    void refresh();
    if ("boardIds" in target.selection || !get("share").hidden)
      void share(target).then(() => {
        if (active(ticket)) message("Выбор сохранён · опишите правку или продолжайте в чате Codex");
      }).catch((e) => { if (active(ticket)) message(String(e)); });
    requestAnimationFrame(() => { if (active(ticket)) note.focus(); });
  };
  open.onclick = resolved.onclick = (event) => {
    checked.clear();
    invalidateCopy();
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
  return { annotate, changed, close, reset, share: (t?: Target) => share(t, undefined, true), refresh, sync };
}
