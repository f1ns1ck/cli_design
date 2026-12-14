import { expect, it } from "vitest";
import {
  moveGeometry,
  moveObject,
  resizeGeometry,
  resizeObject,
  snapDrag,
} from "../packages/canvas-core";
import type { CanvasObject } from "../packages/contracts";

const board = { id: "home", x: 0, y: 0, w: 300, h: 240 };
const box: CanvasObject = {
  id: "note", kind: "rect", x: 380, y: 50, w: 100, h: 80,
};
const arrow: CanvasObject = {
  id: "arrow", kind: "arrow", x1: 90, y1: 20, x2: -10, y2: 80,
};

it.each([0.05, 0.5, 1, 2, 8])("uses six screen pixels at zoom %s", (zoom) => {
  const group = moveGeometry([{ ...board, w: 1200 }], []);
  const target = { x: 1700, y: 1000, w: 1000, h: 200 };
  const at = (distance: number) => snapDrag(
    group, [target], { x: 500 - distance / zoom, y: 0 }, zoom,
  );
  expect(at(6).x).toBe(500);
  expect(at(6).guides).toEqual([
    { axis: "x", pos: 1700, start: -8 / zoom, end: 1200 + 8 / zoom },
  ]);
  expect(at(6.1).guides).toEqual([]);
});

it("snaps the mixed group outline independently on each axis without distorting a reversed arrow", () => {
  const group = moveGeometry([board], [box, arrow]);
  expect(group.bounds).toEqual({ x: -10, y: 0, w: 490, h: 240 });
  const targets = [
    { x: 280, y: -200, w: 100, h: 60 },
    { x: 340, y: -500, w: 80, h: 80 },
    { x: 1000, y: 300, w: 100, h: 30 },
    { x: 340, y: 350, w: 80, h: 60 },
  ];
  const pointer = { x: 103, y: 63 };
  const { x, y, guides } = snapDrag(group, targets, pointer, 1);
  expect({ x, y }).toEqual({ x: 105, y: 60 });
  expect(guides).toEqual([
    { axis: "x", pos: 340, start: -508, end: 418 },
    { axis: "y", pos: 300, start: 87, end: 1108 },
  ]);
  expect(moveObject(arrow, x, y)).toMatchObject({ x1: 195, y1: 80, x2: 95, y2: 140 });
  expect(moveObject(box, x, y)).toMatchObject({ x: 485, y: 110 });
  expect(snapDrag(group, targets, pointer, 1, true)).toEqual({ ...pointer, guides: [] });
});

it("preserves fractional center matches and the group spacing at the workspace boundary", () => {
  const line = { ...arrow, x1: 99997, x2: 99975 };
  const group = moveGeometry([board], [line]);
  const target = { x: 100003, y: 121.5, w: 50, h: 90 };
  const result = snapDrag(group, [target], { x: 6, y: 4 }, 1);
  expect(result).toMatchObject({ x: 3, y: 1.5, guides: [{ axis: "y", pos: 121.5 }] });
  expect(moveObject(line, result.x, result.y)).toMatchObject({ x1: 100000, y1: 21.5 });
});

it("resizes from a northwest handle while preserving the opposite corner", () => {
  const geometry = resizeGeometry(box, "nw");
  const result = snapDrag(geometry, [board], { x: -75, y: -54 }, 1);
  expect(resizeObject(box, "nw", result.x, result.y)).toMatchObject({
    x: 300, y: 0, w: 180, h: 130,
  });
  expect(result.guides).toHaveLength(2);
  const tooSmall = snapDrag(geometry, [{ x: 464, y: 115, w: 50, h: 80 }], { x: 84, y: 65 }, 1);
  expect(tooSmall).toEqual({ x: 80, y: 60, guides: [] });
});

it("uses only the active line endpoint even when it crosses the other endpoint", () => {
  const result = snapDrag(resizeGeometry(arrow, "p1"), [board], { x: -91, y: 97 }, 1);
  expect(resizeObject(arrow, "p1", result.x, result.y)).toMatchObject({
    x1: 0, y1: 120, x2: -10, y2: 80,
  });
  expect(result.guides).toHaveLength(2);
});

it("keeps artboard dimensions legal and hides impossible alignments", () => {
  const geometry = resizeGeometry(board, "se");
  const target = { x: 2564, y: 235, w: 100, h: 90 };
  expect(snapDrag(geometry, [target], { x: 2263, y: -4 }, 1)).toEqual({
    x: 2260, y: 0, guides: [],
  });
  const result = snapDrag(geometry, [box], { x: 77, y: 30 }, 1);
  expect(result).toMatchObject({ x: 80, y: 30, guides: [{ axis: "x", pos: 380 }] });
});

it("ignores inactive axes and fixed edges on single-axis page resize", () => {
  const geometry = { ...resizeGeometry(board, "e"), min: { x: -299, y: -239 } };
  const neighbor = { x: 0, y: 240, w: 400, h: 200 };
  expect(snapDrag(geometry, [neighbor], { x: 3, y: 0 }, 1)).toEqual({
    x: 3, y: 0, guides: [],
  });
  expect(snapDrag(geometry, [neighbor], { x: 96, y: 5 }, 1)).toMatchObject({
    x: 100, y: 0, guides: [{ axis: "x", pos: 400 }],
  });
});
