"use client";

import { Camera, Check, ImagePlus, LoaderCircle, Plus, ScanFace, SwitchCamera, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, explain, formatDate, json, toWall, type AttendanceRow, type Break, type Details, type Person, type Report, type Session } from "./api";
import { capture, useCamera } from "./camera";
import { ErrorText, Initials, NumberInput } from "./components";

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

function FaceCapture({ samples, onChange, disabled }: {
  samples: Blob[]; onChange: (update: (current: Blob[]) => Blob[]) => void; disabled: boolean;
}) {
  const camera = useCamera();
  const canvas = useRef<HTMLCanvasElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [capturing, setCapturing] = useState(false);
  const full = samples.length === 3;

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
    onChange(current => [...current, ...uploads]);
  }

  async function takePhoto() {
    if (!canvas.current || capturing) return;
    setCapturing(true);
    const photo = await capture(camera.video.current, canvas.current);
    if (photo) onChange(current => current.length < 3 ? [...current, photo] : current);
    setCapturing(false);
  }

  return <>
    <div className={"enroll-camera" + (camera.active ? " video-active" : "")}>
      <video ref={camera.video} autoPlay muted playsInline aria-label="Enrollment camera preview" className={camera.facing === "environment" ? "back-camera" : ""} />
      {!camera.active && <div className="enroll-placeholder"><ScanFace size={27} /><span>Capture three clear photos of the same person.</span></div>}
    </div>
    <canvas ref={canvas} hidden />
    <input type="file" ref={files} accept="image/jpeg,image/png" multiple hidden onChange={event => {
      addFiles(event.currentTarget.files);
      event.currentTarget.value = "";
    }} />
    <div className="camera-actions">
      {camera.active
        ? <button type="button" className="button secondary" onClick={takePhoto} disabled={full || capturing || disabled}><Camera size={16} /> Capture photo</button>
        : <button type="button" className="button secondary" onClick={() => camera.start()} disabled={camera.starting || disabled}><Camera size={16} /> {camera.starting ? "Starting…" : "Enable camera"}</button>}
      {camera.active && camera.hasBoth && <button type="button" className="button secondary" onClick={camera.flip}><SwitchCamera size={16} /> {camera.facing === "user" ? "Back camera" : "Front camera"}</button>}
      <button type="button" className="button quiet" onClick={() => files.current?.click()} disabled={full || disabled}><ImagePlus size={16} /> Upload photos</button>
    </div>
    <ErrorText message={camera.error || error} />
    <div className="sample-grid">
      {sampleLabels.map((label, index) => <div key={label} className="sample-slot">
        {samples[index] ? <><Thumbnail file={samples[index]} />
          <button type="button" className="sample-remove" disabled={disabled} onClick={() => {
            onChange(current => current.filter((_, i) => i !== index));
          }} aria-label={"Remove sample " + (index + 1)}><X size={14} /></button>
        </> : <><span>{index + 1}</span><small>{label}</small></>}
      </div>)}
    </div>
    {samples.length > 0 && <label className="check-label"><input type="checkbox" name="consent" value="yes" required /> The person has agreed to face enrollment for attendance.</label>}
  </>;
}

function addSamples(body: FormData, samples: Blob[]) {
  for (const [i, sample] of samples.entries()) {
    body.append("samples", sample, "sample-" + (i + 1) + (sample.type === "image/png" ? ".png" : ".jpg"));
  }
}

const minor = (value: FormDataEntryValue | null) => Math.round(Number(value || 0) * 100);

/** Adds an employee, with optional face photos, or edits the details of an existing one. */
export function EmployeeForm({ person, onDone }: { person?: Person; onDone: (person: Person) => void }) {
  const [payType, setPayType] = useState<Details["payType"]>(person?.payType ?? "");
  const [samples, setSamples] = useState<Blob[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? "");
    const details: Details = {
      name: text("name"), reference: text("reference"), phone: text("phone"), email: text("email"),
      jobTitle: text("jobTitle"), joinedOn: text("joinedOn"), address: text("address"), emergencyContact: text("emergencyContact"),
      payType, payRate: minor(data.get("payRate")), overtimeRate: minor(data.get("overtimeRate")),
      minutesPerDay: Math.round(Number(data.get("hoursPerDay")) * 60),
    };
    setBusy(true);
    setError("");
    try {
      if (person) {
        onDone(await api<Person>("/people/" + person.id, { ...json(details), method: "PUT" }));
      } else {
        const body = new FormData();
        body.append("details", JSON.stringify(details));
        if (samples.length) body.append("consent", text("consent"));
        addSamples(body, samples);
        onDone(await api<Person>("/people", { method: "POST", body }));
      }
    } catch (error) {
      setError(explain(error));
      setBusy(false);
    }
  }

  return <form className="form-stack" onSubmit={submit}>
    <fieldset><legend>Details</legend>
      <div className="field-pair">
        <label>Full name<input name="name" maxLength={100} defaultValue={person?.name} placeholder="e.g. Maya Patel" required /></label>
        <label>Employee ID<input name="reference" maxLength={60} defaultValue={person?.reference} placeholder="e.g. EMP-104" required /></label>
        <label>Phone number<input name="phone" type="tel" maxLength={25} defaultValue={person?.phone} placeholder="e.g. +91 98765 43210" /></label>
        <label>Email<input name="email" type="email" maxLength={200} defaultValue={person?.email} /></label>
        <label>Job title<input name="jobTitle" maxLength={100} defaultValue={person?.jobTitle} placeholder="e.g. Machine operator" /></label>
        <label>Joining date<input name="joinedOn" type="date" defaultValue={person?.joinedOn} /></label>
      </div>
      <label>Address<textarea name="address" rows={2} maxLength={300} defaultValue={person?.address} /></label>
      <label>Emergency contact<input name="emergencyContact" maxLength={150} defaultValue={person?.emergencyContact} placeholder="Name and phone number" /></label>
    </fieldset>
    <fieldset><legend>Salary</legend>
      <div className="field-pair">
        <label>Paid by<select name="payType" value={payType} onChange={event => setPayType(event.target.value as Details["payType"])}>
          <option value="">Not set</option><option value="monthly">Month</option><option value="daily">Day</option><option value="hourly">Hour</option>
        </select></label>
        {payType && <label>{{ monthly: "Monthly salary", daily: "Pay per day", hourly: "Pay per hour" }[payType]}
          <NumberInput name="payRate" defaultValue={person?.payRate ? person.payRate / 100 : ""} required /></label>}
        <label>Hours in a full day, without breaks<NumberInput name="hoursPerDay" defaultValue={(person?.minutesPerDay ?? 480) / 60} required /></label>
        {payType && payType !== "hourly" && <label>Overtime pay per hour
          <NumberInput name="overtimeRate" defaultValue={person?.overtimeRate ? person.overtimeRate / 100 : ""} placeholder="Leave empty if unpaid" /></label>}
      </div>
    </fieldset>
    {!person && <fieldset><legend>Face photos</legend>
      <p className="muted">Needed for kiosk check-in. You can add them later.</p>
      <FaceCapture samples={samples} onChange={setSamples} disabled={busy} />
    </fieldset>}
    <ErrorText message={error} />
    <button className="button primary modal-submit" type="submit" disabled={busy || samples.length % 3 !== 0}>
      {busy ? <LoaderCircle className="spin" size={16} /> : <Check size={17} />}{busy ? "Saving…" : person ? "Save details" : "Add employee"}
    </button>
  </form>;
}

export function FaceForm({ person, onDone }: { person: Person; onDone: () => void }) {
  const [samples, setSamples] = useState<Blob[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  return <form className="form-stack" onSubmit={async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = new FormData(event.currentTarget);
    addSamples(body, samples);
    setBusy(true);
    setError("");
    try {
      await api("/people/" + person.id + "/face", { method: "POST", body });
      onDone();
    } catch (error) {
      setError(explain(error));
      setBusy(false);
    }
  }}>
    {person.faceEnabled && <p className="muted">These photos replace the ones {person.name} checks in with now.</p>}
    <FaceCapture samples={samples} onChange={setSamples} disabled={busy} />
    <ErrorText message={error} />
    <button className="button primary modal-submit" type="submit" disabled={samples.length !== 3 || busy}>
      {busy ? <LoaderCircle className="spin" size={16} /> : <Check size={17} />}{busy ? "Saving…" : "Save face photos"}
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
    <label>Session name<input name="name" maxLength={100} placeholder="e.g. Day shift" required /></label>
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
        {active.length === 0 && <p className="muted">Add an employee before starting a session.</p>}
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

export function CloseForm({ session, onDone }: { session: Session; onDone: () => void }) {
  const [now] = useState(() => toWall(new Date()));
  const [waiting, setWaiting] = useState<number>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Report>("/sessions/" + session.id)
      .then(report => setWaiting(report.rows.filter(row => row.markedAt && !row.checkedOutAt).length))
      .catch(error => setError(explain(error)));
  }, [session.id]);

  return <form className="form-stack" onSubmit={async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const chosen = String(new FormData(event.currentTarget).get("checkOut") ?? "");
    setBusy(true);
    setError("");
    try {
      await api("/sessions/" + session.id + "/close", json({ checkOut: chosen === now ? "" : chosen }));
      onDone();
    } catch (error) {
      setError(explain(error));
      setBusy(false);
    }
  }}>
    <p className="muted">The kiosk will stop accepting scans. You can still correct times afterwards.</p>
    {waiting ? <label>Check-out time for {waiting === 1 ? "1 person" : waiting + " people"} still checked in
      <input type="datetime-local" name="checkOut" defaultValue={now} max={now} required />
      <small className="muted">If they left earlier, enter that time so their hours are right.</small>
    </label> : null}
    <ErrorText message={error} />
    <button className="button primary modal-submit" disabled={busy || waiting === undefined}>{busy ? "Closing…" : "Close session"}</button>
  </form>;
}

/** Loads one person's shift, then lets staff correct its times or remove it. */
export function ShiftForm({ session, person, onDone }: { session: number; person: number; onDone: (message: string) => void }) {
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  useEffect(() => {
    api<Report>("/sessions/" + session).then(setReport).catch(error => setError(explain(error)));
  }, [session]);
  const row = report?.rows.find(row => row.personId === person);
  if (!report || !row) return error ? <ErrorText message={error} /> : <p className="muted" role="status">Loading times…</p>;
  return <ShiftFields session={report.session} row={row} onDone={onDone} />;
}

type BreakField = { key: number; original?: Break; start: string; end: string };

function ShiftFields({ session, row, onDone }: { session: Session; row: AttendanceRow; onDone: (message: string) => void }) {
  const wall = (value: string | null | undefined) => value ? toWall(value) : "";
  const [checkIn, setCheckIn] = useState(() => wall(row.markedAt ?? session.startedAt));
  const [checkOut, setCheckOut] = useState(() => wall(row.markedAt ? row.checkedOutAt : session.closedAt));
  const [breaks, setBreaks] = useState<BreakField[]>(() => row.breaks.map((item, key) =>
    ({ key, original: item, start: wall(item.startedAt), end: wall(item.endedAt) })));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const max = toWall(new Date());

  // Inputs hold whole minutes. A time staff did not touch goes back exactly as recorded.
  const exact = (value: string, original: string | null | undefined) => original && wall(original) === value ? original : value;
  const change = (key: number, update: Partial<BreakField>) =>
    setBreaks(current => current.map(item => item.key === key ? { ...item, ...update } : item));

  async function save(present: boolean) {
    setBusy(true);
    setError("");
    try {
      await api("/sessions/" + session.id + "/people/" + row.personId, {
        ...json({
          present, reason, checkIn: exact(checkIn, row.markedAt), checkOut: exact(checkOut, row.checkedOutAt),
          breaks: breaks.map(item => ({ start: exact(item.start, item.original?.startedAt), end: exact(item.end, item.original?.endedAt) })),
        }),
        method: "PUT",
      });
      onDone(present ? "Times saved." : "Attendance removed.");
    } catch (error) {
      setError(explain(error));
      setBusy(false);
    }
  }

  return <form className="form-stack" onSubmit={event => { event.preventDefault(); void save(true); }}>
    <p className="muted">{row.name} · {session.name} · {formatDate(session.startedAt)}</p>
    <div className="field-pair">
      <label>Check in<input type="datetime-local" value={checkIn} max={max} onChange={event => setCheckIn(event.target.value)} required /></label>
      <label>Check out<input type="datetime-local" value={checkOut} max={max} onChange={event => setCheckOut(event.target.value)} required={Boolean(session.closedAt)} /></label>
    </div>
    {breaks.map((item, index) => <div className="break-row" key={item.key}>
      <label>Break {index + 1} start<input type="datetime-local" value={item.start} max={max} onChange={event => change(item.key, { start: event.target.value })} required /></label>
      <label>End<input type="datetime-local" value={item.end} max={max} onChange={event => change(item.key, { end: event.target.value })} required={Boolean(checkOut)} /></label>
      <button type="button" className="icon-button" aria-label={"Remove break " + (index + 1)} onClick={() => setBreaks(current => current.filter(other => other.key !== item.key))}><Trash2 size={16} /></button>
    </div>)}
    <button type="button" className="text-button add-break" onClick={() => setBreaks(current =>
      [...current, { key: Math.max(-1, ...current.map(item => item.key)) + 1, start: checkIn, end: "" }])}><Plus size={15} /> Add break</button>
    <label>Reason<textarea rows={2} maxLength={300} value={reason} onChange={event => setReason(event.target.value)} placeholder="Explain this change" required /></label>
    <ErrorText message={error} />
    <div className="form-actions">
      {row.markedAt && <button type="button" className="button quiet danger-text" disabled={busy || !reason.trim()} title={reason.trim() ? undefined : "Enter a reason first"} onClick={() => save(false)}>Remove attendance</button>}
      <button type="submit" disabled={busy} className="button primary">{busy ? "Saving…" : "Save times"}</button>
    </div>
  </form>;
}
