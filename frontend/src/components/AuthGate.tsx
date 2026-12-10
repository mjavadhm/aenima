import { type FormEvent, useEffect, useRef, useState } from "react";
import App from "../App";
import { fetchSession, lockWorkspace, SESSION_EXPIRED_EVENT, unlockWorkspace } from "../lib/api";

export function AuthGate() {
  const [expiresAt, setExpiresAt] = useState<number | null>();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSession(controller.signal).then(({ expires_in }) => {
      if (!controller.signal.aborted) {
        setExpiresAt(expires_in === null ? null : Date.now() + expires_in * 1000);
      }
    }).catch((err: Error) => {
      if (!controller.signal.aborted) {
        setError(err.message);
        setExpiresAt(null);
      }
    });
    const clearSession = () => {
      controller.abort();
      setExpiresAt(null);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, clearSession);
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("aenima:auth");
      channel.current.addEventListener("message", clearSession);
    }
    return () => {
      controller.abort();
      window.removeEventListener(SESSION_EXPIRED_EVENT, clearSession);
      channel.current?.close();
      channel.current = null;
    };
  }, []);

  useEffect(() => {
    if (expiresAt == null) return;
    const delay = Math.max(0, expiresAt - Date.now());
    const timeout = window.setTimeout(() => setExpiresAt(null), delay);
    return () => window.clearTimeout(timeout);
  }, [expiresAt]);

  async function handleUnlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const session = await unlockWorkspace(password);
      setExpiresAt(Date.now() + session.expires_in * 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "ورود انجام نشد.");
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  async function handleLock() {
    setBusy(true);
    setError(null);
    try {
      await lockWorkspace();
      setExpiresAt(null);
      channel.current?.postMessage("locked");
    } catch (err) {
      setError(err instanceof Error ? err.message : "قفل کردن انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  if (expiresAt != null) {
    return (
      <>
        {error && <div className="system-toast system-toast-error" role="alert">{error}</div>}
        <App onLock={() => void handleLock()} locking={busy} />
      </>
    );
  }

  return (
    <main className="auth-screen" dir="rtl">
      <section className="auth-card" aria-labelledby="auth-title">
        <h1 className="wordmark-title" id="auth-title" lang="en" dir="ltr">Ænima</h1>
        {expiresAt === undefined ? (
          <p role="status">در حال بررسی ورود…</p>
        ) : (
          <form onSubmit={handleUnlock}>
            <label className="field-block">
              <span className="field-label">رمز ورود</span>
              <input
                type="password"
                className="text-input"
                autoComplete="current-password"
                dir="ltr"
                required
                maxLength={256}
                readOnly={busy}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {error && <p className="system-toast-error" role="alert">{error}</p>}
            <button type="submit" className="primary-btn" disabled={busy}>
              {busy ? "در حال ورود…" : "ورود"}
            </button>
          </form>
        )}
      </section>
    </main>
  );
}
