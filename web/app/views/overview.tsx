import { ArrowRight, ChevronRight, CircleCheck, ClipboardList, Coffee, LogOut, ScanFace, TriangleAlert, UserRoundX, Wallet, Briefcase } from "lucide-react";
import { formatDate, formatMinutes, formatMoney, formatMonth, type AttendanceRow, type Month, type Person, type Report, type Session } from "../api";
import { Empty, Stat } from "../components";
import { AttendanceTable, shiftState, type ShiftState } from "./attendance";
import { payTotals } from "./payments";

export function Overview({ active, people, report, month, previous, launching, onKiosk, onStart, onAdd, onEdit, onSession, onGo }: {
  active?: Session; people: Person[]; report: Report | null; month: Month | null; previous: Month | null; launching: boolean;
  onKiosk: () => void; onStart: () => void; onAdd: () => void; onEdit: (row: AttendanceRow) => void;
  onSession: (id: number) => void; onGo: (view: "Employees" | "Hours" | "Payments", month?: string) => void;
}) {
  const states = active && report ? report.rows.map(row => shiftState(row, report.session)) : [];
  const count = (state: ShiftState) => states.filter(item => item === state).length;
  const withoutPay = people.filter(person => !person.payType).length;

  const tasks: { text: string; detail: string; go: () => void }[] = [];
  for (const data of [previous, month]) {
    const missing = data?.employees.reduce((sum, employee) => sum + employee.missingCheckouts, 0);
    if (data && missing) tasks.push({ text: missing === 1 ? "1 shift has no check-out" : missing + " shifts have no check-out", detail: formatMonth(data.month) + " hours are incomplete", go: () => onGo("Hours", data.month) });
  }
  if (previous) {
    const { due, unpaid } = payTotals(previous);
    if (unpaid) tasks.push({ text: formatMoney(due) + " still to pay", detail: `${unpaid} ${unpaid === 1 ? "employee" : "employees"} for ${formatMonth(previous.month)}`, go: () => onGo("Payments", previous.month) });
  }
  if (withoutPay) tasks.push({ text: withoutPay === 1 ? "1 employee has no salary set" : withoutPay + " employees have no salary set", detail: "Their pay can't be calculated yet", go: () => onGo("Employees") });

  return <>
    <section className="session-hero" aria-label="Current session">
      <div className="hero-copy">
        <span className="hero-state"><i />{active ? "Session live" : "Kiosk idle"}</span>
        <h2>{active?.name ?? "Start today’s session"}</h2>
        <p>{active ? "Employees check in, take breaks and check out at the kiosk." : people.length ? "Choose who is working, then open the face check-in kiosk." : "Add your first employee to begin."}</p>
        <button className="button hero-button" onClick={active ? onKiosk : people.length ? onStart : onAdd} disabled={launching}>
          {active ? "Open kiosk" : people.length ? "Start session" : "Add employee"} <ArrowRight size={16} />
        </button>
      </div>
      <div className="hero-art" aria-hidden="true"><div className="hero-ring ring-one" /><div className="hero-ring ring-two" /><div className="hero-ring ring-three" /><ScanFace size={104} strokeWidth={1.3} /></div>
    </section>
    {active && report && <section className="stat-grid four" aria-label="Current session status">
      <Stat title="Working now" value={count("working")}><Briefcase size={17} /></Stat>
      <Stat title="On break" value={count("break")}><Coffee size={18} /></Stat>
      <Stat title="Checked out" value={count("out")}><LogOut size={17} /></Stat>
      <Stat title="Not in yet" value={count("pending")}><UserRoundX size={18} /></Stat>
    </section>}
    <div className="overview-layout">
      <section className="panel">
        <div className="panel-heading"><div><h2>{active ? "Live attendance" : "Latest attendance"}</h2>{report && <p>{report.session.name} · {formatDate(report.session.startedAt)}</p>}</div>
          {report && <button className="button quiet" onClick={() => onSession(report.session.id)}>View session <ChevronRight size={16} /></button>}
        </div>
        {report ? <AttendanceTable report={report} onEdit={onEdit} limit={8} /> :
          <Empty title="No attendance yet" text="Check-ins will appear here once you start a session." icon={<ClipboardList size={24} />} />}
      </section>
      <div className="overview-side">
        <section className="panel"><div className="panel-heading"><h2>Needs attention</h2></div>
          {tasks.length ? <ul className="task-list">{tasks.map(task => <li key={task.text + task.detail}><button onClick={task.go}><TriangleAlert size={17} /><span><strong>{task.text}</strong><small>{task.detail}</small></span><ChevronRight size={16} /></button></li>)}</ul>
            : <p className="panel-note muted all-clear"><CircleCheck size={17} /> Nothing to fix right now.</p>}
        </section>
        {month && <section className="panel"><div className="panel-heading"><h2>{formatMonth(month.month)} so far</h2></div>
          <dl className="calculation month-summary">
            <div><dt>Hours worked</dt><dd>{formatMinutes(month.employees.reduce((sum, employee) => sum + employee.workedMinutes, 0))}</dd></div>
            <div><dt>Salaries earned</dt><dd>{formatMoney(month.employees.reduce((sum, employee) => sum + (employee.pay?.total ?? 0), 0))}</dd></div>
          </dl>
          <button className="button quiet summary-link" onClick={() => onGo("Payments", month.month)}><Wallet size={16} /> View payments</button>
        </section>}
      </div>
    </div>
  </>;
}
