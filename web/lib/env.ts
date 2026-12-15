export interface Env {
  readonly PORT?: number;
  readonly SITE_URL?: string;
  readonly SEO_NOINDEX?: string;
  readonly SITE_ENV?: string;
  readonly DEV_HMR?: string;
  readonly DOWNLOAD_DATABASE_URL?: string;
  readonly BETTER_AUTH_URL?: string;
  readonly BETTER_AUTH_SECRET?: string;
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
  readonly DISCORD_CLIENT_ID?: string;
  readonly DISCORD_CLIENT_SECRET?: string;
  readonly RESEND_API_KEY?: string;
  readonly EMAIL_FROM?: string;
}

export type EnvSource = Record<string, string | undefined>;

/** The only reader of process.env on the server side. */
export function readEnv(source: EnvSource = process.env): Env {
  const port = source.PORT ? Number(source.PORT) : undefined;
  return {
    PORT: port !== undefined && Number.isInteger(port) && port >= 0 && port <= 65535 ? port : undefined,
    SITE_URL: source.SITE_URL?.trim() || undefined,
    SEO_NOINDEX: source.SEO_NOINDEX,
    SITE_ENV: source.SITE_ENV,
    DEV_HMR: source.DEV_HMR,
    DOWNLOAD_DATABASE_URL: source.DOWNLOAD_DATABASE_URL,
    BETTER_AUTH_URL: source.BETTER_AUTH_URL,
    BETTER_AUTH_SECRET: source.BETTER_AUTH_SECRET,
    GOOGLE_CLIENT_ID: source.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: source.GOOGLE_CLIENT_SECRET,
    DISCORD_CLIENT_ID: source.DISCORD_CLIENT_ID,
    DISCORD_CLIENT_SECRET: source.DISCORD_CLIENT_SECRET,
    RESEND_API_KEY: source.RESEND_API_KEY,
    EMAIL_FROM: source.EMAIL_FROM,
  };
}

/** No deployment origin or credentials are inferred from the request. */
export function canonicalOrigin(env: Env): string | undefined {
  return env.SITE_URL;
}

export function isPreviewDeployment(env: Env): boolean {
  return env.SITE_ENV === "preview";
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1" || hostname.endsWith(".localhost");
}
