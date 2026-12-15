import { z } from "zod";

export const RunImageSchema = z.object({
  name: z.string(),
  path: z.string(),
  w: z.int().nullable(),
  h: z.int().nullable(),
  seed: z.int().nullable(),
  source: z.string().nullable().describe("For edits, the image that was edited."),
  seconds: z.number().nullable(),
  url: z.string(),
  resource: z.string(),
});
export type RunImage = z.infer<typeof RunImageSchema>;

export const RunFailureSchema = z.object({ source: z.string().nullable(), error: z.string() });

export const RunSchema = z.object({
  id: z.string(),
  dir: z.string(),
  created: z.string(),
  kind: z.enum(["generate", "edit"]),
  prompt: z.string(),
  settings: z.record(z.string(), z.unknown()),
  seeds: z.array(z.int()),
  sources: z.array(z.string()),
  reference_images: z.array(z.string()),
  images: z.array(RunImageSchema),
  failures: z.array(RunFailureSchema),
  timings: z.record(z.string(), z.unknown()),
  deleted: z.array(z.string()).describe("Images the desktop app moved to the Trash."),
  has_meta: z.boolean().describe("False when run.json is missing (a run in progress or an old folder)."),
});
export type Run = z.infer<typeof RunSchema>;

export const ListRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z.string().optional().describe("Return runs older than this run id."),
});
export type ListRunsQuery = z.infer<typeof ListRunsQuerySchema>;

export const RunListSchema = z.object({ items: z.array(RunSchema), next: z.string().nullable() });
