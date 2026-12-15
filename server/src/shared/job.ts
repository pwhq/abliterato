import { z } from "zod";

export const JobStateSchema = z.enum(["queued", "running", "done", "failed", "cancelled"]);
export type JobState = z.infer<typeof JobStateSchema>;

export const JobPhaseSchema = z.enum(["queued", "starting", "waiting_for_engine", "loading", "generating", "finished"]);
export type JobPhase = z.infer<typeof JobPhaseSchema>;

export const JobImageSchema = z.object({
  name: z.string().describe("File name inside the run folder."),
  path: z.string().describe("Absolute path on the computer running the engine."),
  w: z.int().nullable(),
  h: z.int().nullable(),
  url: z.string().describe("REST path to fetch the PNG (add ?w= for a smaller preview)."),
  resource: z.string().describe("MCP resource URI for the PNG."),
});
export type JobImage = z.infer<typeof JobImageSchema>;

export const JobProgressSchema = z.object({
  done: z.int().describe("Images finished so far."),
  total: z.int().describe("Images expected."),
  eta: z.string().nullable().describe("Engine estimate for the rest of the run, as printed (e.g. 1m20s)."),
  phase: JobPhaseSchema,
  step: z.object({ k: z.int(), n: z.int() }).nullable().describe("Denoising step of the current image, when visible."),
  text: z.string().nullable().describe("The engine's last progress line."),
});

export const JobSchema = z.object({
  id: z.string(),
  kind: z.enum(["generate", "edit"]),
  state: JobStateSchema,
  created: z.iso.datetime(),
  started: z.iso.datetime().nullable(),
  finished: z.iso.datetime().nullable(),
  run_id: z.string().describe("The run folder name under outputs/; use it with get_run and get_image."),
  run_dir: z.string(),
  queue_position: z.int().nullable().describe("0 = running next; null once started."),
  expected: z.int().describe("Images this job should produce."),
  progress: JobProgressSchema,
  images: z.array(JobImageSchema),
  errors: z.array(z.string()),
  failures: z.array(z.object({ source: z.string().nullable(), error: z.string() })),
  exit: z.object({ code: z.int().nullable(), signal: z.string().nullable() }).nullable(),
  timed_out: z.boolean().optional().describe("Set when a wait ended before the job did; the job keeps running."),
});
export type Job = z.infer<typeof JobSchema>;

export const JobListSchema = z.object({ items: z.array(JobSchema) });

export const JobWaitQuerySchema = z.object({
  wait: z.coerce.number().int().min(0).max(120).default(0),
});

export type JobEvent =
  | { type: "snapshot"; job: Job }
  | { type: "phase"; phase: JobPhase }
  | { type: "plan"; total: number; batch: number }
  | { type: "step"; k: number; n: number }
  | { type: "progress"; done: number; total: number; eta: string | null; failed: boolean; text: string }
  | { type: "image"; image: JobImage }
  | { type: "skip"; name: string }
  | { type: "error"; line: string }
  | { type: "log"; line: string }
  | { type: "end"; job: Job };
