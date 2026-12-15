import { z } from "zod";

export const ENGINE_MEMORY_NOTE = "The loaded model holds about 25-40 GB of unified memory; unload to free it.";
export const ENGINE_IDLE_MINUTES = 15;

export const EngineStatusSchema = z.object({
  running: z.boolean().describe("A daemon process is listening on the unix socket."),
  busy: z.boolean().describe("The daemon is serving another request right now."),
  loaded: z.boolean().describe("Weights are in memory (the first generation loads them, about 10-15 s)."),
  pid: z.int().nullable(),
  version: z.string().nullable().describe("Engine code version the daemon runs."),
  current_version: z.string().nullable().describe("Engine code version on disk."),
  stale: z.boolean().describe("The daemon runs older code; the next run restarts it automatically."),
  restarted: z.boolean().describe("A stale daemon was restarted by this status check."),
  socket: z.string(),
  idle_timeout_min: z.int(),
  memory_note: z.string(),
});
export type EngineStatus = z.infer<typeof EngineStatusSchema>;

export const EngineUnloadInputSchema = z.object({
  force: z.boolean().default(false).describe("Unload even while a job is running (the job will fail)."),
});
