"use client";

import {
  ArrowDownToLine, ArrowRight, CalendarDays, Camera, Check, ChevronRight, ClipboardList, Clock3,
  LayoutDashboard, LogOut, Plus, ScanFace, Search, Settings2, Trash2, UserRoundPlus, UsersRound,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { APIError, api, explain, formatDate, formatTime, type AttendanceRow, type Person, type Report, type Role, type Session } from "./api";
import { Brand, ErrorText, Initials, Modal, SignIn } from "./components";
import { ConfirmForm, CorrectionForm, EnrollmentForm, ManualPersonForm, SessionForm } from "./forms";

type View = "Overview" | "People" | "Sessions";
type Dialog =
  | { kind: "enroll" | "start" | "manual" }
  | { kind: "close"; session: Session }
  | { kind: "unenroll"; person: Person }
  | { kind: "correct"; session: number; row: AttendanceRow };

const sections = [
  { label: "Overview", icon: LayoutDashboard },
  { label: "People", icon: UsersRound },
  { label: "Sessions", icon: CalendarDays },
] as const;

export default function Home() {
  const [role, setRole] = useState<Role | null>(null);
  const [bootError, setBootError] = useState("");
  const expire = useCallback(() => setRole(""), []);

  function checkAccess(signal?: AbortSignal) {
    setBootError("");
    api<{ role: Role }>("/access", { signal }).then(data => setRole(data.role)).catch(error => {
      if (!signal?.aborted) setBootError(explain(error));
    });
  }
  useEffect(() => {
    const controller = new AbortController();
    checkAccess(controller.signal);
    return () => controller.abort();
  }, []);

  if (bootError) return <main className="center-screen"><Brand /><ErrorText message={bootError} />
    <button className="button secondary" onClick={() => checkAccess()}>Retry</button>
  </main>;
  if (role === null) return <main className="center-screen"><Brand /><p className="muted" role="status">Connecting to workspace…</p></main>;
  if (role !== "staff") return <SignIn onSignIn={() => setRole("staff")} />;
  return <Workspace onExpired={expire} />;
}

function Workspace({ onExpired }: { onExpired: () => void }) {
  const [view, setView] = useState<View>("Overview");
  const [people, setPeople] = useState<Person[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [selected, setSelected] = useState<number>();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [filter, setFilter] = useState("");
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [launching, setLaunching] = useState(false);

  const active = sessions.find(session => session.closedAt === null);
  const members = people.filter(person => person.active);
  const current = view === "Sessions" && selected ? selected : (active ?? sessions[0])?.id;
  const shown = report?.session.id === current ? report : null;

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function load() {
      if (inFlight) return;
      inFlight = true;
      try {
        const [directory, list] = await Promise.all([
          api<Person[]>("/people", { signal: controller.signal }),
          api<Session[]>("/sessions", { signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        setPeople(directory);
        setSessions(list);
        setLoaded(true);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof APIError && [401, 403].includes(error.status)) onExpired();
        else setError(explain(error));
      } finally {
        inFlight = false;
      }
    }
    void load();
    const timer = window.setInterval(load, 6000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [version, onExpired]);

  useEffect(() => {
    if (!current || view === "People") return;
    const controller = new AbortController();
    let inFlight = false;
    async function load() {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await api<Report>("/sessions/" + current, { signal: controller.signal });
        if (!controller.signal.aborted) setReport(next);
      } catch (error) {
        if (!controller.signal.aborted) setError(explain(error));
      } finally {
        inFlight = false;
      }
    }
    void load();
    const timer = window.setInterval(load, 4000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [current, view, version]);

  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 3800);
    return () => window.clearTimeout(timer);
  }, [status]);

  function complete(message: string) {
    setDialog(null);
    setError("");
    setStatus(message);
    setVersion(value => value + 1);
  }

  async function openKiosk() {
    if (launching) return;
    setLaunching(true);
    setError("");
    try {
      await api("/access/kiosk", { method: "POST" });
      window.location.assign("/kiosk");
    } catch (error) {
      setError(explain(error));
      setLaunching(false);
    }
  }

  async function signOut() {
    try {
      await api("/access/logout", { method: "POST" });
      onExpired();
    } catch (error) {
      setError(explain(error));
    }
  }

  const date = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "long", day: "numeric" }).format(new Date());
  const navAction = active
    ? <button className="button primary" onClick={openKiosk} disabled={launching}><ScanFace size={17} /> {launching ? "Opening…" : "Open kiosk"}</button>
    : <button className="button primary" onClick={() => setDialog({ kind: members.length ? "start" : "enroll" })} disabled={!loaded}>
        <Plus size={17} /> {members.length ? "New session" : "Enroll person"}
      </button>;

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="sidebar-brand"><Brand /></div>
      <nav aria-label="Workspace">
        {sections.map(({ label, icon: Icon }) => <button key={label} aria-current={view === label ? "page" : undefined} onClick={() => {
          setView(label); setFilter(""); setError("");
        }}><Icon size={18} /> <span>{label}</span></button>)}
      </nav>
      <div className="sidebar-account"><div className="staff-avatar">S</div><span><strong>Staff</strong><small>Local workspace</small></span>
        <button className="icon-button" onClick={signOut} aria-label="Sign out"><LogOut size={17} /></button>
      </div>
    </aside>
    <main className="workspace">
      <div className="workspace-inner">
        <header className="page-heading">
          <div><div className="page-date"><CalendarDays size={14} /> {date}</div><h1>{view === "Overview" ? "Attendance overview" : view}</h1></div>
          {view === "People" ? <div className="button-group wrap-buttons">
            <button className="button secondary" onClick={() => setDialog({ kind: "manual" })}>Add for staff check-in</button>
            <button className="button primary" onClick={() => setDialog({ kind: "enroll" })}><UserRoundPlus size={17} /> Enroll person</button>
          </div> : view === "Sessions" ? navAction : null}
        </header>
        <ErrorText message={error} />
        {!loaded && <div className="panel loading-panel" role="status">Loading workspace…</div>}
        {loaded && view === "Overview" && <>
          <section className="session-hero" aria-label="Current session">
            <div className="hero-copy">
              <span className="hero-state"><i />{active ? "Session live" : "Kiosk idle"}</span>
              <h2>{active?.name ?? "Start an attendance session"}</h2>
              <p>{active ? "The kiosk checks faces against this session’s roster." : members.length ? "Select a roster to open the face check-in kiosk." : "Enroll your first person to create a session roster."}</p>
              <button className="button hero-button" onClick={active ? openKiosk : () => setDialog({ kind: members.length ? "start" : "enroll" })} disabled={launching}>
                {active ? "Open kiosk" : members.length ? "Create session" : "Enroll a person"} <ArrowRight size={16} />
              </button>
            </div>
            <div className="hero-art" aria-hidden="true"><div className="hero-ring ring-one" /><div className="hero-ring ring-two" /><div className="hero-ring ring-three" /><ScanFace size={104} strokeWidth={1.3} /></div>
          </section>
          <section className="stat-grid" aria-label="Attendance summary">
            <Stat title="People in directory" value={members.length}><UsersRound size={18} /></Stat>
            <Stat title="Checked in" value={active ? (shown?.session.present ?? active.present) : "—"}><Check size={19} /></Stat>
            <Stat title="Awaiting check-in" value={active ? active.expected - (shown?.session.present ?? active.present) : "—"}><Clock3 size={18} /></Stat>
          </section>
          <section className="panel">
            <div className="panel-heading"><div><h2>{active ? "Live attendance" : "Latest attendance"}</h2>{shown && <p>{shown.session.name} · {formatDate(shown.session.startedAt)}</p>}</div>
              {shown && <button className="button quiet" onClick={() => { setSelected(shown.session.id); setView("Sessions"); }}>View session <ChevronRight size={16} /></button>}
            </div>
            {shown ? <AttendanceTable report={shown} onCorrect={row => setDialog({ kind: "correct", session: shown.session.id, row })} limit={6} /> :
              <Empty title="No attendance yet" text="Check-ins will appear here once you start a session." icon={<ClipboardList size={24} />} />}
          </section>
        </>}
        {loaded && view === "People" && <section className="panel">
          <div className="panel-heading"><div><h2>People directory</h2><p>{members.length} people</p></div>
            <label className="search-field"><Search size={17} /><input aria-label="Search people" placeholder="Search name or ID" value={filter} onChange={event => setFilter(event.target.value)} /></label>
          </div>
          {people.length > 0 ? <div className="table-scroll"><table>
            <thead><tr><th>Name</th><th>ID</th><th>Enrollment</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{people.filter(person => (person.name + " " + person.reference).toLowerCase().includes(filter.trim().toLowerCase())).map(person => <tr key={person.id}>
              <td><div className="person-cell"><Initials name={person.name} /><strong>{person.name}</strong></div></td>
              <td className="monotext">{person.reference}</td><td><span className={"pill " + (person.faceEnabled ? "positive" : "neutral")}>{person.faceEnabled ? "Face enabled" : person.active ? "Staff check-in" : "Inactive"}</span></td>
              <td className="row-actions">{person.faceEnabled && <button className="icon-button" aria-label={"Remove enrollment for " + person.name} title="Remove biometric enrollment" onClick={() => setDialog({ kind: "unenroll", person })}><Trash2 size={17} /></button>}</td>
            </tr>)}</tbody>
          </table>{filter && !people.some(person => (person.name + " " + person.reference).toLowerCase().includes(filter.trim().toLowerCase())) &&
            <Empty title="No matches" text="Search by a different name or ID." icon={<Search size={23} />} />}</div> :
            <Empty title="Your directory is empty" text="Enroll a person to add them to a session roster." icon={<UsersRound size={25} />} />}
        </section>}
        {loaded && view === "Sessions" && <div className="sessions-layout">
          <section className="panel session-list">
            <div className="panel-heading"><h2>Session history</h2></div>
            {sessions.length ? <div className="session-options">
              {sessions.map(session => <button key={session.id} className={session.id === current ? "selected" : ""} onClick={() => setSelected(session.id)}>
                <span><strong>{session.name}</strong><small>{formatDate(session.startedAt)} · {session.present}/{session.expected} present</small></span>
                {session.closedAt ? <ChevronRight size={16} /> : <span className="pill positive">Live</span>}
              </button>)}
            </div> : <Empty title="No sessions yet" text="Start a session to collect attendance." icon={<CalendarDays size={24} />} />}
          </section>
          {shown && <section className="panel session-detail">
            <div className="panel-heading session-detail-head">
              <div><h2>{shown.session.name}</h2><p>{shown.session.present} of {shown.session.expected} present · {shown.session.closedAt ? "Closed" : "In progress"}</p></div>
              <div className="button-group">
                <a className="button secondary" href={"/api/sessions/" + shown.session.id + "/csv"}><ArrowDownToLine size={16} /> CSV</a>
                {!shown.session.closedAt && <button className="button quiet" onClick={() => setDialog({ kind: "close", session: shown.session })}>Close session</button>}
              </div>
            </div>
            <AttendanceTable report={shown} onCorrect={row => setDialog({ kind: "correct", session: shown.session.id, row })} />
            {shown.audit.length > 0 && <details className="audit"><summary>Correction history ({shown.audit.length})</summary>
              <ul>{shown.audit.map((item, index) => <li key={item.recordedAt + index}>
                <strong>{item.name}</strong> · {item.action === "mark" ? "Marked present" : "Check-in removed"}<time>{formatDate(item.recordedAt)} at {formatTime(item.recordedAt)}</time><p>{item.reason}</p>
              </li>)}</ul>
            </details>}
          </section>}
        </div>}
      </div>
    </main>
    {status && <div className="toast" role="status"><Check size={17} />{status}</div>}
    {dialog?.kind === "enroll" && <Modal title="Enroll a person" onClose={() => setDialog(null)}>
      <EnrollmentForm onDone={person => complete(person.name + " enrolled.")} />
    </Modal>}
    {dialog?.kind === "manual" && <Modal title="Add for staff check-in" onClose={() => setDialog(null)}>
      <ManualPersonForm onDone={person => complete(person.name + " added.")} />
    </Modal>}
    {dialog?.kind === "start" && <Modal title="Start a session" onClose={() => setDialog(null)}>
      <SessionForm people={people} onDone={session => { setSelected(session.id); complete("Session started."); }} />
    </Modal>}
    {dialog?.kind === "close" && <Modal title="Close this session?" onClose={() => setDialog(null)}>
      <ConfirmForm label="Close session" text="The kiosk will stop accepting check-ins for this roster. Staff can still correct the report." onSubmit={async () => {
        await api("/sessions/" + dialog.session.id + "/close", { method: "POST" });
        complete("Session closed.");
      }} />
    </Modal>}
    {dialog?.kind === "unenroll" && <Modal title={"Remove " + dialog.person.name + "’s enrollment?"} onClose={() => setDialog(null)}>
      <ConfirmForm label="Remove enrollment" danger text="This deletes the stored face templates. Staff can still check this person in." onSubmit={async () => {
        await api("/people/" + dialog.person.id + "/biometrics", { method: "DELETE" });
        complete("Enrollment removed.");
      }} />
    </Modal>}
    {dialog?.kind === "correct" && <Modal title={dialog.row.markedAt ? "Remove check-in" : "Mark present"} onClose={() => setDialog(null)}>
      <CorrectionForm row={dialog.row} session={dialog.session} onDone={() => complete("Attendance corrected.")} />
    </Modal>}
  </div>;
}

function Stat({ title, value, children }: { title: string; value: number | string; children: React.ReactNode }) {
  return <div className="stat-card"><span className="stat-icon">{children}</span><span className="stat-label">{title}</span><strong>{value}</strong></div>;
}

function Empty({ title, text, icon }: { title: string; text: string; icon: React.ReactNode }) {
  return <div className="empty"><div className="empty-icon">{icon}</div><strong>{title}</strong><p>{text}</p></div>;
}

function AttendanceTable({ report, onCorrect, limit }: { report: Report; onCorrect: (row: AttendanceRow) => void; limit?: number }) {
  return <div className="table-scroll"><table>
    <thead><tr><th>Person</th><th>Status</th><th>Time</th><th>Method</th><th><span className="sr-only">Actions</span></th></tr></thead>
    <tbody>{report.rows.slice(0, limit ?? report.rows.length).map(row => <tr key={row.personId}>
      <td><div className="person-cell"><Initials name={row.name} /><span><strong>{row.name}</strong><small>{row.reference}</small></span></div></td>
      <td><span className={"pill " + (row.markedAt ? "positive" : "neutral")}>
        {row.markedAt ? "Present" : report.session.closedAt ? "Absent" : "Pending"}
      </span></td>
      <td className="monotext">{row.markedAt ? formatTime(row.markedAt) : "—"}</td>
      <td>{row.method === "face" ? <span className="table-method"><Camera size={14} /> Face scan</span> : row.method === "staff" ? "Staff" : "—"}</td>
      <td className="row-actions"><button className="icon-button" title="Correct attendance" aria-label={"Correct attendance for " + row.name} onClick={() => onCorrect(row)}><Settings2 size={17} /></button></td>
    </tr>)}</tbody>
  </table></div>;
}
