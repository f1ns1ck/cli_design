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
    { left: number; top: number; width: number; height: number } | undefined;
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

export function fit(boards: Rect[], width: number, height: number) {
  const view = fitAll(
    boards,
    { width: Math.max(1, width - 42), height: Math.max(1, height - 118) },
    0,
  );
  const center = screenToWorld(view, (width - 42) / 2, (height - 118) / 2);
  const x = width / 2,
    y = (height - 38) / 2;
  // Reduce magnification before clamping: a tiny distant selection must stay in view.
  const zoom = Math.max(
    0.05,
    Math.min(
      view.zoom,
      (100000 + Math.sign(center.x) * x) / Math.abs(center.x),
      (100000 + Math.sign(center.y) * y) / Math.abs(center.y),
    ),
  );
  return bounded({ zoom, x: x - center.x * zoom, y: y - center.y * zoom });
}

export function visibleArea(
  view: Viewport,
  width: number,
  height: number,
): Rect {
  return {
    ...screenToWorld(view, 0, 0),
    w: width / view.zoom,
    h: height / view.zoom,
  };
}

// The overview must cover the whole workspace even below the camera's 5% limit.
export function overviewTransform(
  items: Rect[],
  area: Rect,
  width: number,
  height: number,
): Viewport {
  let left = area.x,
    top = area.y,
    right = left + area.w,
    bottom = top + area.h;
  for (const item of items) {
    left = Math.min(left, item.x);
    top = Math.min(top, item.y);
    right = Math.max(right, item.x + item.w);
    bottom = Math.max(bottom, item.y + item.h);
  }
  const zoom = Math.min(
    Math.max(1, width - 20) / Math.max(1, right - left),
    Math.max(1, height - 20) / Math.max(1, bottom - top),
  );
  return {
    zoom,
    x: (width - (left + right) * zoom) / 2,
    y: (height - (top + bottom) * zoom) / 2,
  };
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
    a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y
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

interface DragGeometry {
  bounds: Rect;
  handle?: string;
  min: Point;
  max: Point;
  integer?: boolean;
}

// A group has one outline and one legal translation. Only stored coordinates
// (both endpoints for segments, top left for boxes) have workspace limits.
export function moveGeometry(
  boards: readonly Rect[],
  objects: readonly CanvasObject[],
): DragGeometry {
  const boxes = [...boards, ...objects.map(getObjectBounds)];
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  const segments = objects.filter(isSegmentObject);
  return {
    bounds: { x, y, w: right - x, h: bottom - y },
    min: { x: -100000 - x, y: -100000 - y },
    max: {
      x: 100000 - Math.max(...boxes.map((b) => b.x), ...segments.map((s) => Math.max(s.x1, s.x2))),
      y: 100000 - Math.max(...boxes.map((b) => b.y), ...segments.map((s) => Math.max(s.y1, s.y2))),
    },
  };
}

export function resizeGeometry(
  item: Layout["boards"][number] | CanvasObject,
  handle: string,
): DragGeometry {
  if (!("kind" in item)) {
    return {
      bounds: item, handle, integer: true,
      min: { x: 300 - item.w, y: 240 - item.h },
      max: { x: 2560 - item.w, y: 2400 - item.h },
    };
  }
  if (isSegmentObject(item)) {
    const x = handle === "p1" ? item.x1 : item.x2;
    const y = handle === "p1" ? item.y1 : item.y2;
    return {
      bounds: { x, y, w: 0, h: 0 },
      min: { x: -100000 - x, y: -100000 - y },
      max: { x: 100000 - x, y: 100000 - y },
    };
  }
  const west = handle.includes("w"), north = handle.includes("n");
  return {
    bounds: item, handle,
    min: {
      x: west ? Math.max(item.w - 20000, -100000 - item.x) : 20 - item.w,
      y: north ? Math.max(item.h - 20000, -100000 - item.y) : 20 - item.h,
    },
    max: {
      x: west ? Math.min(item.w - 20, 100000 - item.x) : 20000 - item.w,
      y: north ? Math.min(item.h - 20, 100000 - item.y) : 20000 - item.h,
    },
  };
}

// Always work from pointer-down geometry, so leaving the snap radius or
// holding Alt immediately restores the pointer's uncorrected displacement.
export function snapDrag(
  geometry: DragGeometry,
  targets: readonly Rect[],
  delta: Point,
  zoom: number,
  bypass = false,
) {
  const { bounds, handle, min, max, integer } = geometry;
  const radius = 6 / zoom;
  const guides: GuideLine[] = [];
  const offset = { x: 0, y: 0 };
  for (const axis of ["x", "y"] as const) {
    const horizontal = axis === "x";
    const size = horizontal ? "w" : "h";
    const near = handle?.includes(horizontal ? "w" : "n");
    const far = handle?.includes(horizontal ? "e" : "s");
    if (handle && !near && !far) continue;
    const raw = delta[axis];
    offset[axis] = Math.max(min[axis], Math.min(max[axis], Math.round(raw)));
    if (bypass) continue;
    const anchors = near ? [0] : far ? [1] : [0, 0.5, 1];
    let best = Infinity;
    let match: number | undefined;
    for (const target of targets) {
      for (const anchor of anchors) {
        const from = bounds[axis] + bounds[size] * anchor;
        for (const factor of [0, 0.5, 1]) {
          const pos = target[axis] + target[size] * factor;
          const d = pos - from;
          const distance = Math.abs(d - raw);
          if (distance > radius || distance >= best || d < min[axis] || d > max[axis]) continue;
          if (integer && Math.abs(d - Math.round(d)) * zoom > 0.5) continue;
          best = distance;
          match = pos;
          offset[axis] = integer ? Math.round(d) : d;
        }
      }
    }
    if (match !== undefined) guides.push({ axis, pos: match, start: 0, end: 0 });
  }

  // Span the final geometry and every neighbor sharing the winning anchor.
  for (const g of guides) {
    const horizontal = g.axis === "x";
    const other = horizontal ? "y" : "x";
    const size = horizontal ? "w" : "h";
    const span = horizontal ? "h" : "w";
    g.start = bounds[other] + (handle?.includes(horizontal ? "s" : "e") ? 0 : offset[other]);
    g.end = bounds[other] + bounds[span] + (handle?.includes(horizontal ? "n" : "w") ? 0 : offset[other]);
    for (const t of targets) {
      if ([0, 0.5, 1].some((k) => t[g.axis] + t[size] * k === g.pos)) {
        g.start = Math.min(g.start, t[other]);
        g.end = Math.max(g.end, t[other] + t[span]);
      }
    }
    g.start -= 8 / zoom;
    g.end += 8 / zoom;
  }
  return { ...offset, guides };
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
      x1: obj.x1 + dx,
      y1: obj.y1 + dy,
      x2: obj.x2 + dx,
      y2: obj.y2 + dy,
    };
  }
  return {
    ...obj,
    x: obj.x + dx,
    y: obj.y + dy,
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
          x1: origin.x1 + dx,
          y1: origin.y1 + dy,
        }
      : {
          ...origin,
          x2: origin.x2 + dx,
          y2: origin.y2 + dy,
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
  return { ...origin, x, y, w, h };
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

  const ghostXs = [
    rawGhost.x,
    rawGhost.x + rawGhost.w / 2,
    rawGhost.x + rawGhost.w,
  ];
  const ghostYs = [
    rawGhost.y,
    rawGhost.y + rawGhost.h / 2,
    rawGhost.y + rawGhost.h,
  ];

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

  const boardUnderCursor = boards.find((b) =>
    pointInRect(cursor.x, cursor.y, b),
  );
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
    const obstacles = candidates.filter(
      (c) => !pointInRect(cursor.x, cursor.y, c),
    );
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
