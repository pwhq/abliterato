/**
 * The domain operations REST and MCP share: one function per capability, validated with the shared schemas.
 */
import type { z } from "zod";
import type { Services } from "../services.ts";
import { preview, type Preview } from "./images.ts";
import { getRun as readRun, imagePath, listRuns as readRuns } from "./runs.ts";
import type { EngineStatus } from "../shared/engine.ts";
import { EditInputSchema, GenerateInputSchema, type JobKind } from "../shared/inputs.ts";
import type { Job } from "../shared/job.ts";
import { fail, succeed, type DomainResult, type FieldErrors } from "../shared/result.ts";
import type { ListRunsQuery, Run } from "../shared/run.ts";

export function fieldErrors(error: z.ZodError): FieldErrors {
  const fields: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.map(String).join(".") : "_";
    if (!(key in fields)) {
      fields[key] = issue.message;
    }
  }
  return fields;
}

export function validate<S extends z.ZodType>(schema: S, input: unknown): DomainResult<z.infer<S>> {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    return succeed(parsed.data);
  }
  return fail(400, "Some fields are invalid.", fieldErrors(parsed.error));
}

export function submitJob(services: Services, kind: JobKind, raw: unknown): DomainResult<Job> {
  const valid = validate(kind === "edit" ? EditInputSchema : GenerateInputSchema, raw);
  if (!valid.success) {
    return valid;
  }
  return services.jobs.submit(kind, valid.data);
}

export function getJob(services: Services, id: string): DomainResult<Job> {
  const job = services.jobs.get(id);
  return job ? succeed(job) : fail(404, "No such job.");
}

export async function waitJob(
  services: Services,
  id: string,
  options: { timeoutMs: number; signal?: AbortSignal; until?: (job: Job) => boolean },
): Promise<DomainResult<Job>> {
  if (!services.jobs.get(id)) {
    return fail(404, "No such job.");
  }
  const job = await services.jobs.wait(id, options);
  const settled = job.state === "done" || job.state === "failed" || job.state === "cancelled";
  return succeed(settled || (options.until && options.until(job)) ? job : { ...job, timed_out: true });
}

export function cancelJob(services: Services, id: string): DomainResult<Job> {
  return services.jobs.cancel(id);
}

export function listRuns(services: Services, query: ListRunsQuery): Promise<{ items: Run[]; next: string | null }> {
  return readRuns(services.home.outputs, query);
}

export function getRun(services: Services, id: string): Promise<DomainResult<Run>> {
  return readRun(services.home.outputs, id);
}

export async function getImage(
  services: Services,
  runId: string,
  file: string,
  options: { max: number; format: "jpeg" | "png" },
): Promise<DomainResult<Preview & { source: string }>> {
  const source = await imagePath(services.home.outputs, runId, file);
  if (!source.success) {
    return source;
  }
  const made = await preview(source.data, { ...options, cacheDir: services.home.tmp, runId });
  return made.success ? succeed({ ...made.data, source: source.data }) : made;
}

export function engineStatus(services: Services): Promise<EngineStatus> {
  return services.engine.status();
}

export function engineLoad(services: Services): Promise<DomainResult<EngineStatus>> {
  return services.engine.load();
}

export function engineUnload(services: Services, force: boolean): Promise<DomainResult<EngineStatus>> {
  return services.engine.unload(force);
}
