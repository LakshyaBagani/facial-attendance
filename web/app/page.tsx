"use client";

import { Banknote, CalendarDays, Check, Clock3, LayoutDashboard, LogOut, Plus, ScanFace, UserRoundPlus, UsersRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { APIError, api, configure, currentMonth, explain, shiftMonth, toWall, type Person, type Report, type Role, type Session } from "./api";
import { Brand, ErrorText, Modal, MonthPicker, SignIn } from "./components";
import { CloseForm, ConfirmForm, EmployeeForm, FaceForm, SessionForm, ShiftForm } from "./forms";
import { Attendance } from "./views/attendance";
import { Employees } from "./views/employees";
import { Hours } from "./views/hours";
import { EmployeeMonthPage, useMonth } from "./views/month";
import { Overview } from "./views/overview";
import { Payments } from "./views/payments";

type View = "Overview" | "Employees" | "Attendance" | "Hours" | "Payments";
type Dialog =
  | { kind: "add" | "start" }
  | { kind: "edit" | "face" | "unenroll" | "delete"; person: Person }
  | { kind: "close" | "delete-session"; session: Session }
  | { kind: "shift"; session: number; person: number };

const sections = [
  { label: "Overview", icon: LayoutDashboard },
  { label: "Employees", icon: UsersRound },
  { label: "Attendance", icon: CalendarDays },
  { label: "Hours", icon: Clock3 },
  { label: "Payments", icon: Banknote },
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
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ timezone: string; currency: string }>("/settings").then(settings => {
      configure(settings);
      setReady(true);
    }).catch(error => setError(explain(error)));
  }, []);
  if (!ready) return <main className="center-screen"><Brand />{error ? <ErrorText message={error} /> : <p className="muted" role="status">Loading workspace…</p>}</main>;
  return <Dashboard onExpired={onExpired} />;
}

function Dashboard({ onExpired }: { onExpired: () => void }) {
  const [view, setView] = useState<View>("Overview");
  const [people, setPeople] = useState<Person[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [selected, setSelected] = useState<number>();
  const [month, setMonth] = useState(currentMonth);
  const [week, setWeek] = useState<number>();
  const [opened, setOpened] = useState<number>();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [launching, setLaunching] = useState(false);

  const active = sessions.find(session => session.closedAt === null);
  const members = people.filter(person => person.active);
  const past = view === "Attendance" ? sessions.find(session => session.id === selected && session.closedAt) : undefined;
  const current = (past ?? active ?? (view === "Attendance" ? undefined : sessions[0]))?.id;
  const shown = report?.session.id === current ? report : null;
  const monthly = view === "Hours" || view === "Payments";
  const thisMonth = useMonth(monthly ? month : currentMonth(), version, onExpired);
  const lastMonth = useMonth(shiftMonth(currentMonth(), -1), version, onExpired);
  const employee = monthly ? thisMonth.data?.employees.find(item => item.person.id === opened) : undefined;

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
    if (!current || (view !== "Overview" && view !== "Attendance")) return;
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

  function go(next: View, nextMonth?: string) {
    setView(next);
    setOpened(undefined);
    setSelected(undefined);
    setError("");
    changeMonth(nextMonth ?? currentMonth());
  }

  function changeMonth(next: string) {
    setMonth(next);
    setWeek(undefined);
  }

  async function restore(person: Person) {
    try {
      await api("/people/" + person.id + "/restore", { method: "POST" });
      complete(person.name + " restored. Add face photos so they can use the kiosk.");
    } catch (error) {
      setError(explain(error));
    }
  }

  const date = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(toWall(new Date()) + "Z"));
  const close = () => setDialog(null);

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="sidebar-brand"><Brand /></div>
      <nav aria-label="Workspace">
        {sections.map(({ label, icon: Icon }) => <button key={label} aria-current={view === label ? "page" : undefined} onClick={() => go(label)}><Icon size={18} /> <span>{label}</span></button>)}
      </nav>
      <div className="sidebar-account"><div className="staff-avatar">A</div><span><strong>Admin</strong><small>Signed in</small></span>
        <button className="icon-button" onClick={signOut} aria-label="Sign out"><LogOut size={17} /></button>
      </div>
    </aside>
    <main className="workspace">
      <div className="workspace-inner">
        <header className="page-heading">
          <div><div className="page-date"><CalendarDays size={14} /> {date}</div><h1>{view}</h1></div>
          {view === "Employees" && <button className="button primary" onClick={() => setDialog({ kind: "add" })}><UserRoundPlus size={17} /> Add employee</button>}
          {view === "Attendance" && (active
            ? <button className="button primary" onClick={openKiosk} disabled={launching}><ScanFace size={17} /> {launching ? "Opening…" : "Open kiosk"}</button>
            : <button className="button primary" onClick={() => setDialog({ kind: members.length ? "start" : "add" })} disabled={!loaded}><Plus size={17} /> {members.length ? "New session" : "Add employee"}</button>)}
          {monthly && <MonthPicker month={month} onChange={changeMonth} />}
        </header>
        <ErrorText message={error || thisMonth.error} />
        {(!loaded || (monthly && !thisMonth.data && !thisMonth.error)) && <div className="panel loading-panel" role="status">Loading…</div>}
        {loaded && view === "Overview" && <Overview active={active} people={members} report={shown} month={thisMonth.data} previous={lastMonth.data} launching={launching}
          onKiosk={openKiosk} onStart={() => setDialog({ kind: "start" })} onAdd={() => setDialog({ kind: "add" })} onGo={go}
          onEdit={row => shown && setDialog({ kind: "shift", session: shown.session.id, person: row.personId })}
          onSession={id => { go("Attendance"); setSelected(id); }} />}
        {loaded && view === "Employees" && <Employees people={people} onRestore={restore} onEdit={person => setDialog({ kind: "edit", person })}
          onFace={person => setDialog({ kind: "face", person })} onDelete={person => setDialog({ kind: "delete", person })} />}
        {loaded && view === "Attendance" && <Attendance sessions={sessions} report={shown} opened={past} onOpen={setSelected}
          onEdit={row => shown && setDialog({ kind: "shift", session: shown.session.id, person: row.personId })}
          onClose={session => setDialog({ kind: "close", session })} onDelete={session => setDialog({ kind: "delete-session", session })} />}
        {loaded && thisMonth.data && employee && <EmployeeMonthPage data={thisMonth.data} employee={employee} onBack={() => setOpened(undefined)}
          onEditPerson={person => setDialog({ kind: "edit", person })} onChanged={complete}
          onEditShift={(shift, person) => setDialog({ kind: "shift", session: shift.sessionId, person: person.id })} />}
        {loaded && thisMonth.data && !employee && view === "Hours" && <Hours data={thisMonth.data} week={week} onWeek={setWeek} onOpen={item => setOpened(item.person.id)} />}
        {loaded && thisMonth.data && !employee && view === "Payments" && <Payments data={thisMonth.data} onOpen={item => setOpened(item.person.id)} onChanged={complete} />}
      </div>
    </main>
    {status && <div className="toast" role="status"><Check size={17} />{status}</div>}
    {dialog?.kind === "add" && <Modal title="Add employee" wide onClose={close}>
      <EmployeeForm onDone={person => complete(person.name + " added.")} />
    </Modal>}
    {dialog?.kind === "edit" && <Modal title="Edit employee" wide onClose={close}>
      <EmployeeForm person={dialog.person} onDone={person => complete(person.name + " saved.")} />
    </Modal>}
    {dialog?.kind === "face" && <Modal title={"Face photos for " + dialog.person.name} onClose={close}>
      <FaceForm person={dialog.person} onDone={() => complete("Face photos saved.")} />
      {dialog.person.faceEnabled && <button className="button quiet danger-text remove-face" onClick={() => setDialog({ kind: "unenroll", person: dialog.person })}>Remove face data</button>}
    </Modal>}
    {dialog?.kind === "unenroll" && <Modal title={"Remove " + dialog.person.name + "’s face data?"} onClose={close}>
      <ConfirmForm label="Remove face data" danger text="They won't be able to use the kiosk. You can still enter their times yourself." onSubmit={async () => {
        await api("/people/" + dialog.person.id + "/biometrics", { method: "DELETE" });
        complete("Face data removed.");
      }} />
    </Modal>}
    {dialog?.kind === "delete" && <Modal title={"Delete " + dialog.person.name + "?"} onClose={close}>
      <ConfirmForm label="Delete employee" danger text="They leave the directory and the kiosk, and their face data is erased for good. Past attendance and payments stay, so you can still pay them for work already done." onSubmit={async () => {
        await api("/people/" + dialog.person.id, { method: "DELETE" });
        complete(dialog.person.name + " deleted.");
      }} />
    </Modal>}
    {dialog?.kind === "start" && <Modal title="Start a session" onClose={close}>
      <SessionForm people={people} onDone={() => complete("Session started.")} />
    </Modal>}
    {dialog?.kind === "close" && <Modal title="Close this session?" onClose={close}>
      <CloseForm session={dialog.session} onDone={() => { setSelected(undefined); complete("Session closed."); }} />
    </Modal>}
    {dialog?.kind === "delete-session" && <Modal title={"Delete " + dialog.session.name + "?"} onClose={close}>
      <ConfirmForm label="Delete session" danger text={`This erases the attendance and hours of ${dialog.session.present} ${dialog.session.present === 1 ? "person" : "people"} for this session. It can't be undone.`} onSubmit={async () => {
        await api("/sessions/" + dialog.session.id, { method: "DELETE" });
        setSelected(undefined);
        complete("Session deleted.");
      }} />
    </Modal>}
    {dialog?.kind === "shift" && <Modal title="Edit times" onClose={close}>
      <ShiftForm session={dialog.session} person={dialog.person} onDone={complete} />
    </Modal>}
  </div>;
}
