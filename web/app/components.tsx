"use client";

import { AlertCircle, ArrowRight, ChevronLeft, ChevronRight, ScanFace, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { api, currentMonth, explain, formatMonth, json, shiftMonth } from "./api";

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

export function Modal({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return <dialog ref={dialog} className={"modal" + (wide ? " wide" : "")} aria-labelledby={heading} onCancel={event => {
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

/** Browsers change a focused type="number" field on scroll and arrow keys, which can silently alter a salary. This only takes typing. */
export function NumberInput({ whole, ...props }: { whole?: boolean } & Omit<ComponentProps<"input">, "type" | "inputMode" | "pattern" | "title">) {
  return <input {...props} type="text" autoComplete="off" inputMode={whole ? "numeric" : "decimal"}
    pattern={whole ? "[0-9]+" : "[0-9]+([.][0-9]{1,2})?"} title={whole ? "Enter a whole number, such as 26" : "Enter a number without commas, such as 50000 or 499.50"} />;
}

export function Stat({ title, value, children }: { title: string; value: number | string; children: ReactNode }) {
  return <div className="stat-card"><span className="stat-icon">{children}</span><span className="stat-label">{title}</span><strong>{value}</strong></div>;
}

export function Empty({ title, text, icon }: { title: string; text: string; icon: ReactNode }) {
  return <div className="empty"><div className="empty-icon">{icon}</div><strong>{title}</strong><p>{text}</p></div>;
}

export function MonthPicker({ month, onChange }: { month: string; onChange: (month: string) => void }) {
  return <div className="month-picker">
    <button className="icon-button" onClick={() => onChange(shiftMonth(month, -1))} aria-label="Previous month"><ChevronLeft size={18} /></button>
    <strong aria-live="polite">{formatMonth(month)}</strong>
    <button className="icon-button" onClick={() => onChange(shiftMonth(month, 1))} disabled={month >= currentMonth()} aria-label="Next month"><ChevronRight size={18} /></button>
  </div>;
}
