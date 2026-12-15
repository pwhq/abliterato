import { SQL } from "bun";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { readEnv } from "./env";
import { historicalDownloads } from "../src/shared/archives";

/** A single aggregate row. An archive request never writes any client or network identifiers. */
export class DownloadCounter {
  private initialized?: Promise<void>;

  constructor(private readonly db: SQL) {}

  private ready(): Promise<void> {
    this.initialized ??= this.db
      .begin(async (tx) => {
        if (this.db.options.adapter === "sqlite") {
          await tx`PRAGMA busy_timeout = 5000`;
        } else {
          // Serialize schema creation on independent PostgreSQL cold starts, before the table exists.
          await tx`SELECT pg_advisory_xact_lock(hashtext('abliterato_downloads'))`;
        }
        await tx`CREATE TABLE IF NOT EXISTS abliterato_downloads (
          id INTEGER PRIMARY KEY CHECK (id = 1), total BIGINT NOT NULL CHECK (total >= 0)
        )`;
        await tx`INSERT INTO abliterato_downloads (id, total) VALUES (1, ${historicalDownloads})
               ON CONFLICT (id) DO NOTHING`;
      })
      .catch((error) => {
        this.initialized = undefined;
        throw error;
      });
    return this.initialized;
  }

  async total(): Promise<number> {
    await this.ready();
    const [row] = await this.db`SELECT total FROM abliterato_downloads WHERE id = 1`;
    return Number(row.total);
  }

  async increment(): Promise<void> {
    await this.ready();
    await this.db`UPDATE abliterato_downloads SET total = total + 1 WHERE id = 1`;
  }
}

let counter: DownloadCounter | undefined;
function siteCounter(): DownloadCounter {
  if (!counter) {
    const env = readEnv();
    let url = env.DOWNLOAD_DATABASE_URL;
    if (env.SITE_ENV && !/^postgres(?:ql)?:\/\//.test(url ?? "")) {
      throw new Error("Hosted download counts require a persistent PostgreSQL database.");
    }
    if (!url) {
      const directory = path.resolve(import.meta.dir, "../.data");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      url = `sqlite://${path.join(directory, "downloads.sqlite")}`;
    }
    counter = new DownloadCounter(new SQL(url, { max: 1, connectionTimeout: 3 }));
  }
  return counter;
}

export async function downloadCountResponse(request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const headers = { "Cache-Control": "no-store", "Content-Type": "application/json" };
  try {
    const total = await siteCounter().total();
    return new Response(request.method === "HEAD" ? null : JSON.stringify({ total }), { headers });
  } catch {
    console.error("The download database is unavailable.");
    return new Response(null, { status: 503, headers });
  }
}

export async function recordDownload(request: Request, store?: DownloadCounter): Promise<void> {
  const headers = request.headers;
  const range = headers.get("range");
  if (
    request.method !== "GET" ||
    (range !== null && range !== "bytes=0-") ||
    headers.has("if-none-match") ||
    headers.has("if-modified-since") ||
    /prefetch/i.test(`${headers.get("purpose")} ${headers.get("sec-purpose")}`)
  ) {
    return;
  }
  try {
    await (store ?? siteCounter()).increment();
  } catch {
    // An accounting outage must not interrupt a file transfer.
    console.error("Could not record the download in the database.");
  }
}
