import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createDownloadAuth } from "../lib/auth";

test("email links register once, resume the selected download, sign in again and revoke on sign-out", async () => {
  const db = new Database(":memory:");
  const origin = "http://localhost:4317";
  const next = "/sign-in?next=%2Flocal-downloads%2FAbliterato-2.0.0-linux-x64.tar.gz";
  const inbox: string[] = [];
  try {
    const auth = await createDownloadAuth(
      origin,
      {
        BETTER_AUTH_SECRET: "test-only-abliterato-identity-fixture-1234567890",
        GOOGLE_CLIENT_ID: "test",
        GOOGLE_CLIENT_SECRET: "fixture",
        DISCORD_CLIENT_ID: "test",
        DISCORD_CLIENT_SECRET: "fixture",
      },
      db,
      async ({ url }) => {
        inbox.push(url);
      },
    );
    const post = (path: string, body: Record<string, unknown>, cookie = "", register = false) =>
      (register ? auth.registration : auth.login).handler(
        new Request(`${origin}/api/${register ? "register" : "auth"}/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie },
          body: JSON.stringify(body),
        }),
      );
    const begin = async (register: boolean) => {
      const service = register ? auth.registration : auth.login;
      expect(
        (
          await post(
            "sign-in/magic-link",
            {
              email: "person@example.test",
              callbackURL: next,
              errorCallbackURL: "/sign-in",
            },
            "",
            register,
          )
        ).status,
      ).toBe(200);
      const link = inbox.pop()!;
      expect(
        db
          .query("SELECT identifier FROM abliterato_verification")
          .all()
          .map((row) => JSON.stringify(row))
          .join(""),
      ).not.toContain(new URL(link).searchParams.get("token")!);
      const checked = await service.handler(new Request(link));
      expect(checked.headers.get("location")).toBe(origin + next);
      const cookie = checked.headers
        .getSetCookie()
        .map((s) => s.split(";")[0])
        .join("; ");
      const session = await auth.login.api.getSession({ headers: new Headers({ cookie }) });
      expect(session?.user.emailVerified).toBe(true);
      expect((await service.handler(new Request(link))).headers.get("location")).toContain("error=");
      return { cookie, id: session!.user.id };
    };
    expect((await post("sign-in/magic-link", { email: "new@example.test", callbackURL: next })).status).toBe(200);
    const unknown = inbox.pop()!;
    expect((await auth.login.handler(new Request(unknown))).headers.get("location")).toContain(
      "new_user_signup_disabled",
    );
    expect(db.query("SELECT id FROM abliterato_user").all()).toHaveLength(0);
    const first = await begin(true);
    expect((await post("sign-out", {}, first.cookie)).ok).toBe(true);
    expect(await auth.login.api.getSession({ headers: new Headers({ cookie: first.cookie }) })).toBeNull();
    expect((await begin(false)).id).toBe(first.id);
    for (const [provider, host] of [
      ["google", "accounts.google.com"],
      ["discord", "discord.com"],
    ]) {
      const start = await post("sign-in/social", { provider, callbackURL: next, disableRedirect: true });
      const target = new URL((await start.json()).url);
      expect(target.hostname).toBe(host!);
      expect(target.searchParams.get("redirect_uri")).toBe(`${origin}/api/auth/callback/${provider}`);
      expect(target.searchParams.get("state")).toBeTruthy();
      expect(target.searchParams.get("scope")).not.toMatch(/bot|repo|guilds/);
    }
  } finally {
    db.close();
  }
});
