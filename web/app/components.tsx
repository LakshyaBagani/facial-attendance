"use client";

import { AlertCircle, ArrowRight, ScanFace, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, explain, json } from "./api";

export function Brand() {
  return <span className="brand"><span className="brand-mark"><ScanFace size={22} strokeWidth={2.1} /></span>Present<span className="brand-period">.</span></span>;
}

export function ErrorText({ message }: { message: string }) {
  return message ? <div className="error-note" role="alert"><AlertCircle size={17} /> <span>{message}</span></div> : null;
}

export function SignIn({ onSignIn }: { onSignIn: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/access/login", json({ username, password }));
      onSignIn();
    } catch (error) {
      setError(explain(error));
    } finally {
      setBusy(false);
    }
  }

  return <main className="sign-in">
    <section className="sign-in-art">
      <Brand />
      <div className="sign-in-center">
        <div className="large-scan"><ScanFace size={104} strokeWidth={1.25} /></div>
        <h1>Face attendance.</h1>
        <p>Run check-in for a class or shift from a single camera.</p>
      </div>
    </section>
    <section className="sign-in-form">
      <form onSubmit={submit}>
        <h2>Admin sign in</h2>
        <div className="field">
          <label htmlFor="admin-id">Admin ID</label>
          <input autoComplete="username" id="admin-id" value={username} autoCapitalize="none" spellCheck={false}
            onChange={event => setUsername(event.target.value)} placeholder="Enter your admin ID" required />
        </div>
        <div className="field">
          <label htmlFor="admin-password">Password</label>
          <input autoComplete="current-password" id="admin-password" type="password" value={password}
            onChange={event => setPassword(event.target.value)} placeholder="Enter your password" required />
        </div>
        <ErrorText message={error} />
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"} <ArrowRight size={17} />
        </button>
      </form>
    </section>
  </main>;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return <dialog ref={dialog} className="modal" aria-labelledby={heading} onCancel={event => {
    event.preventDefault();
    onClose();
  }}>
    <div className="modal-inner">
      <div className="modal-heading"><h2 id={heading}>{title}</h2><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={20} /></button></div>
      {children}
    </div>
  </dialog>;
}

export function Initials({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
  return <span className="avatar" aria-hidden="true">{initials}</span>;
}
