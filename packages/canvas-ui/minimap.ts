import {
  getObjectBounds,
  overviewTransform,
  pointInRect,
  screenToWorld,
  visibleArea,
  type Point,
  type Rect,
} from "../canvas-core";
import type { Layout } from "../contracts";

type View = NonNullable<Layout["camera"]>;

export function createMinimap(
  stage: HTMLElement,
  camera: () => View,
  move: (next: View) => void,
  persist: () => void,
) {
  const map = document.querySelector<HTMLCanvasElement>("#minimap")!;
  const toggle = document.querySelector<HTMLButtonElement>("#map-toggle")!;
  const area = () =>
    visibleArea(camera(), stage.clientWidth, stage.clientHeight);
  let transform: View;
  let items: Rect[] | undefined;
  let backdrop: HTMLCanvasElement | undefined;
  let pixelRatio = 0;
  let drag:
    { pointer: number; start: Point; view: View; moved: boolean } | undefined;

  function rect(
    ctx: CanvasRenderingContext2D,
    box: Rect,
    fill: string,
    stroke: string,
  ) {
    const { x, y, zoom } = transform;
    const left = x + box.x * zoom, top = y + box.y * zoom;
    const w = Math.max(2, box.w * zoom), h = Math.max(2, box.h * zoom);
    ctx.fillStyle = fill;
    ctx.fillRect(left, top, w, h);
    ctx.strokeStyle = stroke;
    ctx.strokeRect(left, top, w, h);
  }

  function draw(
    boards: Layout["boards"],
    annotations: NonNullable<Layout["annotations"]>,
    selectedBoards: Set<string>,
    selectedObjects: Set<string>,
    sceneChanged = true,
  ) {
    if (sceneChanged) items = undefined;
    if (map.hidden) return;
    const w = map.clientWidth,
      h = map.clientHeight;
    if (!w || !h) return;
    const ratio = window.devicePixelRatio || 1;
    const viewport = area();
    const dirty = !items;
    items ??= [...boards, ...annotations.map(getObjectBounds)];
    const previous = transform;
    // Keep the pointer's world coordinates stable until the gesture ends.
    if (!drag) transform = overviewTransform(items, viewport, w, h);
    backdrop ??= document.createElement("canvas");
    const width = Math.round(w * ratio), height = Math.round(h * ratio);
    const resized = map.width !== width || map.height !== height || pixelRatio !== ratio;
    if (resized) {
      map.width = backdrop.width = width;
      map.height = backdrop.height = height;
      pixelRatio = ratio;
    }
    // Most camera moves inside the workspace only change the viewport outline.
    if (dirty || resized || previous?.x !== transform.x ||
        previous.y !== transform.y || previous.zoom !== transform.zoom) {
      const bg = backdrop.getContext("2d")!;
      bg.setTransform(ratio, 0, 0, ratio, 0, 0);
      bg.clearRect(0, 0, w, h);
      for (const b of boards) {
        const active = selectedBoards.has(b.id);
        rect(bg, b, active ? "#32618b" : "#404046", active ? "#8cc9ff" : "#898991");
      }
      for (const [i, annotation] of annotations.entries())
        rect(bg, items[boards.length + i], "#b4a6f133",
          selectedObjects.has(annotation.id) ? "#fff" : "#b4a6f1");
    }
    const ctx = map.getContext("2d")!;
    ctx.resetTransform();
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(backdrop, 0, 0);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.lineWidth = 1.5;
    rect(ctx, viewport, "#8cc9ff18", "#8cc9ff");
  }

  function point(e: PointerEvent) {
    const bounds = map.getBoundingClientRect();
    return screenToWorld(
      transform,
      e.clientX - bounds.left,
      e.clientY - bounds.top,
    );
  }

  map.onpointerdown = (e) => {
    if (e.button !== 0 || drag) return;
    map.setPointerCapture(e.pointerId);
    drag = {
      pointer: e.pointerId,
      start: point(e),
      view: camera(),
      moved: false,
    };
  };
  map.onpointermove = (e) => {
    e.stopPropagation();
    if (!drag || e.pointerId !== drag.pointer) return;
    const { view, start } = drag;
    const p = point(e);
    const dx = p.x - start.x,
      dy = p.y - start.y;
    if (!drag.moved && Math.hypot(dx, dy) * transform.zoom < 3) return;
    drag.moved = true;
    const initial = visibleArea(view, stage.clientWidth, stage.clientHeight);
    if (pointInRect(start.x, start.y, initial)) {
      move({ ...view, x: view.x - dx * view.zoom, y: view.y - dy * view.zoom });
    } else center(p);
  };
  function center(p: Point) {
    const { zoom } = camera();
    move({
      zoom,
      x: stage.clientWidth / 2 - p.x * zoom,
      y: stage.clientHeight / 2 - p.y * zoom,
    });
  }
  map.onpointerup = (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const click = !drag.moved;
    const p = point(e);
    drag = undefined;
    if (click) center(p);
    else move(camera());
    persist();
  };
  function cancel() {
    if (!drag) return;
    const { view } = drag;
    drag = undefined;
    move(view);
  }
  map.onlostpointercapture = cancel;
  map.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      toggle.click();
      toggle.focus();
      return;
    }
    if (drag || e.altKey || e.ctrlKey || e.metaKey) return;
    const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
    const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
    if (!dx && !dy) return;
    e.preventDefault();
    const view = camera();
    move({
      ...view,
      x: view.x - (dx * stage.clientWidth) / 4,
      y: view.y - (dy * stage.clientHeight) / 4,
    });
    persist();
  };
  return {
    draw,
    busy: () => !!drag,
    toggle() {
      cancel();
      map.hidden = !map.hidden;
      toggle.setAttribute("aria-expanded", String(!map.hidden));
      if (!map.hidden) map.focus({ preventScroll: true });
      else toggle.focus({ preventScroll: true });
    },
  };
}
