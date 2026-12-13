"use client";

import { Camera, Check, ImagePlus, LoaderCircle, ScanFace, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, explain, json, type Person, type Session } from "./api";
import { capture, useCamera } from "./camera";
import { ErrorText, Initials } from "./components";

function Thumbnail({ file }: { file: Blob }) {
  const [url, setURL] = useState("");
  useEffect(() => {
    const objectURL = URL.createObjectURL(file);
    setURL(objectURL);
    return () => URL.revokeObjectURL(objectURL);
  }, [file]);
  // The preview is a local, short-lived object URL.
  return url ? <img src={url} alt="Face sample preview" /> : null;
}

const sampleLabels = ["Face forward", "Turn slightly left", "Turn slightly right"];

export function EnrollmentForm({ onDone }: { onDone: (person: Person) => void }) {
  const camera = useCamera();
  const canvas = useRef<HTMLCanvasElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [samples, setSamples] = useState<Blob[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [capturing, setCapturing] = useState(false);

  function addFiles(selected: FileList | null) {
    if (!selected) return;
    setError("");
    const uploads = Array.from(selected);
    if (uploads.some(file => !["image/jpeg", "image/png"].includes(file.type) || file.size > 2 * 1024 * 1024)) {
      setError("Each sample must be a JPEG or PNG under 2 MB.");
      return;
    }
    if (samples.length + uploads.length > 3) {
      setError("Choose up to three samples in total.");
      return;
    }
    setSamples(current => [...current, ...uploads]);
  }

  async function takePhoto() {
    if (!canvas.current || capturing) return;
    setCapturing(true);
    const photo = await capture(camera.video.current, canvas.current);
    if (photo) setSamples(current => current.length < 3 ? [...current, photo] : current);
    setCapturing(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (samples.length !== 3) return;
    const body = new FormData(event.currentTarget);
    for (const [i, sample] of samples.entries()) {
      body.append("samples", sample, "sample-" + (i + 1) + (sample.type === "image/png" ? ".png" : ".jpg"));
    }
    setBusy(true);
    setError("");
    try {
      const person = await api<Person>("/people", { method: "POST", body });
      camera.stop();
      onDone(person);
    } catch (error) {
      setError(explain(error));
    } finally {
      setBusy(false);
    }
  }

  return <form className="form-stack" onSubmit={submit}>
    <div className="field-pair">
      <label>Full name<input name="name" maxLength={100} placeholder="e.g. Maya Patel" required /></label>
      <label>Student or employee ID<input name="reference" maxLength={60} placeholder="e.g. CS-104" required /></label>
    </div>
    <div className={"enroll-camera" + (camera.active ? " video-active" : "")}>
      <video ref={camera.video} autoPlay muted playsInline aria-label="Enrollment camera preview" />
      {!camera.active && <div className="enroll-placeholder"><ScanFace size={27} /><span>Capture three clear photos of the same person.</span></div>}
    </div>
    <canvas ref={canvas} hidden />
    <input type="file" ref={files} accept="image/jpeg,image/png" multiple hidden onChange={event => {
      addFiles(event.currentTarget.files);
      event.currentTarget.value = "";
    }} />
    <div className="camera-actions">
      {camera.active
        ? <button type="button" className="button secondary" onClick={takePhoto} disabled={samples.length === 3 || capturing || busy}><Camera size={16} /> Capture photo</button>
        : <button type="button" className="button secondary" onClick={camera.start} disabled={camera.starting || busy}><Camera size={16} /> {camera.starting ? "Starting…" : "Enable camera"}</button>}
      <button type="button" className="button quiet" onClick={() => files.current?.click()} disabled={samples.length === 3 || busy}><ImagePlus size={16} /> Upload photos</button>
    </div>
    <ErrorText message={camera.error} />
    <div className="sample-grid">
      {sampleLabels.map((label, index) => <div key={label} className="sample-slot">
        {samples[index] ? <><Thumbnail file={samples[index]} />
          <button type="button" className="sample-remove" disabled={busy} onClick={() => {
            setSamples(current => current.filter((_, i) => i !== index));
          }} aria-label={"Remove sample " + (index + 1)}><X size={14} /></button>
        </> : <><span>{index + 1}</span><small>{label}</small></>}
      </div>)}
    </div>
    <label className="check-label"><input type="checkbox" name="consent" value="yes" required /> The person has agreed to face enrollment for attendance.</label>
    <ErrorText message={error} />
    <button className="button primary modal-submit" type="submit" disabled={samples.length !== 3 || busy}>
      {busy ? <LoaderCircle className="spin" size={16} /> : <Check size={17} />}{busy ? "Enrolling…" : "Enroll person"}
    </button>
  </form>;
}

export function SessionForm({ people, onDone }: { people: Person[]; onDone: (session: Session) => void }) {
  const active = people.filter(person => person.active);
  const [ids, setIDs] = useState(() => new Set(active.map(person => person.id)));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = new FormData(event.currentTarget);
      const session = await api<Session>("/sessions", json({ name: data.get("name"), personIDs: Array.from(ids) }));
      onDone(session);
    } catch (error) {
      setError(explain(error));
    } finally {
      setBusy(false);
    }
  }

  return <form onSubmit={submit} className="form-stack">
    <label>Session name<input name="name" maxLength={100} placeholder="e.g. Computer Science Lab" required /></label>
    <div className="roster-picker">
      <div className="roster-picker-head"><strong>Roster</strong><span>{ids.size} selected</span>
        <button type="button" className="text-button" onClick={() => setIDs(ids.size === active.length ? new Set() : new Set(active.map(person => person.id)))}>
          {ids.size === active.length ? "Clear all" : "Select all"}
        </button>
      </div>
      <div className="roster-picker-body">
        {active.map(person => <label className="picker-person" key={person.id}>
          <input type="checkbox" checked={ids.has(person.id)} onChange={() => {
            setIDs(current => {
              const next = new Set(current);
              if (next.has(person.id)) next.delete(person.id);
              else next.add(person.id);
              return next;
            });
          }} />
          <Initials name={person.name} /><span>{person.name}<small>{person.reference}</small></span>
        </label>)}
        {active.length === 0 && <p className="muted">Enroll someone before starting a session.</p>}
      </div>
    </div>
    <ErrorText message={error} />
    <button className="button primary modal-submit" type="submit" disabled={ids.size === 0 || busy}>
      {busy ? "Starting…" : "Start session"}
    </button>
  </form>;
}

export function ConfirmForm({ text, label, danger, onSubmit }: {
  text: string; label: string; danger?: boolean; onSubmit: () => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return <form className="form-stack" onSubmit={async event => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try { await onSubmit(); } catch (error) { setError(explain(error)); } finally { setBusy(false); }
  }}>
    <p className="muted">{text}</p>
    <ErrorText message={error} />
    <button className={"button modal-submit " + (danger ? "danger" : "primary")} disabled={busy}>
      {busy ? "Saving…" : label}
    </button>
  </form>;
}

export function CorrectionForm({ session, row, onDone }: {
  session: number; row: { personId: number; markedAt: string | null }; onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <form className="form-stack" onSubmit={async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get("reason");
    setBusy(true);
    setError("");
    try {
      await api("/sessions/" + session + "/corrections", json({ personID: row.personId, present: !row.markedAt, reason }));
      onDone();
    } catch (error) {
      setError(explain(error));
    } finally {
      setBusy(false);
    }
  }}>
    <label>Reason<textarea name="reason" rows={3} maxLength={300} placeholder="Explain this correction" required /></label>
    <ErrorText message={error} />
    <button type="submit" disabled={busy} className="button primary modal-submit">{busy ? "Saving…" : "Save correction"}</button>
  </form>;
}

export function ManualPersonForm({ onDone }: { onDone: (person: Person) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <form className="form-stack" onSubmit={async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const person = await api<Person>("/people/manual", json({ name: data.get("name"), reference: data.get("reference") }));
      onDone(person);
    } catch (error) {
      setError(explain(error));
    } finally {
      setBusy(false);
    }
  }}>
    <label>Full name<input name="name" maxLength={100} required /></label>
    <label>Student or employee ID<input name="reference" maxLength={60} required /></label>
    <ErrorText message={error} />
    <button className="button primary modal-submit" disabled={busy}>{busy ? "Adding…" : "Add person"}</button>
  </form>;
}
