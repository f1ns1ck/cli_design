import { z } from "zod";

// Shared by storage and the loopback transport. Measured as UTF-8 bytes.
export const MAX_PROJECT_BYTES = 4 * 1024 * 1024;
export const uri = "ui://design-canvas/app.html";
export const brief = z.strictObject({
  prompt: z.string().trim().min(1).max(180),
  style: z.enum(["tech", "minimal"]),
  theme: z.enum(["dark", "light"]),
  variants: z.int().min(1).max(4),
});
export const revision = z.number().int().min(0).safe();
const coordinate = z.number().min(-100000).max(100000);
export const identifier = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const entry = z
  .string()
  .regex(
    /^src\/(?:sets\/[a-z][a-z0-9-]{0,39}\/)?pages\/[A-Za-z][A-Za-z0-9_-]{0,60}\.tsx$/,
  );
export const board = z.strictObject({
  id: identifier,
  name: z.string().trim().min(1).max(64).optional(),
  entry: entry.optional(),
  background: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
  x: coordinate,
  y: coordinate,
  w: z.number().int().min(300).max(2560),
  h: z.number().int().min(240).max(2400),
});

const boxAnnotation = z.strictObject({
  id: z.string().min(1).max(64),
  kind: z.enum(["frame", "section", "rect", "circle", "grid", "text"]),
  x: coordinate,
  y: coordinate,
  w: z.number().min(1).max(20000),
  h: z.number().min(1).max(20000),
  label: z.string().max(120).optional(),
  text: z.string().max(4000).optional(),
});

const segmentAnnotation = z.strictObject({
  id: z.string().min(1).max(64),
  kind: z.enum(["line", "arrow"]),
  x1: coordinate,
  y1: coordinate,
  x2: coordinate,
  y2: coordinate,
});

export const canvasObject = z.union([boxAnnotation, segmentAnnotation]);
export type CanvasObject = z.infer<typeof canvasObject>;
export type BoxAnnotation = z.infer<typeof boxAnnotation>;
export type SegmentAnnotation = z.infer<typeof segmentAnnotation>;

export const layout = z.strictObject({
  boards: z
    .array(board)
    .max(40)
    .refine((items) => new Set(items.map((i) => i.id)).size === items.length),
  camera: z
    .strictObject({
      x: coordinate,
      y: coordinate,
      zoom: z.number().min(0.05).max(8),
    })
    .nullable(),
  annotations: z.array(canvasObject).max(200).optional(),
});
export type Layout = z.infer<typeof layout>;
export const startLayout: Layout = {
  boards: [
    { id: "home", x: 0, y: 0, w: 960, h: 640 },
    { id: "pricing", x: 1080, y: 0, w: 390, h: 760 },
  ],
  camera: null,
};
export const projectName = z.string().trim().min(1).max(64);
export const project = z.strictObject({
  schemaVersion: z.literal(1),
  id: identifier,
  name: projectName.optional(),
  revision,
  brief,
  layout: layout.default(startLayout),
});
export type Project = z.infer<typeof project>;
export type ProjectSummary = Pick<Project, "id" | "brief" | "revision"> & {
  name: string;
  boardCount: number;
  boards: Layout["boards"];
};
export const initial: Project = {
  schemaVersion: 1,
  id: "nexus",
  revision: 0,
  layout: startLayout,
  brief: {
    prompt: "Nexus — платформа управления ИИ",
    style: "tech",
    theme: "dark",
    variants: 1,
  },
};
