import { ArrowDownToLine, ArrowLeft, CalendarDays, ChevronRight, Pencil, Trash2, TriangleAlert } from "lucide-react";
import { formatDate, formatMinutes, formatTime, type AttendanceRow, type Report, type Session } from "../api";
import { Empty, Initials } from "../components";

export type ShiftState = "working" | "break" | "out" | "missing" | "pending" | "absent";

export function shiftState(row: AttendanceRow, session: Session): ShiftState {
  if (!row.markedAt) return session.closedAt ? "absent" : "pending";
  if (row.checkedOutAt) return "out";
  if (session.closedAt) return "missing";
  return row.breaks.some(item => !item.endedAt) ? "break" : "working";
}

const stateLabels: Record<ShiftState, [string, string]> = {
  working: ["Working", "positive"], break: ["On break", "warning"], out: ["Checked out", "neutral"],
  missing: ["Check-out missing", "critical"], pending: ["Not in yet", "neutral"], absent: ["Absent", "neutral"],
};
const methods = { face: "Face scan", staff: "Staff", session_close: "Session closed" };

export function AttendanceTable({ report, onEdit, limit }: { report: Report; onEdit: (row: AttendanceRow) => void; limit?: number }) {
  return <div className="table-scroll"><table>
    <thead><tr><th>Employee</th><th>Status</th><th>In</th><th>Out</th><th>Break</th><th>Worked</th><th><span className="sr-only">Actions</span></th></tr></thead>
    <tbody>{report.rows.slice(0, limit).map(row => {
      const [label, tone] = stateLabels[shiftState(row, report.session)];
      const timed = row.markedAt && (row.checkedOutAt || !report.session.closedAt);
      return <tr key={row.personId}>
        <td><div className="person-cell"><Initials name={row.name} /><span><strong>{row.name}</strong><small>{row.reference}</small></span></div></td>
        <td><span className={"pill " + tone}>{label}</span></td>
        <td className="monotext time-cell">{row.markedAt ? <>{formatTime(row.markedAt)}<small>{row.method && methods[row.method]}</small></> : "—"}</td>
        <td className="monotext time-cell">{row.checkedOutAt ? <>{formatTime(row.checkedOutAt)}<small>{row.checkoutMethod && methods[row.checkoutMethod]}</small></> : "—"}</td>
        <td className="monotext">{timed ? formatMinutes(row.breakMinutes) : "—"}</td>
        <td className="monotext"><b>{timed ? formatMinutes(row.workedMinutes) : "—"}</b></td>
        <td className="row-actions"><button className="icon-button" title="Edit times" aria-label={"Edit times for " + row.name} onClick={() => onEdit(row)}><Pencil size={16} /></button></td>
      </tr>;
    })}</tbody>
  </table></div>;
}

const auditLabels = { mark: "Marked present", void: "Attendance removed", edit: "Times changed" };

function SessionPanel({ report, onEdit, onClose, onDelete }: {
  report: Report; onEdit: (row: AttendanceRow) => void; onClose: (session: Session) => void; onDelete: (session: Session) => void;
}) {
  const { session } = report;
  const forgotten = !session.closedAt && Date.now() - new Date(session.startedAt).getTime() > 24 * 60 * 60 * 1000;
  return <section className="panel">
    <div className="panel-heading wrap-heading">
      <div><h2 className="session-title">{session.name} {session.closedAt ? <span className="pill neutral">Closed</span> : <span className="pill positive">Live</span>}</h2>
        <p>{formatDate(session.startedAt)} · Started {formatTime(session.startedAt)} · {session.present} of {session.expected} present</p></div>
      <div className="button-group">
        <a className="button secondary" href={"/api/sessions/" + session.id + "/csv"}><ArrowDownToLine size={16} /> CSV</a>
        {session.closedAt
          ? <button className="button secondary" onClick={() => onDelete(session)}><Trash2 size={16} /> Delete</button>
          : <button className="button secondary" onClick={() => onClose(session)}>Close session</button>}
      </div>
    </div>
    {forgotten && <p className="notice session-notice"><TriangleAlert size={16} /><span>This session has been open for more than a day, so hours are still counting. Close it and enter the time people left.</span></p>}
    <AttendanceTable report={report} onEdit={onEdit} />
    {report.audit.length > 0 && <details className="audit"><summary>Correction history ({report.audit.length})</summary>
      <ul>{report.audit.map((item, index) => <li key={item.recordedAt + index}>
        <strong>{item.name}</strong> · {auditLabels[item.action]}<time>{formatDate(item.recordedAt)} at {formatTime(item.recordedAt)}</time>
        {item.detail && <p>{item.detail}</p>}<p>Reason: {item.reason}</p>
      </li>)}</ul>
    </details>}
  </section>;
}

/** The live session with past sessions below it, or one past session on its own. */
export function Attendance({ sessions, report, opened, onOpen, onEdit, onClose, onDelete }: {
  sessions: Session[]; report: Report | null; opened?: Session; onOpen: (id?: number) => void;
  onEdit: (row: AttendanceRow) => void; onClose: (session: Session) => void; onDelete: (session: Session) => void;
}) {
  const live = sessions.some(session => !session.closedAt);
  const past = sessions.filter(session => session.closedAt);
  const panel = report ? <SessionPanel report={report} onEdit={onEdit} onClose={onClose} onDelete={onDelete} />
    : <div className="panel loading-panel" role="status">Loading…</div>;

  if (opened) return <>
    <button className="text-button back-link" onClick={() => onOpen(undefined)}><ArrowLeft size={16} /> All sessions</button>
    {panel}
  </>;
  if (!sessions.length) return <section className="panel"><Empty title="No sessions yet" text="Start a session to collect attendance." icon={<CalendarDays size={24} />} /></section>;
  return <>
    {live && panel}
    {past.length > 0 && <section className="panel">
      <div className="panel-heading"><h2>Past sessions</h2></div>
      <div className="table-scroll"><table>
        <thead><tr><th>Session</th><th>Date</th><th>Started</th><th>Closed</th><th>Present</th><th><span className="sr-only">Open</span></th></tr></thead>
        <tbody>{past.map(session => {
          const started = formatDate(session.startedAt), closed = formatDate(session.closedAt!);
          return <tr key={session.id}>
            <td><button className="person-link" onClick={() => onOpen(session.id)}><strong>{session.name}</strong></button></td>
            <td className="monotext">{started}</td>
            <td className="monotext">{formatTime(session.startedAt)}</td>
            <td className="monotext time-cell">{formatTime(session.closedAt!)}{closed !== started && <small>{closed}</small>}</td>
            <td className="monotext"><b>{session.present}</b> of {session.expected}</td>
            <td className="row-actions"><button className="icon-button" aria-label={"Open " + session.name + ", " + started} onClick={() => onOpen(session.id)}><ChevronRight size={17} /></button></td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>}
  </>;
}
