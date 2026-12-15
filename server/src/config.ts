export interface Config {
  port: number;
  bind: string;
  token: string | null;
  allowedHosts: string[];
}

export const DEFAULT_PORT = 4848;
export const DEFAULT_BIND = "127.0.0.1";

export function isLoopback(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "");
  return bare === "localhost" || bare === "::1" || /^127\.\d+\.\d+\.\d+$/.test(bare);
}

/** ABLITERATO_PORT, ABLITERATO_BIND, ABLITERATO_TOKEN, ABLITERATO_ALLOWED_HOSTS (comma separated). */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.ABLITERATO_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`ABLITERATO_PORT must be a port number, got ${env.ABLITERATO_PORT}`);
  }
  const bind = (env.ABLITERATO_BIND ?? DEFAULT_BIND).trim();
  const token = env.ABLITERATO_TOKEN?.trim() || null;
  if (!isLoopback(bind) && !token) {
    throw new Error(
      `ABLITERATO_BIND=${bind} is not loopback; set ABLITERATO_TOKEN so the server is not open to everyone on the network.`,
    );
  }
  const allowedHosts = (env.ABLITERATO_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  return { port, bind, token, allowedHosts };
}
