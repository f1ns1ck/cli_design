import { readFile } from "node:fs/promises";
import { it, expect } from "vitest";
import {
  computeFrameGuides,
  constrainSquareDrag,
  fit,
  FRAME_GHOST_H,
  FRAME_GHOST_W,
  hitTestObjects,
  marqueeHits,
  moveObject,
  place,
  resizeObject,
  screenToWorld,
  snapAnglePoint,
  zoomAt,
} from "../packages/canvas-core";
import { startLayout, layout, type CanvasObject } from "../packages/contracts";
it("anchors cursor at negative coordinates", () => {
  const v = { x: 170, y: 210, zoom: 0.35 },
    p = screenToWorld(v, 33, 69);
  const q = screenToWorld(zoomAt(v, 33, 69, 2), 33, 69);
  expect(p.x).toBeLessThan(0);
  expect(q.x).toBeCloseTo(p.x);
  expect(q.y).toBeCloseTo(p.y);
});
it("fits two frames and keeps toolbar accessible", () => {
  for (const b of startLayout.boards) {
    const v = fit(startLayout.boards, 670, 550);
    expect(b.x * v.zoom + v.x).toBeGreaterThan(0);
    expect((b.x + b.w) * v.zoom + v.x).toBeLessThan(670);
    expect((b.y + b.h) * v.zoom + v.y).toBeLessThan(490);
  }
});
it("places dashboard outside manually changed bounds", () => {
  const boards = structuredClone(startLayout.boards);
  boards[0].x = 1100;
  boards[1].y = -112;
  expect(place(boards)).toMatchObject({ x: 2180, y: -112 });
});
it("rejects invalid frame sizes, zoom and unexpected frames", () => {
  expect(
    layout.safeParse({ ...startLayout, camera: { x: 1, y: 0, zoom: 0 } })
      .success,
  ).toBe(false);
  expect(
    layout.safeParse({
      boards: [startLayout.boards[0], startLayout.boards[0]],
      camera: null,
    }).success,
  ).toBe(false);
  expect(
    layout.safeParse({
      boards: [{ ...startLayout.boards[0], w: 9999 }, startLayout.boards[1]],
      camera: null,
    }).success,
  ).toBe(false);
});

it("marquee-selects boards and drawn shapes, moves and resizes objects", () => {
  const objs: CanvasObject[] = [
    { id: "r1", kind: "rect", x: 50, y: 50, w: 120, h: 80 },
    { id: "a1", kind: "arrow", x1: 200, y1: 100, x2: 320, y2: 180 },
    {
      id: "s1",
      kind: "section",
      x: 1400,
      y: 100,
      w: 300,
      h: 200,
      label: "Sec",
    },
  ];
  const hits = marqueeHits(startLayout.boards, objs, {
    x: 0,
    y: 0,
    w: 350,
    h: 350,
  });
  expect(hits.boardIds).toEqual(["home"]);
  expect(hits.objectIds).toEqual(["r1", "a1"]);
  expect(hitTestObjects(objs, 260, 140, 1)?.id).toBe("a1");
  expect(hitTestObjects(objs, 1550, 200, 1)).toBeNull();
  expect(hitTestObjects(objs, 1402, 180, 1)?.id).toBe("s1");

  expect(moveObject(objs[1], 10, -20)).toMatchObject({
    x1: 210,
    y1: 80,
    x2: 330,
    y2: 160,
  });
  expect(resizeObject(objs[0], "se", 30, 40)).toMatchObject({ w: 150, h: 120 });
  expect(constrainSquareDrag(10, 10, 80, 40)).toEqual({
    x: 10,
    y: 10,
    w: 70,
    h: 70,
  });
  expect(Math.abs(snapAnglePoint(0, 0, 100, 8).y)).toBeLessThan(0.01);
});

it("computes translucent frame cursor ghost, empty-space bounds, and artboard probe guides", () => {
  const overlay = computeFrameGuides({
    cursor: { x: 1020, y: 200 },
    boards: startLayout.boards,
    objects: [],
    zoom: 1,
  });
  expect(overlay.ghost).toEqual({
    x: 1020 - FRAME_GHOST_W / 2,
    y: 200 - FRAME_GHOST_H / 2,
    w: FRAME_GHOST_W,
    h: FRAME_GHOST_H,
  });
  expect(overlay.spaceRect).toMatchObject({ x: 960, w: 120 });

  const inside = computeFrameGuides({
    cursor: { x: 300, y: 200 },
    boards: startLayout.boards,
    objects: [],
    zoom: 1,
    probe: {
      boardId: "home",
      element: {
        tag: "section",
        rect: { left: 40, top: 60, width: 500, height: 300 },
      },
      spaceRect: { left: 180, top: 120, width: 220, height: 140 },
      guides: [],
    },
  });
  expect(inside.spaceRect).toEqual({ x: 180, y: 120, w: 220, h: 140 });
  expect(inside.hoveredLabel).toBe("<section> · 500×300");
});

it("ships shapes menu, Ask composer, and preview host permissions properly", async () => {
  const appHtml = await readFile("plugin/dist/app.html", "utf8");
  expect(appHtml).toContain('data-shape="rect"');
  expect(appHtml).toContain('data-shape="circle"');
  expect(appHtml).toContain('data-shape="arrow"');
  expect(appHtml).toContain('data-shape="section"');
  expect(appHtml).toContain('id="ask-composer"');
  expect(appHtml).not.toContain("allow-same-origin");

  const previewCjs = await readFile("plugin/dist/preview.cjs", "utf8");
  expect(previewCjs.includes('sandbox="allow-scripts"')).toBe(true);
  expect(previewCjs.includes("allow-scripts allow-same-origin")).toBe(false);
});
