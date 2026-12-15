import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { planEdit } from "./edit-plan.ts";
import type { Home } from "./home.ts";
import { isNoise } from "./progress.ts";
import { newRunDir } from "./run-dir.ts";
import { CLI_PATH, spawnRun, type RunHandle } from "./runner.ts";
import type { EditInput, GenerateInput, JobKind } from "../shared/inputs.ts";
import { cliArgsFor } from "../shared/inputs.ts";
import type { Job, JobEvent, JobImage, JobPhase, JobState } from "../shared/job.ts";
import { RESOURCE_SCHEME } from "../shared/mcp-tools.ts";
import { fail, succeed, type DomainResult } from "../shared/result.ts";

export interface JobQueueOptions {
  home: Home;
  /** The executable (and leading args) to run; defaults to the home's `abimg` wrapper. */
  command?: string[];
  /** Whether the daemon is serving someone else right now (sets the waiting_for_engine phase). */
  engineBusy?: () => Promise<boolean>;
  now?: () => Date;
  /** Finished jobs kept in memory. */
  keep?: number;
  /** Finished jobs older than this are dropped. */
  keepMs?: number;
}

type Listener = (event: JobEvent, seq: number) => void;

interface JobRecord {
  id: string;
  kind: JobKind;
  input: GenerateInput | EditInput;
  args: string[];
  state: JobState;
  created: Date;
  started: Date | null;
  finished: Date | null;
  runDir: string;
  runId: string;
  expected: number;
  done: number;
  total: number;
  eta: string | null;
  phase: JobPhase;
  step: { k: number; n: number } | null;
  text: string | null;
  images: JobImage[];
  errors: string[];
  failures: { source: string | null; error: string }[];
  exit: { code: number | null; signal: string | null } | null;
  cancelled: boolean;
  handle: RunHandle | null;
  listeners: Set<Listener>;
  events: { seq: number; event: JobEvent }[];
  seq: number;
  tail: string[];
}

const EVENT_RING = 500;
const TAIL_LINES = 80;

export function imageUrl(runId: string, name: string): string {
  return `/v1/runs/${encodeURIComponent(runId)}/images/${encodeURIComponent(name)}`;
}

export function imageResource(runId: string, name: string): string {
  return `${RESOURCE_SCHEME}://runs/${encodeURIComponent(runId)}/${encodeURIComponent(name)}`;
}

/** One engine process at a time: jobs run first in, first out, and events fan out to SSE and MCP waiters. */
export class JobQueue {
  private readonly jobs = new Map<string, JobRecord>();
  private readonly order: string[] = [];
  private running: JobRecord | null = null;
  private stopping = false;
  private readonly options: Required<Pick<JobQueueOptions, "command" | "engineBusy" | "now" | "keep" | "keepMs">> &
    JobQueueOptions;

  constructor(options: JobQueueOptions) {
    this.options = {
      ...options,
      command: options.command ?? [options.home.cli],
      engineBusy: options.engineBusy ?? (async () => false),
      now: options.now ?? (() => new Date()),
      keep: options.keep ?? 200,
      keepMs: options.keepMs ?? 24 * 60 * 60 * 1000,
    };
  }

  get active(): Job | null {
    return this.running ? this.toJob(this.running) : null;
  }

  isRunning(): boolean {
    return this.running !== null;
  }

  submit(kind: JobKind, input: GenerateInput | EditInput): DomainResult<Job> {
    if (this.stopping) {
      return fail(503, "The server is shutting down.");
    }
    let each = false;
    let expected = input.count;
    if (kind === "edit") {
      const plan = planEdit(input as EditInput);
      if (!plan.success) {
        return plan;
      }
      each = plan.data.each;
      expected = plan.data.expected;
    }
    const args = cliArgsFor(kind, input, { each });
    let runDir: string;
    try {
      runDir = newRunDir(this.options.home.outputs, this.options.now());
    } catch (error) {
      return fail(503, `Could not create a run folder: ${(error as Error).message}`);
    }
    const record: JobRecord = {
      id: randomUUID(),
      kind,
      input,
      args,
      state: "queued",
      created: this.options.now(),
      started: null,
      finished: null,
      runDir,
      runId: path.basename(runDir),
      expected,
      done: 0,
      total: expected,
      eta: null,
      phase: "queued",
      step: null,
      text: null,
      images: [],
      errors: [],
      failures: [],
      exit: null,
      cancelled: false,
      handle: null,
      listeners: new Set(),
      events: [],
      seq: 0,
      tail: [],
    };
    this.jobs.set(record.id, record);
    this.order.push(record.id);
    this.evict();
    // Start on the next tick so the caller sees the job as queued (202) before the engine is spawned.
    setTimeout(() => this.runNext().catch(() => {}), 0);
    return succeed(this.toJob(record));
  }

  get(id: string): Job | null {
    const record = this.jobs.get(id);
    return record ? this.toJob(record) : null;
  }

  list(): Job[] {
    return this.order.map((id) => this.jobs.get(id)).filter((r): r is JobRecord => !!r).map((r) => this.toJob(r));
  }

  /** The active job and the most recent ten others, newest first. */
  recent(limit = 10): Job[] {
    const all = this.list().reverse();
    const active = all.filter((j) => j.state === "queued" || j.state === "running");
    const rest = all.filter((j) => j.state !== "queued" && j.state !== "running").slice(0, limit);
    return [...active, ...rest];
  }

  cancel(id: string): DomainResult<Job> {
    const record = this.jobs.get(id);
    if (!record) {
      return fail(404, "No such job.");
    }
    if (record.state === "queued") {
      record.cancelled = true;
      this.finish(record, "cancelled", null);
      return succeed(this.toJob(record));
    }
    if (record.state === "running") {
      record.cancelled = true;
      record.handle?.cancel();
      return succeed(this.toJob(record));
    }
    return fail(409, `The job already ${record.state === "done" ? "finished" : record.state}.`);
  }

  /** Listen to a job's events; `afterSeq` replays buffered events after that sequence number first. */
  subscribe(id: string, listener: Listener, afterSeq?: number): () => void {
    const record = this.jobs.get(id);
    if (!record) {
      return () => {};
    }
    if (afterSeq !== undefined) {
      for (const { seq, event } of record.events) {
        if (seq > afterSeq) {
          listener(event, seq);
        }
      }
    }
    if (record.state === "done" || record.state === "failed" || record.state === "cancelled") {
      if (afterSeq === undefined) {
        listener({ type: "end", job: this.toJob(record) }, record.seq);
      }
      return () => {};
    }
    record.listeners.add(listener);
    return () => record.listeners.delete(listener);
  }

  /** Resolves with the job when it ends, when `until` says so, on abort, or when the timeout passes. */
  wait(id: string, options: { timeoutMs: number; signal?: AbortSignal; until?: (job: Job) => boolean }): Promise<Job> {
    const record = this.jobs.get(id);
    if (!record) {
      return Promise.reject(new Error("No such job."));
    }
    const settled = (): boolean =>
      record.state === "done" || record.state === "failed" || record.state === "cancelled";
    if (settled() || options.until?.(this.toJob(record)) || options.timeoutMs <= 0) {
      return Promise.resolve(this.toJob(record));
    }
    return new Promise((resolve) => {
      let unsubscribe = (): void => {};
      const finish = (): void => {
        clearTimeout(timer);
        unsubscribe();
        options.signal?.removeEventListener("abort", finish);
        resolve(this.toJob(record));
      };
      const timer = setTimeout(finish, options.timeoutMs);
      options.signal?.addEventListener("abort", finish, { once: true });
      unsubscribe = this.subscribe(id, (event) => {
        if (event.type === "end" || (options.until && options.until(this.toJob(record)))) {
          finish();
        }
      });
    });
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    for (const id of this.order) {
      const record = this.jobs.get(id);
      if (record?.state === "queued") {
        record.cancelled = true;
        this.finish(record, "cancelled", null);
      }
    }
    if (this.running) {
      this.running.cancelled = true;
      this.running.handle?.cancel();
      await this.running.handle?.done;
    }
  }

  private emit(record: JobRecord, event: JobEvent): void {
    record.seq += 1;
    record.events.push({ seq: record.seq, event });
    if (record.events.length > EVENT_RING) {
      record.events.shift();
    }
    for (const listener of record.listeners) {
      try {
        listener(event, record.seq);
      } catch {}
    }
  }

  private async runNext(): Promise<void> {
    if (this.running || this.stopping) {
      return;
    }
    const next = this.order.map((id) => this.jobs.get(id)).find((r) => r?.state === "queued");
    if (!next) {
      return;
    }
    this.running = next;
    next.state = "running";
    next.started = this.options.now();
    next.phase = "starting";
    this.emit(next, { type: "phase", phase: "starting" });
    try {
      if (await this.options.engineBusy()) {
        next.phase = "waiting_for_engine";
        this.emit(next, { type: "phase", phase: "waiting_for_engine" });
      }
      // Cancellation may arrive while probing the daemon, before there is a process to signal.
      if (next.cancelled) {
        this.finish(next, "cancelled", null);
        return;
      }
      const home = this.options.home;
      const handle = spawnRun({
        command: this.options.command,
        args: next.args,
        prompt: next.input.prompt,
        runDir: next.runDir,
        cwd: home.home,
        env: {
          ...(process.env as Record<string, string>),
          PATH: CLI_PATH,
          PYTHONUNBUFFERED: "1",
          ABIMG_HOME: home.home,
        },
        onEvent: (event) => this.onRunnerEvent(next, event),
      });
      next.handle = handle;
      const exit = await handle.done;
      await this.readRunJson(next);
      const state: JobState = next.cancelled
        ? "cancelled"
        : exit.code === 0 || next.images.length > 0
          ? "done"
          : "failed";
      if (state === "failed" && !next.errors.length) {
        next.errors.push(next.failures[0] ? next.failures[0].error : "error: no images were produced");
      }
      this.finish(next, state, exit);
    } catch (error) {
      next.errors.push(`error: could not start the engine: ${(error as Error).message}`);
      this.finish(next, next.cancelled ? "cancelled" : "failed", { code: null, signal: null });
    } finally {
      this.running = null;
      this.runNext().catch(() => {});
    }
  }

  private onRunnerEvent(record: JobRecord, event: Parameters<Parameters<typeof spawnRun>[0]["onEvent"]>[0]): void {
    switch (event.type) {
      case "log":
        if (!isNoise(event.line)) {
          record.tail.push(event.line);
          if (record.tail.length > TAIL_LINES) {
            record.tail.shift();
          }
        }
        this.emit(record, { type: "log", line: event.line });
        return;
      case "phase":
        record.phase = "generating";
        this.emit(record, { type: "phase", phase: "generating" });
        return;
      case "plan":
        record.total = event.total * record.input.count;
        this.emit(record, { type: "plan", total: event.total, batch: event.batch });
        return;
      case "step":
        record.step = { k: event.k, n: event.n };
        if (record.phase !== "generating") {
          record.phase = "generating";
          this.emit(record, { type: "phase", phase: "generating" });
        }
        this.emit(record, { type: "step", k: event.k, n: event.n });
        return;
      case "progress":
        record.done = event.done;
        record.total = event.total;
        record.eta = event.eta;
        record.text = event.text;
        record.step = null;
        if (record.phase !== "generating") {
          record.phase = "generating";
          this.emit(record, { type: "phase", phase: "generating" });
        }
        this.emit(record, {
          type: "progress",
          done: event.done,
          total: event.total,
          eta: event.eta,
          failed: event.failed,
          text: event.text,
        });
        return;
      case "image": {
        const image: JobImage = {
          name: event.name,
          path: event.path,
          w: event.w,
          h: event.h,
          url: imageUrl(record.runId, event.name),
          resource: imageResource(record.runId, event.name),
        };
        record.images.push(image);
        this.emit(record, { type: "image", image });
        return;
      }
      case "skip":
        this.emit(record, { type: "skip", name: event.name });
        return;
      case "error":
        record.errors.push(event.line);
        this.emit(record, { type: "error", line: event.line });
        return;
      case "spawn-error":
        record.errors.push(`error: could not start the engine: ${event.message}`);
        this.emit(record, { type: "error", line: record.errors[record.errors.length - 1] ?? "" });
        return;
    }
  }

  private async readRunJson(record: JobRecord): Promise<void> {
    try {
      const meta = JSON.parse(await readFile(path.join(record.runDir, "run.json"), "utf8")) as {
        failures?: { source?: string | null; out?: string; error?: string }[];
      };
      record.failures = (meta.failures ?? []).map((f) => ({
        source: f.source ?? f.out ?? null,
        error: String(f.error ?? "unknown error"),
      }));
    } catch {}
  }

  private finish(record: JobRecord, state: JobState, exit: JobRecord["exit"]): void {
    record.state = state;
    record.finished = this.options.now();
    record.phase = "finished";
    record.exit = exit;
    record.handle = null;
    record.step = null;
    this.emit(record, { type: "end", job: this.toJob(record) });
    record.listeners.clear();
  }

  private evict(): void {
    const now = this.options.now().getTime();
    const finished = this.order.filter((id) => {
      const r = this.jobs.get(id);
      return r && (r.state === "done" || r.state === "failed" || r.state === "cancelled");
    });
    const drop = new Set<string>();
    const overflow = finished.length - this.options.keep;
    for (const [index, id] of finished.entries()) {
      const r = this.jobs.get(id);
      if (!r) {
        continue;
      }
      if (index < overflow || (r.finished && now - r.finished.getTime() > this.options.keepMs)) {
        drop.add(id);
      }
    }
    for (const id of drop) {
      this.jobs.delete(id);
      const at = this.order.indexOf(id);
      if (at >= 0) {
        this.order.splice(at, 1);
      }
    }
  }

  private queuePosition(record: JobRecord): number | null {
    if (record.state !== "queued") {
      return null;
    }
    return this.order.filter((id) => this.jobs.get(id)?.state === "queued").indexOf(record.id);
  }

  private toJob(record: JobRecord): Job {
    return {
      id: record.id,
      kind: record.kind,
      state: record.state,
      created: record.created.toISOString(),
      started: record.started?.toISOString() ?? null,
      finished: record.finished?.toISOString() ?? null,
      run_id: record.runId,
      run_dir: record.runDir,
      queue_position: this.queuePosition(record),
      expected: record.expected,
      progress: {
        done: record.done,
        total: record.total,
        eta: record.eta,
        phase: record.phase,
        step: record.step,
        text: record.text,
      },
      images: [...record.images],
      errors: [...record.errors],
      failures: [...record.failures],
      exit: record.exit,
    };
  }
}
