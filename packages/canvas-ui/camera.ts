import {
  bounded,
  computeFrameGuides,
  constrainSquareDrag,
  fit,
  FRAME_GHOST_H,
  FRAME_GHOST_W,
  getObjectBounds,
  hitTestObjects,
  isBoxObject,
  isSegmentObject,
  marqueeHits,
  moveObject,
  normalizeRect,
  place,
  pointInRect,
  resizeObject,
  screenToWorld,
  snapAnglePoint,
  zoomAt,
  type FrameOverlay,
  type IframeProbe,
  type Point,
  type Rect,
} from "../canvas-core";
import type { BoxAnnotation, CanvasObject, Layout } from "../contracts";

type Board = Layout["boards"][number];
type ShapeKind = "rect" | "circle" | "line" | "arrow" | "grid" | "section";

export function createCanvas(
  mount: (id: string, title: string) => HTMLElement,
  save: (layout: Layout) => void,
  returnToSelect: () => void,
  probeBoard: (boardId: string, x: number, y: number) => void,
) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) =>
    document.getElementById(id) as T;
  const stage = get("stage"),
    world = get("world");
  const objectsSvg = get<SVGSVGElement & HTMLElement>(
    "objects-svg",
  ) as unknown as SVGSVGElement;
  const objectsHtml = get("objects-html");
  const guidesSvg = get<SVGSVGElement & HTMLElement>(
    "guides-svg",
  ) as unknown as SVGSVGElement;
  const guidesHtml = get("guides-html");
  const shield = get("stage-shield");

  const elements = new Map<string, HTMLElement>();
  let boards: Board[] = [],
    annotations: CanvasObject[] = [],
    view = { x: 0, y: 0, zoom: 1 },
    fitted = true,
    edit = false,
    space = false,
    tool = "arrow";

  const selectedBoards = new Set<string>();
  const selectedObjects = new Set<string>();
  let marquee: Rect | null = null;
  let frameCursor: Point | null = null;
  let latestProbe: IframeProbe | null = null;
  let frameOverlay: FrameOverlay | null = null;
  let lastProbeAt = 0;
  let inlineEditor: HTMLTextAreaElement | null = null;
  let seq = 1;

  type DragState =
    | {
        kind: "pan";
        pointer: number;
        x: number;
        y: number;
        view: typeof view;
        changed?: boolean;
      }
    | {
        kind: "marquee";
        pointer: number;
        start: Point;
        cur: Point;
        changed?: boolean;
      }
    | {
        kind: "move";
        pointer: number;
        start: Point;
        view: typeof view;
        boardSnapshots: Map<string, Board>;
        objSnapshots: Map<string, CanvasObject>;
        changed?: boolean;
      }
    | {
        kind: "resize-board";
        pointer: number;
        board: Board;
        start: Board;
        x: number;
        y: number;
        changed?: boolean;
      }
    | {
        kind: "resize-obj";
        pointer: number;
        id: string;
        handle: string;
        origin: CanvasObject;
        start: Point;
        changed?: boolean;
      }
    | {
        kind: "create";
        pointer: number;
        mode: "frame" | ShapeKind;
        start: Point;
        cur: Point;
        shiftKey: boolean;
        draft: CanvasObject | null;
        changed?: boolean;
      };

  let drag: DragState | undefined;
  let middlePan: { lastScreenX: number; lastScreenY: number } | undefined;

  const uid = (prefix: string) =>
    `${prefix}-${Date.now().toString(36)}-${seq++}`;

  const isShapeTool = (name: string): name is `shape:${ShapeKind}` =>
    name.startsWith("shape:");

  const activeShapeKind = (): ShapeKind | null =>
    isShapeTool(tool) ? (tool.slice(6) as ShapeKind) : null;

  function svgEl<K extends keyof SVGElementTagNameMap>(
    tag: K,
    attrs: Record<string, string | number>,
  ): SVGElementTagNameMap[K] {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }

  function clientToWorld(clientX: number, clientY: number): Point {
    const rect = stage.getBoundingClientRect();
    return screenToWorld(view, clientX - rect.left, clientY - rect.top);
  }

  function syncShield() {
    const shieldOn =
      tool === "hand" ||
      tool === "text" ||
      tool === "mode" ||
      isShapeTool(tool) ||
      !!drag ||
      !!middlePan;
    shield.classList.toggle("active", shieldOn);
    stage.classList.toggle("creating", tool === "text" || isShapeTool(tool));
    stage.classList.toggle("tool-text", tool === "text");
    stage.classList.toggle("tool-frame", tool === "mode");
    stage.classList.toggle("tool-shape", isShapeTool(tool));
  }

  function renderAnnotations() {
    const defs = objectsSvg.querySelector("defs")!;
    objectsSvg.replaceChildren(defs);
    objectsHtml.replaceChildren();
    const allowHit = tool === "arrow" || tool === "mode";

    for (const obj of annotations) {
      if (obj.kind === "rect") {
        objectsSvg.appendChild(
          svgEl("rect", {
            x: obj.x,
            y: obj.y,
            width: Math.max(1, obj.w),
            height: Math.max(1, obj.h),
            rx: 6,
            fill: "rgba(104, 183, 255, 0.12)",
            stroke: "#68b7ff",
            "stroke-width": 2,
            "data-obj-id": obj.id,
            style: allowHit
              ? "pointer-events:all;cursor:move"
              : "pointer-events:none",
          }),
        );
      } else if (obj.kind === "circle") {
        objectsSvg.appendChild(
          svgEl("ellipse", {
            cx: obj.x + obj.w / 2,
            cy: obj.y + obj.h / 2,
            rx: Math.max(1, obj.w / 2),
            ry: Math.max(1, obj.h / 2),
            fill: "rgba(52, 211, 153, 0.12)",
            stroke: "#34d399",
            "stroke-width": 2,
            "data-obj-id": obj.id,
            style: allowHit
              ? "pointer-events:all;cursor:move"
              : "pointer-events:none",
          }),
        );
      } else if (obj.kind === "line" || obj.kind === "arrow") {
        const attrs: Record<string, string | number> = {
          x1: obj.x1,
          y1: obj.y1,
          x2: obj.x2,
          y2: obj.y2,
          stroke: "#8cc9ff",
          "stroke-width": 2.5,
          "stroke-linecap": "round",
          style: "pointer-events:none",
        };
        if (obj.kind === "arrow") attrs["marker-end"] = "url(#co-arrowhead)";
        objectsSvg.appendChild(svgEl("line", attrs));
        objectsSvg.appendChild(
          svgEl("line", {
            x1: obj.x1,
            y1: obj.y1,
            x2: obj.x2,
            y2: obj.y2,
            stroke: "transparent",
            "stroke-width": 16,
            "stroke-linecap": "round",
            "data-obj-id": obj.id,
            style: allowHit
              ? "pointer-events:stroke;cursor:move"
              : "pointer-events:none",
          }),
        );
      } else if (obj.kind === "grid") {
        objectsSvg.appendChild(
          svgEl("rect", {
            x: obj.x,
            y: obj.y,
            width: Math.max(1, obj.w),
            height: Math.max(1, obj.h),
            rx: 6,
            fill: "rgba(255,255,255,0.03)",
            stroke: "#94a3b8",
            "stroke-width": 1.6,
            "data-obj-id": obj.id,
            style: allowHit
              ? "pointer-events:all;cursor:move"
              : "pointer-events:none",
          }),
        );
        for (let c = 1; c < 3; c++) {
          const gx = obj.x + (obj.w * c) / 3;
          objectsSvg.appendChild(
            svgEl("line", {
              x1: gx,
              y1: obj.y,
              x2: gx,
              y2: obj.y + obj.h,
              stroke: "rgba(148,163,184,0.45)",
              "stroke-width": 1,
              style: "pointer-events:none",
            }),
          );
        }
        for (let r = 1; r < 3; r++) {
          const gy = obj.y + (obj.h * r) / 3;
          objectsSvg.appendChild(
            svgEl("line", {
              x1: obj.x,
              y1: gy,
              x2: obj.x + obj.w,
              y2: gy,
              stroke: "rgba(148,163,184,0.45)",
              "stroke-width": 1,
              style: "pointer-events:none",
            }),
          );
        }
      } else if (obj.kind === "frame" || obj.kind === "section") {
        const isSection = obj.kind === "section";
        objectsSvg.appendChild(
          svgEl("rect", {
            x: obj.x,
            y: obj.y,
            width: Math.max(1, obj.w),
            height: Math.max(1, obj.h),
            rx: isSection ? 10 : 6,
            fill: isSection
              ? "rgba(168, 85, 247, 0.08)"
              : "rgba(104, 183, 255, 0.06)",
            stroke: isSection ? "#c084fc" : "#68b7ff",
            "stroke-width": 1.6,
            ...(isSection ? { "stroke-dasharray": "6 4" } : {}),
            style: "pointer-events:none",
          }),
        );
        objectsSvg.appendChild(
          svgEl("rect", {
            x: obj.x,
            y: obj.y,
            width: Math.max(1, obj.w),
            height: Math.max(1, obj.h),
            rx: isSection ? 10 : 6,
            fill: "none",
            stroke: "transparent",
            "stroke-width": 14,
            "data-obj-id": obj.id,
            style: allowHit
              ? "pointer-events:stroke;cursor:move"
              : "pointer-events:none",
          }),
        );
        const pill = document.createElement("div");
        pill.className = `co-pill ${obj.kind}`;
        pill.textContent = obj.label ?? (isSection ? "Section" : "Frame");
        pill.dataset.objId = obj.id;
        pill.style.left = obj.x + "px";
        pill.style.top = obj.y - 22 / Math.max(0.25, view.zoom) + "px";
        pill.style.transformOrigin = "bottom left";
        pill.style.transform = `scale(${1 / Math.max(0.25, view.zoom)})`;
        pill.style.pointerEvents = allowHit ? "auto" : "none";
        objectsHtml.appendChild(pill);
      } else if (obj.kind === "text") {
        const box = document.createElement("div");
        box.className = `co-item co-text${selectedObjects.has(obj.id) ? " selected" : ""}`;
        box.dataset.objId = obj.id;
        box.style.left = obj.x + "px";
        box.style.top = obj.y + "px";
        box.style.width = Math.max(48, obj.w) + "px";
        box.style.minHeight = Math.max(28, obj.h) + "px";
        box.style.pointerEvents = allowHit ? "auto" : "none";
        box.textContent = obj.text || "Текст";
        objectsHtml.appendChild(box);
      }
    }
  }

  function addGuidePill(
    text: string,
    x: number,
    y: number,
    cls: "frame" | "gap" = "frame",
  ) {
    const pill = document.createElement("div");
    pill.className = `co-guide-pill ${cls}`;
    pill.textContent = text;
    pill.style.left = x + "px";
    pill.style.top = y + "px";
    pill.style.transform = `scale(${1 / Math.max(0.2, view.zoom)})`;
    guidesHtml.appendChild(pill);
  }

  function renderGuides() {
    guidesSvg.replaceChildren();
    guidesHtml.replaceChildren();
    const z = Math.max(0.2, view.zoom);

    if (marquee) {
      guidesSvg.appendChild(
        svgEl("rect", {
          x: marquee.x,
          y: marquee.y,
          width: marquee.w,
          height: marquee.h,
          fill: "rgba(104, 183, 255, 0.16)",
          stroke: "#68b7ff",
          "stroke-width": 1.5 / z,
        }),
      );
    }

    if (tool !== "hand") {
      for (const id of selectedObjects) {
        const obj = annotations.find((a) => a.id === id);
        if (!obj) continue;
        if (isSegmentObject(obj)) {
          for (const [hName, px, py] of [
            ["p1", obj.x1, obj.y1],
            ["p2", obj.x2, obj.y2],
          ] as const) {
            const h = document.createElement("div");
            h.className = "co-handle endpoint";
            h.dataset.objId = obj.id;
            h.dataset.handle = hName;
            h.style.left = px + "px";
            h.style.top = py + "px";
            h.style.transform = `scale(${1 / z})`;
            guidesHtml.appendChild(h);
          }
        } else {
          const b = getObjectBounds(obj);
          guidesSvg.appendChild(
            svgEl("rect", {
              x: b.x,
              y: b.y,
              width: Math.max(1, b.w),
              height: Math.max(1, b.h),
              fill: "none",
              stroke: "#68b7ff",
              "stroke-width": 1.5 / z,
            }),
          );
          if (selectedObjects.size === 1) {
            for (const [name, hx, hy, cursor] of [
              ["nw", b.x, b.y, "nwse-resize"],
              ["ne", b.x + b.w, b.y, "nesw-resize"],
              ["sw", b.x, b.y + b.h, "nesw-resize"],
              ["se", b.x + b.w, b.y + b.h, "nwse-resize"],
            ] as const) {
              const h = document.createElement("div");
              h.className = "co-handle";
              h.dataset.objId = obj.id;
              h.dataset.handle = name;
              h.style.left = hx + "px";
              h.style.top = hy + "px";
              h.style.cursor = cursor;
              h.style.transform = `scale(${1 / z})`;
              guidesHtml.appendChild(h);
            }
          }
        }
      }
    }

    if (tool === "mode" && frameOverlay) {
      const ov = frameOverlay;
      if (ov.spaceRect && ov.spaceRect.w > 2 && ov.spaceRect.h > 2) {
        guidesSvg.appendChild(
          svgEl("rect", {
            x: ov.spaceRect.x,
            y: ov.spaceRect.y,
            width: ov.spaceRect.w,
            height: ov.spaceRect.h,
            fill: "rgba(56, 189, 248, 0.06)",
            stroke: "rgba(56, 189, 248, 0.72)",
            "stroke-width": 1.25 / z,
            "stroke-dasharray": `${5 / z} ${4 / z}`,
          }),
        );
        addGuidePill(
          `Пространство · ${Math.round(ov.spaceRect.w)}×${Math.round(ov.spaceRect.h)}`,
          ov.spaceRect.x + 4 / z,
          ov.spaceRect.y + 4 / z,
        );
      }
      if (ov.hoveredBox) {
        guidesSvg.appendChild(
          svgEl("rect", {
            x: ov.hoveredBox.x,
            y: ov.hoveredBox.y,
            width: Math.max(1, ov.hoveredBox.w),
            height: Math.max(1, ov.hoveredBox.h),
            fill: "none",
            stroke: "rgba(244, 63, 94, 0.8)",
            "stroke-width": 1.3 / z,
          }),
        );
      }
      for (const g of ov.guides) {
        guidesSvg.appendChild(
          svgEl(
            "line",
            g.axis === "x"
              ? {
                  x1: g.pos,
                  y1: g.start,
                  x2: g.pos,
                  y2: g.end,
                  stroke: "#f43f5e",
                  "stroke-width": 1 / z,
                  "stroke-dasharray": `${4 / z} ${3 / z}`,
                }
              : {
                  x1: g.start,
                  y1: g.pos,
                  x2: g.end,
                  y2: g.pos,
                  stroke: "#f43f5e",
                  "stroke-width": 1 / z,
                  "stroke-dasharray": `${4 / z} ${3 / z}`,
                },
          ),
        );
      }
      for (const gap of ov.gaps) {
        guidesSvg.appendChild(
          svgEl(
            "line",
            gap.axis === "x"
              ? {
                  x1: gap.x,
                  y1: gap.y,
                  x2: gap.x + gap.length,
                  y2: gap.y,
                  stroke: "#f43f5e",
                  "stroke-width": 1.2 / z,
                }
              : {
                  x1: gap.x,
                  y1: gap.y,
                  x2: gap.x,
                  y2: gap.y + gap.length,
                  stroke: "#f43f5e",
                  "stroke-width": 1.2 / z,
                },
          ),
        );
        addGuidePill(
          gap.label,
          gap.axis === "x" ? gap.x + gap.length / 2 - 10 / z : gap.x + 6 / z,
          gap.axis === "x" ? gap.y - 18 / z : gap.y + gap.length / 2 - 8 / z,
          "gap",
        );
      }
      if (!drag) {
        guidesSvg.appendChild(
          svgEl("rect", {
            x: ov.ghost.x,
            y: ov.ghost.y,
            width: ov.ghost.w,
            height: ov.ghost.h,
            rx: 6,
            fill: "rgba(104, 183, 255, 0.14)",
            stroke: "rgba(140, 201, 255, 0.9)",
            "stroke-width": 1.5 / z,
            "stroke-dasharray": `${6 / z} ${4 / z}`,
          }),
        );
        addGuidePill(
          `Frame · ${ov.ghost.w}×${ov.ghost.h}`,
          ov.ghost.x,
          ov.ghost.y + ov.ghost.h + 6 / z,
        );
      }
    }

    if (drag?.kind === "create" && drag.draft) {
      const b = getObjectBounds(drag.draft);
      addGuidePill(
        `${Math.round(b.w)} × ${Math.round(b.h)}`,
        b.x + b.w + 8 / z,
        b.y + b.h + 8 / z,
      );
    }
  }

  function paint() {
    const { x, y, zoom } = view;
    world.style.transform =
      "translate3d(" + x + "px," + y + "px,0) scale(" + zoom + ")";
    const gap = 40 * zoom;
    stage.style.backgroundSize = gap + "px " + gap + "px";
    stage.style.backgroundPosition = x + "px " + y + "px";
    get("zoom").textContent = Math.round(zoom * 100) + "%";
    get("extra").hidden =
      boards.some((b) => b.id === "dashboard") ||
      !boards.length ||
      boards.length >= 40;
    for (const b of boards) {
      const name = b.name ?? b.id[0].toUpperCase() + b.id.slice(1);
      if (!elements.has(b.id)) {
        const node = mount(b.id, name);
        node.dataset.id = b.id;
        const handle = document.createElement("span");
        handle.className = "handle";
        node.append(handle);
        elements.set(b.id, node);
      }
      const node = elements.get(b.id)!;
      node.querySelector("iframe")!.title = name;
      node.classList.toggle("active", selectedBoards.has(b.id));
      Object.assign(node.style, {
        left: b.x + "px",
        top: b.y + "px",
        width: b.w + "px",
        height: b.h + "px",
      });
      const label = node.querySelector("div")!;
      label.textContent = name + " · " + b.w + " × " + b.h;
      label.style.transform = "scale(" + Math.min(1 / zoom, b.w / 150) + ")";
      const handle = node.querySelector<HTMLElement>(".handle")!;
      handle.hidden = tool !== "arrow" || !selectedBoards.has(b.id);
      handle.style.transform = "scale(" + 1 / zoom + ")";
    }
    renderAnnotations();
    renderGuides();
    syncShield();
  }

  function reset() {
    fitted = true;
    if (!boards.length) {
      paint();
      return;
    }
    view = fit(boards, stage.clientWidth, stage.clientHeight);
    paint();
  }

  function persist() {
    save(
      structuredClone({
        boards,
        camera: fitted ? null : view,
        ...(annotations.length > 0 ? { annotations } : {}),
      }),
    );
  }

  function zoom(
    factor: number,
    x = stage.clientWidth / 2,
    y = stage.clientHeight / 2,
  ) {
    fitted = false;
    view = bounded(zoomAt(view, x, y, factor));
    paint();
    persist();
  }

  get("fit").onclick = () => {
    reset();
    persist();
  };
  get("plus").onclick = () => zoom(1.25);
  get("minus").onclick = () => zoom(0.8);
  get("extra").onclick = () => {
    if (!boards.length || boards.length >= 40) return;
    const b: Board = { ...place(boards), entry: "src/pages/Dashboard.tsx" };
    if (b.x > 100000) {
      get("status").textContent = "Нет места справа";
      return;
    }
    boards.push(b);
    reset();
    persist();
  };

  function closeInlineEditor(commitFirst: boolean) {
    if (!inlineEditor) return;
    if (commitFirst) inlineEditor.blur();
    else {
      inlineEditor.remove();
      inlineEditor = null;
    }
  }

  function openInlineEditor(obj: BoxAnnotation, fresh = false) {
    closeInlineEditor(true);
    const ta = document.createElement("textarea");
    ta.className = "co-inline-editor";
    const isLabel = obj.kind === "frame" || obj.kind === "section";
    ta.value = isLabel ? (obj.label ?? "") : (obj.text ?? "");
    ta.maxLength = isLabel ? 120 : 4000;
    ta.style.left = obj.x + "px";
    ta.style.top = (isLabel ? obj.y - 28 : obj.y) + "px";
    ta.style.width = Math.max(140, isLabel ? 180 : obj.w) + "px";
    ta.style.minHeight = (isLabel ? 28 : Math.max(36, obj.h)) + "px";
    world.appendChild(ta);
    inlineEditor = ta;

    const commit = () => {
      if (inlineEditor !== ta) return;
      inlineEditor = null;
      const val = ta.value;
      ta.remove();
      if (isLabel) {
        obj.label = val.trim() || (obj.kind === "frame" ? "Frame" : "Section");
      } else if (!val.trim() && obj.kind === "text") {
        annotations = annotations.filter((a) => a.id !== obj.id);
        selectedObjects.delete(obj.id);
      } else {
        obj.text = val;
        const lines = val.split("\n");
        const longest = Math.max(6, ...lines.map((l) => l.length));
        obj.w = Math.max(120, Math.min(520, longest * 9.2 + 24));
        obj.h = Math.max(32, lines.length * 22 + 12);
      }
      paint();
      persist();
    };

    ta.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        inlineEditor = null;
        ta.remove();
        if (fresh) {
          annotations = annotations.filter((a) => a.id !== obj.id);
          selectedObjects.delete(obj.id);
        }
        paint();
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        commit();
      }
    });
    ta.addEventListener("blur", commit);
    requestAnimationFrame(() => {
      ta.focus();
      ta.select();
    });
  }

  function setTool(nextTool: string) {
    tool = nextTool;
    edit = nextTool === "mode";
    if (nextTool !== "mode") {
      frameCursor = null;
      frameOverlay = null;
      latestProbe = null;
    }
    if (nextTool === "hand") {
      selectedBoards.clear();
      selectedObjects.clear();
    }
    stage.classList.toggle("hand", nextTool === "hand");
    get("mode").setAttribute("aria-pressed", String(edit));
    stage.classList.toggle("edit", edit);
    paint();
  }

  stage.addEventListener(
    "wheel",
    (e) => {
      if ((e.target as Element).closest("nav, #shapes-menu, #ask-composer"))
        return;
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      zoom(
        Math.exp(-Math.max(-300, Math.min(300, e.deltaY)) * 0.002),
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
    },
    { passive: false },
  );

  function setSpace(value: boolean) {
    space = value;
    stage.classList.toggle("space", space);
  }

  window.addEventListener("keydown", (e) => {
    if (
      e.code === "Space" &&
      !(e.target as Element)?.closest?.("input,button,summary,select,textarea")
    ) {
      e.preventDefault();
      setSpace(true);
    }
  });
  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") setSpace(false);
  });
  window.addEventListener("blur", () => setSpace(false));

  function createDraft(
    mode: "frame" | ShapeKind,
    start: Point,
    cur: Point,
    shift: boolean,
    existing?: CanvasObject | null,
  ): CanvasObject {
    if (mode === "line" || mode === "arrow") {
      const end = shift ? snapAnglePoint(start.x, start.y, cur.x, cur.y) : cur;
      return {
        id: existing?.id ?? uid(mode),
        kind: mode,
        x1: Math.round(start.x),
        y1: Math.round(start.y),
        x2: Math.round(end.x),
        y2: Math.round(end.y),
      };
    }
    const r =
      shift && (mode === "rect" || mode === "circle")
        ? constrainSquareDrag(start.x, start.y, cur.x, cur.y)
        : normalizeRect(start.x, start.y, cur.x, cur.y);
    const prevLabel =
      existing && isBoxObject(existing) ? existing.label : undefined;
    return {
      id: existing?.id ?? uid(mode),
      kind: mode,
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.max(4, Math.round(r.w)),
      h: Math.max(4, Math.round(r.h)),
      ...(mode === "frame"
        ? {
            label:
              prevLabel ??
              `Frame ${annotations.filter((a) => a.kind === "frame").length + 1}`,
          }
        : mode === "section"
          ? {
              label:
                prevLabel ??
                `Section ${annotations.filter((a) => a.kind === "section").length + 1}`,
            }
          : {}),
    };
  }

  stage.addEventListener("pointerdown", (e) => {
    const target = e.target as Element;
    if (
      drag ||
      e.button > 1 ||
      target.closest("nav, #shapes-menu, #ask-composer, .co-inline-editor")
    )
      return;

    closeInlineEditor(true);

    // Hand mode, Space, or Middle mouse button: strictly pan, never grab objects.
    if (space || tool === "hand" || e.button === 1) {
      drag = {
        kind: "pan",
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        view,
      };
      stage.classList.add("moving");
      stage.setPointerCapture(e.pointerId);
      syncShield();
      e.preventDefault();
      return;
    }

    if (e.button !== 0) return;
    const wp = clientToWorld(e.clientX, e.clientY);

    // Resize handle on a drawn annotation
    if (
      target.classList.contains("co-handle") &&
      target.getAttribute("data-obj-id") &&
      target.getAttribute("data-handle")
    ) {
      const obj = annotations.find(
        (a) => a.id === target.getAttribute("data-obj-id"),
      );
      if (obj) {
        drag = {
          kind: "resize-obj",
          pointer: e.pointerId,
          id: obj.id,
          handle: target.getAttribute("data-handle")!,
          origin: structuredClone(obj),
          start: wp,
        };
        stage.setPointerCapture(e.pointerId);
        syncShield();
        e.preventDefault();
        return;
      }
    }

    // Resize handle on an artboard
    const boardNode = target.closest<HTMLElement>(".board");
    if (target.matches(".handle") && boardNode) {
      const board = boards.find((b) => b.id === boardNode.dataset.id);
      if (board) {
        drag = {
          kind: "resize-board",
          pointer: e.pointerId,
          board,
          start: { ...board },
          x: e.clientX,
          y: e.clientY,
        };
        stage.classList.add("moving");
        stage.setPointerCapture(e.pointerId);
        syncShield();
        e.preventDefault();
        return;
      }
    }

    if (
      (tool === "text" || tool === "mode" || activeShapeKind()) &&
      annotations.length >= 200
    ) {
      get("status").textContent = "На холсте уже 200 объектов";
      returnToSelect();
      return;
    }
    // Text creation tool (T)
    if (tool === "text") {
      e.preventDefault();
      const created: BoxAnnotation = {
        id: uid("text"),
        kind: "text",
        x: Math.round(wp.x),
        y: Math.round(wp.y),
        w: 180,
        h: 34,
        text: "",
      };
      annotations.push(created);
      selectedBoards.clear();
      selectedObjects.clear();
      selectedObjects.add(created.id);
      returnToSelect();
      openInlineEditor(created, true);
      return;
    }

    // Frame (F) or Shape creation tool
    const shapeKind = activeShapeKind();
    if (tool === "mode" || shapeKind) {
      e.preventDefault();
      drag = {
        kind: "create",
        pointer: e.pointerId,
        mode: shapeKind ?? "frame",
        start: wp,
        cur: wp,
        shiftKey: e.shiftKey,
        draft: null,
      };
      stage.setPointerCapture(e.pointerId);
      syncShield();
      return;
    }

    // Select (V / arrow) or Play
    if (tool === "arrow") {
      const hitAttr = target
        .closest("[data-obj-id]")
        ?.getAttribute("data-obj-id");
      const hitObj =
        (hitAttr ? annotations.find((a) => a.id === hitAttr) : null) ??
        hitTestObjects(annotations, wp.x, wp.y, view.zoom);
      if (hitObj) {
        e.preventDefault();
        if (e.shiftKey) {
          if (selectedObjects.has(hitObj.id)) selectedObjects.delete(hitObj.id);
          else selectedObjects.add(hitObj.id);
        } else if (!selectedObjects.has(hitObj.id)) {
          selectedBoards.clear();
          selectedObjects.clear();
          selectedObjects.add(hitObj.id);
        }
        const boardSnapshots = new Map<string, Board>();
        for (const id of selectedBoards) {
          const b = boards.find((x) => x.id === id);
          if (b) boardSnapshots.set(id, { ...b });
        }
        const objSnapshots = new Map<string, CanvasObject>();
        for (const id of selectedObjects) {
          const o = annotations.find((x) => x.id === id);
          if (o) objSnapshots.set(id, structuredClone(o));
        }
        drag = {
          kind: "move",
          pointer: e.pointerId,
          start: wp,
          view,
          boardSnapshots,
          objSnapshots,
        };
        stage.classList.add("moving");
        stage.setPointerCapture(e.pointerId);
        paint();
        return;
      }

      const board = boardNode
        ? boards.find((b) => b.id === boardNode.dataset.id)
        : undefined;
      if (board) {
        e.preventDefault();
        if (e.shiftKey) {
          if (selectedBoards.has(board.id)) selectedBoards.delete(board.id);
          else selectedBoards.add(board.id);
        } else if (!selectedBoards.has(board.id)) {
          selectedBoards.clear();
          selectedObjects.clear();
          selectedBoards.add(board.id);
        }
        const boardSnapshots = new Map<string, Board>();
        for (const id of selectedBoards) {
          const b = boards.find((x) => x.id === id);
          if (b) boardSnapshots.set(id, { ...b });
        }
        const objSnapshots = new Map<string, CanvasObject>();
        for (const id of selectedObjects) {
          const o = annotations.find((x) => x.id === id);
          if (o) objSnapshots.set(id, structuredClone(o));
        }
        drag = {
          kind: "move",
          pointer: e.pointerId,
          start: wp,
          view,
          boardSnapshots,
          objSnapshots,
        };
        stage.classList.add("moving");
        stage.setPointerCapture(e.pointerId);
        paint();
        return;
      }

      // Empty space drag -> Windows-desktop marquee selection
      e.preventDefault();
      if (!e.shiftKey) {
        selectedBoards.clear();
        selectedObjects.clear();
      }
      marquee = { x: wp.x, y: wp.y, w: 0, h: 0 };
      drag = {
        kind: "marquee",
        pointer: e.pointerId,
        start: wp,
        cur: wp,
      };
      stage.setPointerCapture(e.pointerId);
      paint();
    }
  });

  stage.addEventListener("pointermove", (e) => {
    const wp = clientToWorld(e.clientX, e.clientY);

    if (!drag) {
      if (tool === "mode") {
        frameCursor = wp;
        const boardHit = boards.find((b) => pointInRect(wp.x, wp.y, b));
        if (boardHit) {
          const now = performance.now();
          if (now - lastProbeAt >= 28) {
            lastProbeAt = now;
            probeBoard(boardHit.id, wp.x - boardHit.x, wp.y - boardHit.y);
          }
        } else {
          latestProbe = null;
        }
        frameOverlay = computeFrameGuides({
          cursor: wp,
          boards,
          objects: annotations,
          zoom: view.zoom,
          probe: latestProbe,
        });
        renderGuides();
      }
      return;
    }

    if (e.pointerId !== drag.pointer) return;

    if (drag.kind === "pan") {
      drag.changed = true;
      fitted = false;
      view = bounded({
        ...drag.view,
        x: drag.view.x + (e.clientX - drag.x),
        y: drag.view.y + (e.clientY - drag.y),
      });
      paint();
      return;
    }

    if (drag.kind === "marquee") {
      drag.changed = true;
      drag.cur = wp;
      marquee = normalizeRect(drag.start.x, drag.start.y, wp.x, wp.y);
      const hits = marqueeHits(boards, annotations, marquee);
      selectedBoards.clear();
      selectedObjects.clear();
      for (const id of hits.boardIds) selectedBoards.add(id);
      for (const id of hits.objectIds) selectedObjects.add(id);
      paint();
      return;
    }

    if (drag.kind === "move") {
      drag.changed = true;
      fitted = false;
      const dx = wp.x - drag.start.x;
      const dy = wp.y - drag.start.y;
      for (const [id, snap] of drag.boardSnapshots) {
        const b = boards.find((x) => x.id === id);
        if (b) {
          const moved = bounded({ x: snap.x + dx, y: snap.y + dy, zoom: 1 });
          b.x = Math.round(moved.x);
          b.y = Math.round(moved.y);
        }
      }
      annotations = annotations.map((obj) => {
        const snap =
          drag?.kind === "move" ? drag.objSnapshots.get(obj.id) : undefined;
        return snap ? moveObject(snap, dx, dy) : obj;
      });
      paint();
      return;
    }

    if (drag.kind === "resize-board") {
      drag.changed = true;
      const delta = screenToWorld(
        { x: 0, y: 0, zoom: view.zoom },
        e.clientX - drag.x,
        e.clientY - drag.y,
      );
      drag.board.w = Math.max(
        300,
        Math.min(2560, Math.round(drag.start.w + delta.x)),
      );
      drag.board.h = Math.max(
        240,
        Math.min(2400, Math.round(drag.start.h + delta.y)),
      );
      paint();
      return;
    }

    if (drag.kind === "resize-obj") {
      drag.changed = true;
      const dx = wp.x - drag.start.x;
      const dy = wp.y - drag.start.y;
      const { id, handle, origin } = drag;
      annotations = annotations.map((obj) =>
        obj.id === id ? resizeObject(origin, handle, dx, dy) : obj,
      );
      paint();
      return;
    }

    if (drag.kind === "create") {
      drag.changed = true;
      drag.cur = wp;
      drag.shiftKey = e.shiftKey;
      const nextDraft = createDraft(
        drag.mode,
        drag.start,
        wp,
        e.shiftKey,
        drag.draft,
      );
      if (!drag.draft) annotations.push(nextDraft);
      else annotations[annotations.indexOf(drag.draft)] = nextDraft;
      drag.draft = nextDraft;
      if (drag.mode === "frame") {
        frameOverlay = computeFrameGuides({
          cursor: wp,
          boards,
          objects: annotations.filter((o) => o !== nextDraft),
          zoom: view.zoom,
          probe: latestProbe,
        });
      }
      paint();
    }
  });

  stage.addEventListener("lostpointercapture", (e) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    const finished = drag;
    drag = undefined;
    stage.classList.remove("moving");

    if (finished.kind === "marquee") {
      marquee = null;
      paint();
      return;
    }

    if (finished.kind === "create") {
      const dist = Math.hypot(
        finished.cur.x - finished.start.x,
        finished.cur.y - finished.start.y,
      );
      let shouldPersist = !!finished.changed;
      if (dist < 6) {
        if (finished.draft) {
          annotations = annotations.filter((a) => a !== finished.draft);
        }
        let placed: CanvasObject | null = null;
        if (finished.mode === "frame") {
          const g = frameOverlay?.ghost ?? {
            x: Math.round(finished.start.x - FRAME_GHOST_W / 2),
            y: Math.round(finished.start.y - FRAME_GHOST_H / 2),
            w: FRAME_GHOST_W,
            h: FRAME_GHOST_H,
          };
          placed = {
            id: uid("frame"),
            kind: "frame",
            ...g,
            label: `Frame ${annotations.filter((a) => a.kind === "frame").length + 1}`,
          };
        } else if (finished.mode === "section") {
          placed = {
            id: uid("section"),
            kind: "section",
            x: Math.round(finished.start.x - 130),
            y: Math.round(finished.start.y - 85),
            w: 260,
            h: 170,
            label: `Section ${annotations.filter((a) => a.kind === "section").length + 1}`,
          };
        } else if (finished.mode === "line" || finished.mode === "arrow") {
          placed = {
            id: uid(finished.mode),
            kind: finished.mode,
            x1: Math.round(finished.start.x),
            y1: Math.round(finished.start.y),
            x2: Math.round(finished.start.x + 130),
            y2: Math.round(finished.start.y - 52),
          };
        } else {
          const w = finished.mode === "grid" ? 180 : 120;
          const h = 120;
          placed = {
            id: uid(finished.mode),
            kind: finished.mode,
            x: Math.round(finished.start.x - w / 2),
            y: Math.round(finished.start.y - h / 2),
            w,
            h,
          };
        }
        if (placed) {
          annotations.push(placed);
          selectedBoards.clear();
          selectedObjects.clear();
          selectedObjects.add(placed.id);
          shouldPersist = true;
        }
      } else if (finished.draft) {
        selectedBoards.clear();
        selectedObjects.clear();
        selectedObjects.add(finished.draft.id);
        shouldPersist = true;
      }
      if (shouldPersist) persist();
      returnToSelect();
      return;
    }

    syncShield();
    if (finished.changed) persist();
  });

  stage.addEventListener("dblclick", (e) => {
    const id = (e.target as Element)
      ?.closest?.("[data-obj-id]")
      ?.getAttribute("data-obj-id");
    if (!id) return;
    const obj = annotations.find((a) => a.id === id);
    if (
      obj &&
      isBoxObject(obj) &&
      (obj.kind === "text" || obj.kind === "frame" || obj.kind === "section")
    ) {
      e.preventDefault();
      openInlineEditor(obj);
    }
  });

  new ResizeObserver(() => {
    if (fitted && boards.length && !drag) reset();
  }).observe(stage);

  return {
    setTool,
    load(layout: Layout) {
      boards = structuredClone(layout.boards);
      annotations = structuredClone(layout.annotations ?? []);
      for (const id of selectedObjects)
        if (!annotations.some((a) => a.id === id)) selectedObjects.delete(id);
      for (const id of selectedBoards)
        if (!boards.some((b) => b.id === id)) selectedBoards.delete(id);
      for (const [id, node] of elements)
        if (!boards.some((b) => b.id === id)) {
          node.remove();
          elements.delete(id);
        }
      if (layout.camera) {
        fitted = false;
        view = layout.camera;
        paint();
      } else reset();
    },
    focus(id: string) {
      const b = boards.find((b) => b.id === id);
      if (!b || drag) return;
      fitted = false;
      view = bounded(fit([b], stage.clientWidth, stage.clientHeight));
      paint();
      persist();
    },
    busy: () => !!drag || !!middlePan || !!inlineEditor,
    onProbeResult(probe: IframeProbe) {
      if (tool !== "mode" || !frameCursor) return;
      latestProbe = probe;
      frameOverlay = computeFrameGuides({
        cursor: frameCursor,
        boards,
        objects: annotations,
        zoom: view.zoom,
        probe: latestProbe,
      });
      renderGuides();
    },
    middlePanStart(screenX: number, screenY: number) {
      middlePan = { lastScreenX: screenX, lastScreenY: screenY };
      stage.classList.add("moving");
      syncShield();
    },
    middlePanMove(screenX: number, screenY: number) {
      if (!middlePan) return;
      fitted = false;
      view = bounded({
        ...view,
        x: view.x + (screenX - middlePan.lastScreenX),
        y: view.y + (screenY - middlePan.lastScreenY),
      });
      middlePan.lastScreenX = screenX;
      middlePan.lastScreenY = screenY;
      paint();
    },
    middlePanEnd() {
      if (!middlePan) return;
      middlePan = undefined;
      stage.classList.remove("moving");
      syncShield();
      persist();
    },
    deleteSelected() {
      if (selectedObjects.size === 0) return false;
      annotations = annotations.filter((a) => !selectedObjects.has(a.id));
      selectedObjects.clear();
      paint();
      persist();
      return true;
    },
    clearSelection() {
      if (selectedBoards.size === 0 && selectedObjects.size === 0) return;
      selectedBoards.clear();
      selectedObjects.clear();
      paint();
    },
    getSelectedSummary() {
      const selectedAnns = annotations.filter((a) => selectedObjects.has(a.id));
      const boardsSel = boards.filter((b) => selectedBoards.has(b.id));
      return {
        annotations: selectedAnns,
        boards: boardsSel,
      };
    },
  };
}
