import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { getSessionCookie } from "better-auth/cookies";
import { getMigrations } from "better-auth/db/migration";
import { magicLink } from "better-auth/plugins/magic-link";
import { Pool } from "pg";
import { canonicalOrigin, isLoopbackHost, readEnv, type Env } from "./env";

type SendLink = (message: { email: string; url: string }) => Promise<void>;
const cookiePrefix = "abliterato";

function mailer(env: Env): SendLink {
  return async ({ email, url }) => {
    if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
      throw new Error("Email delivery is not configured.");
    }
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(12_000),
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [email],
        subject: "Sign in to Abliterato",
        text: `Open this link to get your Abliterato download link:\n\n${url}\n\nThis link expires in 10 minutes.`,
      }),
    });
    if (!response.ok) {
      throw new Error("Could not send the sign-in email.");
    }
  };
}

function accountDatabase(env: Env): Database | Pool {
  const url = env.DOWNLOAD_DATABASE_URL;
  if (url && /^postgres(?:ql)?:\/\//.test(url)) {
    return new Pool({ connectionString: url, max: 3, connectionTimeoutMillis: 5000 });
  }
  if (env.SITE_ENV) {
    throw new Error("Hosted accounts require a persistent PostgreSQL database.");
  }
  const filename =
    url === "sqlite://:memory:"
      ? ":memory:"
      : url
        ? fileURLToPath(url.replace(/^sqlite:/, "file:"))
        : path.resolve(import.meta.dir, "../.data/downloads.sqlite");
  if (filename !== ":memory:") {
    mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  }
  const db = new Database(filename, { create: true });
  db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
  return db;
}

// Better Auth derives the typed magic-link and provider endpoints from the exact plugin list.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export async function createDownloadAuth(
  origin: string,
  env: Env,
  database: Pool | Database,
  sendLink: SendLink = mailer(env),
) {
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) {
    throw new Error("Set a strong BETTER_AUTH_SECRET.");
  }
  const socialProviders: BetterAuthOptions["socialProviders"] = {};
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    socialProviders.google = {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      prompt: "select_account",
    };
  }
  if (env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) {
    socialProviders.discord = {
      clientId: env.DISCORD_CLIENT_ID,
      clientSecret: env.DISCORD_CLIENT_SECRET,
      prompt: "consent",
    };
  }
  const emailLink = (purpose: "login" | "register"): ReturnType<typeof magicLink> =>
    magicLink({
      sendMagicLink: sendLink,
      expiresIn: 600,
      disableSignUp: purpose === "login",
      // A login link and a registration link have different authority, even though they share a database.
      storeToken: {
        type: "custom-hasher",
        hash: async (token) => createHash("sha256").update(`${purpose}:${token}`).digest("hex"),
      },
    });
  const options = {
    appName: "Abliterato",
    baseURL: origin,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    database,
    socialProviders,
    trustedOrigins: [origin],
    telemetry: { enabled: false },
    advanced: {
      cookiePrefix,
      useSecureCookies: origin.startsWith("https:"),
      ipAddress: { ipAddressHeaders: [] },
    },
    user: { modelName: "abliterato_user" },
    account: { modelName: "abliterato_account", encryptOAuthTokens: true, accountLinking: { trustedProviders: [] } },
    session: { modelName: "abliterato_session", expiresIn: 60 * 60 * 24 * 7 },
    verification: { modelName: "abliterato_verification" },
    rateLimit: { enabled: true, storage: "database", modelName: "abliterato_auth_rate_limit" },
    plugins: [emailLink("login")],
    onAPIError: { errorURL: `${origin}/sign-in` },
  } satisfies BetterAuthOptions;

  const migrate = async (): Promise<void> => {
    const migrations = await getMigrations(options);
    await migrations.runMigrations();
  };
  if (database instanceof Pool) {
    const connection = await database.connect();
    try {
      // Keep the lock pinned even when the hosted database uses transaction pooling.
      await connection.query("BEGIN");
      try {
        await connection.query("SELECT pg_advisory_xact_lock(hashtext('abliterato-auth-schema'))");
        await migrate();
        await connection.query("COMMIT");
      } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
      }
    } finally {
      connection.release();
    }
  } else {
    database.exec("BEGIN IMMEDIATE");
    try {
      await migrate();
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    login: betterAuth(options),
    registration: betterAuth({
      ...options,
      basePath: "/api/register",
      plugins: [emailLink("register")],
      onAPIError: { errorURL: `${origin}/register` },
    }),
  };
}

type DownloadAuth = Awaited<ReturnType<typeof createDownloadAuth>>;
const instances = new Map<string, Promise<DownloadAuth>>();
function authFor(request: Request): Promise<DownloadAuth> {
  const env = readEnv();
  const url = new URL(request.url);
  const origin =
    env.BETTER_AUTH_URL ??
    canonicalOrigin(env) ??
    (!env.SITE_ENV && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ? url.origin : undefined);
  if (!origin || url.origin !== origin || (url.protocol !== "https:" && !isLoopbackHost(url.hostname))) {
    throw new Error("Unknown sign-in origin.");
  }
  let instance = instances.get(origin);
  if (!instance) {
    const db = accountDatabase(env);
    instance = createDownloadAuth(origin, env, db).catch(async (error) => {
      instances.delete(origin);
      if (db instanceof Pool) {
        await db.end();
      } else {
        db.close();
      }
      throw error;
    });
    instances.set(origin, instance);
  }
  return instance;
}

const authPaths = new Set([
  "/get-session",
  "/sign-in/magic-link",
  "/magic-link/verify",
  "/sign-in/social",
  "/callback/google",
  "/callback/discord",
  "/sign-out",
  "/error",
]);
export async function accountEndpoint(request: Request): Promise<Response> {
  const pathname = new URL(request.url).pathname;
  const registering = pathname.startsWith("/api/register/");
  const endpoint = pathname.slice((registering ? "/api/register" : "/api/auth").length);
  if (registering ? !["/sign-in/magic-link", "/magic-link/verify"].includes(endpoint) : !authPaths.has(endpoint)) {
    return new Response(null, { status: 404 });
  }
  try {
    const auth = await authFor(request);
    const result = await (registering ? auth.registration : auth.login).handler(request);
    result.headers.set("Cache-Control", "private, no-store");
    result.headers.set("Referrer-Policy", "no-referrer");
    return result;
  } catch {
    return Response.json(
      { message: "Sign-in is temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export type CheckSession = (request: Request) => Promise<boolean>;
export async function hasDownloadSession(request: Request): Promise<boolean> {
  if (!getSessionCookie(request, { cookiePrefix })) {
    return false;
  }
  const auth = await authFor(request);
  const session = await auth.login.api.getSession({ headers: request.headers });
  return session?.user.emailVerified === true;
}

/** A redirect is deliberately not an attachment. HEAD, range requests and scripts pass the same gate. */
export async function requireDownloadSession(
  request: Request,
  check: CheckSession = hasDownloadSession,
): Promise<Response | null> {
  const headers = { "Cache-Control": "private, no-store", Vary: "Cookie", "Referrer-Policy": "no-referrer" };
  try {
    if (await check(request)) {
      return null;
    }
  } catch {
    return new Response("Sign-in is temporarily unavailable.", { status: 503, headers });
  }
  const next = new URL(request.url).pathname;
  const location = `/sign-in?${new URLSearchParams({ next })}`;
  if (!request.headers.get("accept")?.includes("text/html")) {
    return Response.json({ error: "Sign in to download Abliterato.", signIn: location }, { status: 401, headers });
  }
  return new Response(null, { status: 303, headers: { ...headers, Location: location } });
}
