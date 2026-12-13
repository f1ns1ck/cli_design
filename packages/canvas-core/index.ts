import {
  fitAll,
  screenToWorld,
  zoomAt,
  type Viewport,
} from "../../vendor/open-canvas/canvas/viewport";
import type {
  BoxAnnotation,
  CanvasObject,
  Layout,
  SegmentAnnotation,
} from "../contracts";
export { screenToWorld, zoomAt };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface IframeProbe {
  boardId: string;
  element: {
    tag: string;
    rect: { left: number; top: number; width: number; height: number };
  } | null;
  spaceRect?:
    | { left: number; top: number; width: number; height: number }
    | undefined;
  guides?:
    | Array<{ left: number; top: number; width: number; height: number }>
    | undefined;
}

export interface GuideLine {
  axis: "x" | "y";
  pos: number;
  start: number;
  end: number;
}

export interface GapBadge {
  axis: "x" | "y";
  x: number;
  y: number;
  length: number;
  label: string;
}

export interface FrameOverlay {
  ghost: Rect;
  spaceRect: Rect | null;
  hoveredBox: Rect | null;
  hoveredLabel: string | null;
  guides: GuideLine[];
  gaps: GapBadge[];
}

export const FRAME_GHOST_W = 160;
export const FRAME_GHOST_H = 104;

export function fit(boards: Layout["boards"], width: number, height: number) {
  const view = fitAll(
    boards,
    { width: Math.max(1, width - 42), height: Math.max(1, height - 118) },
    0,
  );
  return { ...view, x: view.x + 21, y: view.y + 40 };
}

export function place(boards: Layout["boards"]) {
  return {
    id: "dashboard" as const,
    x: Math.max(...boards.map((b) => b.x + b.w)) + 120,
    y: Math.min(...boards.map((b) => b.y)),
    w: 960,
    h: 640,
  };
}

export function bounded(view: Viewport) {
  const limit = (v: number) => Math.min(100000, Math.max(-100000, v));
  return { ...view, x: limit(view.x), y: limit(view.y) };
}

export function isSegmentObject(obj: CanvasObject): obj is SegmentAnnotation {
  return obj.kind === "line" || obj.kind === "arrow";
}

export function isBoxObject(obj: CanvasObject): obj is BoxAnnotation {
  return !isSegmentObject(obj);
}

export function normalizeRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): Rect {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.w &&
    a.x + a.w >= b.x &&
    a.y <= b.y + b.h &&
    a.y + a.h >= b.y
  );
}

export function pointInRect(px: number, py: number, r: Rect, pad = 0): boolean {
  return (
    px >= r.x - pad &&
    px <= r.x + r.w + pad &&
    py >= r.y - pad &&
    py <= r.y + r.h + pad
  );
}

export function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function getObjectBounds(obj: CanvasObject): Rect {
  if (isSegmentObject(obj)) {
    return normalizeRect(obj.x1, obj.y1, obj.x2, obj.y2);
  }
  return { x: obj.x, y: obj.y, w: obj.w, h: obj.h };
}

export function hitTestObjects(
  objects: readonly CanvasObject[],
  wx: number,
  wy: number,
  zoom: number,
): CanvasObject | null {
  const tol = Math.max(6, 8 / Math.max(0.2, zoom));
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i];
    if (isSegmentObject(obj)) {
      if (distanceToSegment(wx, wy, obj.x1, obj.y1, obj.x2, obj.y2) <= tol)
        return obj;
      continue;
    }
    if (obj.kind === "section" || obj.kind === "frame") {
      const onHeader = pointInRect(
        wx,
        wy,
        { x: obj.x, y: obj.y - 24 / Math.max(0.25, zoom), w: 150, h: 24 },
        4,
      );
      const inOuter = pointInRect(wx, wy, obj, tol);
      const inInner = pointInRect(wx, wy, obj, -tol);
      if (onHeader || (inOuter && !inInner)) return obj;
      continue;
    }
    if (pointInRect(wx, wy, obj, 3 / Math.max(0.2, zoom))) return obj;
  }
  return null;
}

export function marqueeHits(
  boards: Layout["boards"],
  objects: readonly CanvasObject[],
  marquee: Rect,
): { boardIds: string[]; objectIds: string[] } {
  const boardIds: string[] = [];
  for (const b of boards) {
    if (rectsIntersect(marquee, b)) boardIds.push(b.id);
  }
  const objectIds: string[] = [];
  for (const obj of objects) {
    if (rectsIntersect(marquee, getObjectBounds(obj))) objectIds.push(obj.id);
  }
  return { boardIds, objectIds };
}

export function moveObject(
  obj: CanvasObject,
  dx: number,
  dy: number,
): CanvasObject {
  if (isSegmentObject(obj)) {
    return {
      ...obj,
      x1: Math.round(obj.x1 + dx),
      y1: Math.round(obj.y1 + dy),
      x2: Math.round(obj.x2 + dx),
      y2: Math.round(obj.y2 + dy),
    };
  }
  return {
    ...obj,
    x: Math.round(obj.x + dx),
    y: Math.round(obj.y + dy),
  };
}

export function resizeObject(
  origin: CanvasObject,
  handle: string,
  dx: number,
  dy: number,
): CanvasObject {
  if (isSegmentObject(origin) && (handle === "p1" || handle === "p2")) {
    return handle === "p1"
      ? {
          ...origin,
          x1: Math.round(origin.x1 + dx),
          y1: Math.round(origin.y1 + dy),
        }
      : {
          ...origin,
          x2: Math.round(origin.x2 + dx),
          y2: Math.round(origin.y2 + dy),
        };
  }
  if (!isBoxObject(origin)) return origin;
  let { x, y, w, h } = origin;
  if (handle.includes("e")) w = Math.max(20, origin.w + dx);
  if (handle.includes("s")) h = Math.max(20, origin.h + dy);
  if (handle.includes("w")) {
    const nextW = Math.max(20, origin.w - dx);
    x = origin.x + (origin.w - nextW);
    w = nextW;
  }
  if (handle.includes("n")) {
    const nextH = Math.max(20, origin.h - dy);
    y = origin.y + (origin.h - nextH);
    h = nextH;
  }
  return {
    ...origin,
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
  };
}

export function snapAnglePoint(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): Point {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len === 0) return { x: x2, y: y2 };
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return {
    x: Math.round(x1 + Math.cos(angle) * len),
    y: Math.round(y1 + Math.sin(angle) * len),
  };
}

export function constrainSquareDrag(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
): Rect {
  const dx = curX - startX;
  const dy = curY - startY;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return {
    x: Math.round(dx < 0 ? startX - side : startX),
    y: Math.round(dy < 0 ? startY - side : startY),
    w: Math.round(side),
    h: Math.round(side),
  };
}

export function computeFrameGuides(input: {
  cursor: Point;
  boards: Layout["boards"];
  objects: readonly CanvasObject[];
  zoom: number;
  probe?: IframeProbe | null | undefined;
}): FrameOverlay {
  const { cursor, boards, objects, zoom, probe } = input;
  const snapDist = 10 / Math.max(0.2, zoom);
  const rawGhost: Rect = {
    x: cursor.x - FRAME_GHOST_W / 2,
    y: cursor.y - FRAME_GHOST_H / 2,
    w: FRAME_GHOST_W,
    h: FRAME_GHOST_H,
  };

  const candidates: Rect[] = [];
  for (const b of boards) candidates.push({ x: b.x, y: b.y, w: b.w, h: b.h });
  for (const obj of objects) {
    const b = getObjectBounds(obj);
    if (b.w >= 4 || b.h >= 4) candidates.push(b);
  }
  const activeBoard = probe
    ? boards.find((b) => b.id === probe.boardId)
    : undefined;
  if (activeBoard && probe?.guides) {
    for (const g of probe.guides) {
      candidates.push({
        x: activeBoard.x + g.left,
        y: activeBoard.y + g.top,
        w: g.width,
        h: g.height,
      });
    }
  }
  if (activeBoard && probe?.element) {
    const er = probe.element.rect;
    candidates.push({
      x: activeBoard.x + er.left,
      y: activeBoard.y + er.top,
      w: er.width,
      h: er.height,
    });
  }

  let snapDx = 0;
  let snapDy = 0;
  let bestDx = snapDist;
  let bestDy = snapDist;
  let snappedX: number | null = null;
  let snappedY: number | null = null;

  const ghostXs = [rawGhost.x, rawGhost.x + rawGhost.w / 2, rawGhost.x + rawGhost.w];
  const ghostYs = [rawGhost.y, rawGhost.y + rawGhost.h / 2, rawGhost.y + rawGhost.h];

  for (const c of candidates) {
    const cXs = [c.x, c.x + c.w / 2, c.x + c.w];
    const cYs = [c.y, c.y + c.h / 2, c.y + c.h];
    for (const gx of ghostXs) {
      for (const cx of cXs) {
        const d = cx - gx;
        if (Math.abs(d) < Math.abs(bestDx)) {
          bestDx = d;
          snapDx = d;
          snappedX = cx;
        }
      }
    }
    for (const gy of ghostYs) {
      for (const cy of cYs) {
        const d = cy - gy;
        if (Math.abs(d) < Math.abs(bestDy)) {
          bestDy = d;
          snapDy = d;
          snappedY = cy;
        }
      }
    }
  }

  const ghost: Rect = {
    x: Math.round(rawGhost.x + snapDx),
    y: Math.round(rawGhost.y + snapDy),
    w: rawGhost.w,
    h: rawGhost.h,
  };

  const guides: GuideLine[] = [];
  if (snappedX !== null) {
    let minY = ghost.y;
    let maxY = ghost.y + ghost.h;
    for (const c of candidates) {
      if (
        Math.abs(c.x - snappedX) < 1 ||
        Math.abs(c.x + c.w / 2 - snappedX) < 1 ||
        Math.abs(c.x + c.w - snappedX) < 1
      ) {
        minY = Math.min(minY, c.y);
        maxY = Math.max(maxY, c.y + c.h);
      }
    }
    guides.push({ axis: "x", pos: snappedX, start: minY - 16, end: maxY + 16 });
  }
  if (snappedY !== null) {
    let minX = ghost.x;
    let maxX = ghost.x + ghost.w;
    for (const c of candidates) {
      if (
        Math.abs(c.y - snappedY) < 1 ||
        Math.abs(c.y + c.h / 2 - snappedY) < 1 ||
        Math.abs(c.y + c.h - snappedY) < 1
      ) {
        minX = Math.min(minX, c.x);
        maxX = Math.max(maxX, c.x + c.w);
      }
    }
    guides.push({ axis: "y", pos: snappedY, start: minX - 16, end: maxX + 16 });
  }

  let spaceRect: Rect | null = null;
  let hoveredBox: Rect | null = null;
  let hoveredLabel: string | null = null;
  const gaps: GapBadge[] = [];

  const boardUnderCursor = boards.find((b) => pointInRect(cursor.x, cursor.y, b));
  if (boardUnderCursor && activeBoard?.id === boardUnderCursor.id && probe) {
    if (
      probe.spaceRect &&
      probe.spaceRect.width >= 8 &&
      probe.spaceRect.height >= 8
    ) {
      spaceRect = {
        x: boardUnderCursor.x + probe.spaceRect.left,
        y: boardUnderCursor.y + probe.spaceRect.top,
        w: probe.spaceRect.width,
        h: probe.spaceRect.height,
      };
    }
    if (probe.element) {
      const er = probe.element.rect;
      hoveredBox = {
        x: boardUnderCursor.x + er.left,
        y: boardUnderCursor.y + er.top,
        w: er.width,
        h: er.height,
      };
      hoveredLabel = `<${probe.element.tag}> · ${Math.round(er.width)}×${Math.round(er.height)}`;
    }
  } else {
    const obstacles = candidates.filter((c) => !pointInRect(cursor.x, cursor.y, c));
    let left = cursor.x - 420;
    let right = cursor.x + 420;
    let top = cursor.y - 320;
    let bottom = cursor.y + 320;
    let hitL = false;
    let hitR = false;
    let hitT = false;
    let hitB = false;

    for (const c of obstacles) {
      if (cursor.y >= c.y && cursor.y <= c.y + c.h) {
        if (c.x + c.w <= cursor.x && c.x + c.w > left) {
          left = c.x + c.w;
          hitL = true;
        }
        if (c.x >= cursor.x && c.x < right) {
          right = c.x;
          hitR = true;
        }
      }
      if (cursor.x >= c.x && cursor.x <= c.x + c.w) {
        if (c.y + c.h <= cursor.y && c.y + c.h > top) {
          top = c.y + c.h;
          hitT = true;
        }
        if (c.y >= cursor.y && c.y < bottom) {
          bottom = c.y;
          hitB = true;
        }
      }
    }
    if (hitL || hitR || hitT || hitB) {
      spaceRect = {
        x: left,
        y: top,
        w: Math.max(0, right - left),
        h: Math.max(0, bottom - top),
      };
      if (hitL && ghost.x > left) {
        const len = Math.round(ghost.x - left);
        if (len > 4)
          gaps.push({
            axis: "x",
            x: left,
            y: ghost.y + ghost.h / 2,
            length: len,
            label: `${len}`,
          });
      }
      if (hitR && right > ghost.x + ghost.w) {
        const len = Math.round(right - (ghost.x + ghost.w));
        if (len > 4)
          gaps.push({
            axis: "x",
            x: ghost.x + ghost.w,
            y: ghost.y + ghost.h / 2,
            length: len,
            label: `${len}`,
          });
      }
      if (hitT && ghost.y > top) {
        const len = Math.round(ghost.y - top);
        if (len > 4)
          gaps.push({
            axis: "y",
            x: ghost.x + ghost.w / 2,
            y: top,
            length: len,
            label: `${len}`,
          });
      }
      if (hitB && bottom > ghost.y + ghost.h) {
        const len = Math.round(bottom - (ghost.y + ghost.h));
        if (len > 4)
          gaps.push({
            axis: "y",
            x: ghost.x + ghost.w / 2,
            y: ghost.y + ghost.h,
            length: len,
            label: `${len}`,
          });
      }
    }
    for (let i = objects.length - 1; i >= 0; i--) {
      const obj = objects[i];
      const b = getObjectBounds(obj);
      if (pointInRect(cursor.x, cursor.y, b)) {
        hoveredBox = b;
        hoveredLabel = `${obj.kind} · ${Math.round(b.w)}×${Math.round(b.h)}`;
        break;
      }
    }
  }

  return { ghost, spaceRect, hoveredBox, hoveredLabel, guides, gaps };
}
