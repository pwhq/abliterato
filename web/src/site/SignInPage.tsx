import { useEffect, useRef, useState, type FormEvent } from "react";
import { downloadChoices } from "./release";
import { Layout } from "../components/Layout";
import { MascotWallpaper } from "../components/MascotWallpaper";

const providers = { google: "Google", discord: "Discord" } as const;
type Method = keyof typeof providers | "email";

function nextArchive(): string {
  const value = new URLSearchParams(location.search).get("next") ?? "";
  return /^\/(?:local-downloads|downloads)\/Abliterato-\d+\.\d+\.\d+-(?:windows-x64\.(?:exe|zip)|linux-x64\.(?:deb|tar\.gz)|macos-arm64\.dmg)$/.test(
    value,
  )
    ? value
    : downloadChoices;
}

export function SignInPage({ register = false }: { register?: boolean }): React.JSX.Element {
  const [email, setEmail] = useState("");
  const [account, setAccount] = useState("");
  const [next, setNext] = useState(downloadChoices);
  const [busy, setBusy] = useState<Method | "sign-out" | null>(null);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const message = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    setNext(nextArchive());
    const reason = new URLSearchParams(location.search).get("error");
    if (reason) {
      setError(
        ["new_user_signup_disabled", "signup_disabled", "signup disabled"].includes(reason)
          ? "No account yet. Choose Register."
          : "Sign-in expired or canceled. Try again.",
      );
    }
    const controller = new AbortController();
    void fetch("/api/auth/get-session", { signal: controller.signal, cache: "no-store" })
      .then(async (r) => {
        if (r.ok) {
          const session = await r.json();
          if (!controller.signal.aborted && session?.user) {
            if (session.user.emailVerified) {
              setAccount(session.user.email);
            } else {
              setEmail(session.user.email);
              setError("Use an email link to verify this address before downloading.");
            }
          }
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (sent) {
      message.current?.focus();
    }
  }, [sent]);

  async function signIn(method: Method) {
    if (busy) {
      return;
    }
    setBusy(method);
    setError("");
    try {
      const emailLink = method === "email";
      const callbackURL = `/sign-in?${new URLSearchParams({ next })}`;
      const errorCallbackURL = `${register ? "/register" : "/sign-in"}?${new URLSearchParams({ next })}`;
      const base = register && emailLink ? "/api/register" : "/api/auth";
      const response = await fetch(`${base}/sign-in/${emailLink ? "magic-link" : "social"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(emailLink ? { email: email.trim() } : { provider: method, disableRedirect: true }),
          callbackURL,
          errorCallbackURL,
        }),
      });
      if (response.status === 429) {
        setError("Too many attempts. Please try again in a minute.");
        return;
      }
      if (!response.ok) {
        throw new Error();
      }
      if (emailLink) {
        setSent(true);
      } else {
        const { url } = await response.json();
        if (!url) {
          throw new Error();
        }
        window.location.assign(url);
      }
    } catch {
      setError(
        method === "email"
          ? "Couldn’t send the link. Try again."
          : `${providers[method]} unavailable. Try another method.`,
      );
    } finally {
      setBusy(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void signIn("email");
  }

  async function signOut() {
    setBusy("sign-out");
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) {
        throw new Error();
      }
      setAccount("");
      setSent(false);
      setError("");
    } catch {
      setError("Could not sign out. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Layout>
      <div className="account-backdrop mascot-backdrop">
        <MascotWallpaper scale={0.4} />
        <section className="account-page" aria-labelledby="account-title" data-reveal="lead">
          <img src="/icon-192.png" alt="" width={48} height={48} className="mb-5 size-12" />
          {account ? (
            <>
              <h1 id="account-title">Your download link</h1>
              <p>{account}</p>
              <a className="control control-primary account-submit" href={next}>
                {next === downloadChoices ? "Choose a Download" : "Download Abliterato"}
              </a>
              <button className="account-link" onClick={signOut} disabled={!!busy}>
                Sign Out
              </button>
            </>
          ) : sent ? (
            <>
              <h1 id="account-title" ref={message} tabIndex={-1}>
                Check your email
              </h1>
              <p>
                Open the link sent to <strong>{email.trim()}</strong>. It’s good for 10 minutes.
              </p>
              <button
                className="account-link"
                onClick={() => {
                  setSent(false);
                  setError("");
                }}
              >
                Use Another Method
              </button>
            </>
          ) : (
            <>
              <h1 id="account-title">{register ? "Create an account" : "Sign in to download"}</h1>
              <p>
                {register
                  ? "Register for Abliterato to get your download link."
                  : "Signing in or registering verifies your account. We do not track how you use the app."}
              </p>
              <a
                className="account-switch"
                href={`${register ? "/sign-in" : "/register"}?${new URLSearchParams({ next })}`}
              >
                {register ? "Already registered? Sign in" : "New to Abliterato? Register"}
              </a>
              <form
                method="post"
                action={`/api/${register ? "register" : "auth"}/sign-in/magic-link`}
                onSubmit={submit}
              >
                <input type="hidden" name="callbackURL" value="/sign-in" />
                <label htmlFor="account-email">Email address</label>
                <input
                  id="account-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  required
                  maxLength={254}
                  disabled={!!busy}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <button type="submit" className="control control-primary" disabled={!!busy}>
                  <img src="/auth-icons/email.svg" width={18} height={18} alt="" />
                  {busy === "email" ? "Sending…" : register ? "Email Me a Registration Link" : "Email Me a Link"}
                </button>
              </form>
              <div className="account-separator">or</div>
              <div className="account-providers">
                {(Object.keys(providers) as (keyof typeof providers)[]).map((id) => (
                  <button type="button" key={id} className="control" disabled={!!busy} onClick={() => void signIn(id)}>
                    <img src={`/auth-icons/${id}.svg`} width={18} height={18} alt="" />
                    {busy === id ? "Connecting…" : `${register ? "Register" : "Sign In"} with ${providers[id]}`}
                  </button>
                ))}
              </div>
            </>
          )}
          {error && (
            <p className="account-error" role="alert">
              {error}
            </p>
          )}
          {!account && (
            <p className="account-policies">
              By signing in/registering you agree to the <a href="/privacy">Privacy Policy</a> and{" "}
              <a href="/terms">Terms</a>.
            </p>
          )}
        </section>
      </div>
    </Layout>
  );
}
