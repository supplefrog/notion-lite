import { useEffect, useState, type FormEvent } from "react";
import type { AppMode, AuthStatusResponse } from "../../shared/types";
import { api, ApiError } from "../lib/api";
import { Icon } from "./Icons";

export function LockScreen({ status, onUnlock, notice }: {
  status?: AuthStatusResponse; onUnlock: (mode: AppMode) => void; notice?: string;
}) {
  const [passphrase, setPassphrase] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [retryUntil, setRetryUntil] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [configured, setConfigured] = useState(true);

  useEffect(() => {
    if (!retryUntil) return;
    const update = () => {
      const seconds = Math.max(0, Math.ceil((retryUntil - Date.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) setRetryUntil(0);
    };
    const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [retryUntil]);

  async function unlock(event: FormEvent) {
    event.preventDefault();
    if (submitting || remaining || !passphrase) return;
    setSubmitting(true);
    setError("");
    try {
      const { mode } = await api.login({ passphrase });
      setPassphrase("");
      onUnlock(mode);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 429) {
        const seconds = Math.max(1, cause.retryAfterSeconds ?? 30);
        setRemaining(seconds);
        setRetryUntil(Date.now() + seconds * 1000);
        setError("Too many attempts.");
      } else if (cause instanceof ApiError && cause.status === 401) {
        setError("That passphrase didn’t match.");
      } else if (cause instanceof ApiError && cause.status === 503) {
        setConfigured(false);
        setError("The workspace is unavailable because server configuration is incomplete.");
      } else {
        setError("Couldn’t reach the workspace. Check your connection and try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  const enabled = configured && status?.configured !== false;
  const message = remaining ? `Too many attempts. Try again in ${remaining}s.` : error || notice;
  return <main className="lock-screen">
    <div className="lock-panel">
      <img src="/icons/icon.svg" alt="" width="48" height="48" />
      <h1>Notion Lite</h1>
      {status?.configured === false && <p role="alert" className="error">The workspace server needs configuration before it can be unlocked.</p>}
      <form onSubmit={unlock}>
        <label htmlFor="passphrase">Workspace passphrase</label>
        <input id="passphrase" type="password" autoComplete="current-password" value={passphrase}
          disabled={!enabled} onChange={(event) => setPassphrase(event.target.value)} required
          aria-describedby={message ? "unlock-feedback" : undefined} />
        {status?.demoHint && <p className="muted lock-hint">{status.demoHint}</p>}
        <button className="button primary" type="submit" disabled={submitting || !!remaining || !enabled}>
          <Icon name="lock" /> {submitting ? "Unlocking…" : "Unlock"}
        </button>
        {message && <p id="unlock-feedback" className="error" role={remaining ? undefined : "alert"}>{message}</p>}
      </form>
    </div>
  </main>;
}
