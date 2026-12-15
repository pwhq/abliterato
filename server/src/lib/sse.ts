export interface SseOptions {
  /** Sent first as the `snapshot` event. */
  snapshot: unknown;
  /** Subscribe to events after `afterSeq`; returns the unsubscribe function. */
  subscribe: (listener: (event: { type: string }, seq: number) => void, afterSeq?: number) => () => void;
  lastEventId?: number;
  signal?: AbortSignal;
  keepAliveMs?: number;
}

const encoder = new TextEncoder();

function frame(id: number | null, type: string, data: unknown): Uint8Array {
  return encoder.encode(`${id === null ? "" : `id: ${id}\n`}event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** A text/event-stream response: snapshot, then every event with its sequence id, `end` closes the stream. */
export function sseResponse(options: SseOptions): Response {
  let unsubscribe = (): void => {};
  let timer: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const close = (): void => {
        if (!open) {
          return;
        }
        open = false;
        unsubscribe();
        if (timer) {
          clearInterval(timer);
        }
        try {
          controller.close();
        } catch {}
      };
      const write = (bytes: Uint8Array): void => {
        if (!open) {
          return;
        }
        try {
          controller.enqueue(bytes);
        } catch {
          close();
        }
      };
      write(frame(null, "snapshot", options.snapshot));
      unsubscribe = options.subscribe((event, seq) => {
        write(frame(seq, event.type, event));
        if (event.type === "end") {
          close();
        }
      }, options.lastEventId);
      timer = setInterval(() => write(encoder.encode(": keepalive\n\n")), options.keepAliveMs ?? 15_000);
      options.signal?.addEventListener("abort", close, { once: true });
    },
    cancel() {
      unsubscribe();
      if (timer) {
        clearInterval(timer);
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}
