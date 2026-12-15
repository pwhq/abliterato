/**
 * The engine reports progress as text on stderr. These are the same patterns the desktop app uses
 * (app/src/main.js parseLine), kept in one place so both front ends read the CLI the same way.
 */
export type ProgressEvent =
  | { type: "log"; line: string }
  | { type: "phase"; phase: "generating" }
  | { type: "plan"; total: number; batch: number }
  | { type: "step"; k: number; n: number }
  | { type: "progress"; done: number; total: number; eta: string | null; failed: boolean; text: string }
  | { type: "skip"; name: string }
  | { type: "error"; line: string };

const TQDM = /^\s*\d+%\|.*\|\s*(\d+)\/(\d+) \[/;
const PROGRESS = /^\[(\d+)\/(\d+)\]\s*(.*)$/;
const PLAN = /^batch: (\d+) edit\(s\), (?:(\d+) pass\(es\) of up to (\d+)|one at a time)/;
const SKIP = /^skipping (.+?): unreadable/;

/** Lines that are only the live tqdm counter; kept out of log tails. */
export function isNoise(line: string): boolean {
  return /it\/s\]|s\/it\]/.test(line);
}

export function parseLine(raw: string): ProgressEvent[] {
  const line = raw.trim();
  if (!line) {
    return [];
  }
  const events: ProgressEvent[] = [{ type: "log", line }];
  let m: RegExpExecArray | null;
  if (/^loaded model in/.test(line)) {
    events.push({ type: "phase", phase: "generating" });
  } else if ((m = PLAN.exec(line))) {
    events.push({ type: "plan", total: Number(m[1]), batch: m[3] ? Number(m[3]) : 1 });
  } else if ((m = TQDM.exec(line))) {
    events.push({ type: "step", k: Number(m[1]), n: Number(m[2]) });
  } else if ((m = PROGRESS.exec(line))) {
    const text = m[3] ?? "";
    const eta = /ETA ((?:\d+m)?\d+s)/.exec(text);
    events.push({
      type: "progress",
      done: Number(m[1]),
      total: Number(m[2]),
      eta: eta ? (eta[1] ?? null) : null,
      failed: /FAILED/.test(text),
      text,
    });
  } else if ((m = SKIP.exec(line))) {
    events.push({ type: "error", line }, { type: "skip", name: m[1] ?? "" });
  } else {
    if (/FAILED/.test(line) && !/^FAILED\s/.test(line)) {
      events.push({ type: "error", line });
    }
    if (/^(error|usage):/i.test(line) || /^Traceback/.test(line)) {
      events.push({ type: "error", line });
    }
  }
  return events;
}

/** Splits chunked output on \r and \n (tqdm redraws with \r) and keeps the unfinished tail. */
export class LineSplitter {
  private tail = "";

  push(chunk: string): string[] {
    this.tail += chunk;
    const parts = this.tail.split(/[\r\n]/);
    this.tail = parts.pop() ?? "";
    return parts.filter((p) => p.trim());
  }

  flush(): string | null {
    const rest = this.tail.trim();
    this.tail = "";
    return rest || null;
  }
}
