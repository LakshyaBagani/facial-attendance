import { ArrowLeft, Banknote, CalendarCheck, Clock3, Coffee, Pencil, RotateCcw, Timer, TriangleAlert } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { APIError, api, explain, formatDate, formatDay, formatMinutes, formatMoney, formatMonth, formatTime, json, payUnits, type EmployeeMonth, type Month, type Pay, type Person, type Shift } from "../api";
import { ErrorText, Initials, NumberInput, Stat } from "../components";

/** Loads a month and keeps it current. version changes after every edit. */
export function useMonth(month: string, version: number, onExpired: () => void) {
  const [data, setData] = useState<Month | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const next = await api<Month>("/months/" + month, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setData(next);
        setError("");
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof APIError && [401, 403].includes(error.status)) onExpired();
        else setError(explain(error));
      }
    }
    void load();
    const timer = window.setInterval(load, 30000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [month, version, onExpired]);
  return { data: data?.month === month ? data : null, error };
}

/** Everything about one employee's month: days, hours, and the salary they add up to. */
export function EmployeeMonthPage({ data, employee, onBack, onEditPerson, onEditShift, onChanged }: {
  data: Month; employee: EmployeeMonth; onBack: () => void; onEditPerson: (person: Person) => void;
  onEditShift: (shift: Shift, person: Person) => void; onChanged: (message: string) => void;
}) {
  const { person } = employee;
  const facts = [person.jobTitle, person.phone, person.email, person.joinedOn && "Joined " + formatDate(person.joinedOn + "T12:00Z")].filter(Boolean);
  return <>
    <button className="text-button back-link" onClick={onBack}><ArrowLeft size={16} /> All employees</button>
    <section className="panel employee-card">
      <Initials name={person.name} />
      <div><h2>{person.name} <span className="pill neutral">{person.reference}</span></h2><p className="muted">{facts.join(" · ") || "No contact details yet"}</p></div>
      {person.active && <button className="button secondary" onClick={() => onEditPerson(person)}><Pencil size={15} /> Edit details</button>}
    </section>
    <section className="stat-grid four" aria-label={"Totals for " + formatMonth(data.month)}>
      <Stat title="Days worked" value={employee.daysWorked}><CalendarCheck size={18} /></Stat>
      <Stat title="Working hours" value={formatMinutes(employee.workedMinutes)}><Clock3 size={18} /></Stat>
      <Stat title="Break time" value={formatMinutes(employee.breakMinutes)}><Coffee size={18} /></Stat>
      <Stat title="Overtime" value={formatMinutes(employee.overtimeMinutes)}><Timer size={18} /></Stat>
    </section>
    <div className="month-layout">
      <section className="panel">
        <div className="panel-heading"><h2>Daily hours</h2></div>
        {employee.days.length ? <div className="table-scroll"><table>
          <thead><tr><th>Day</th><th>In</th><th>Out</th><th>Break</th><th>Worked</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{employee.days.flatMap(day => day.shifts.map((shift, index) => <tr key={shift.sessionId}>
            <td>{index === 0 && <strong>{formatDay(day.date)}</strong>}{day.shifts.length > 1 && <small className="muted">{shift.session}</small>}</td>
            <td className="monotext">{formatTime(shift.checkIn)}</td>
            <td className="monotext">{shift.checkOut ? <span title={shift.autoCheckout ? "Set when the session was closed" : undefined}>{formatTime(shift.checkOut)}{shift.autoCheckout && " *"}</span>
              : <span className={"pill " + (shift.state === "in_progress" ? "positive" : "critical")}>{shift.state === "in_progress" ? "Working" : "Missing"}</span>}</td>
            <td className="monotext">{shift.checkOut ? formatMinutes(shift.breakMinutes) : "—"}</td>
            <td className="monotext"><b>{shift.checkOut ? formatMinutes(shift.workedMinutes) : "—"}</b></td>
            <td className="row-actions"><button className="icon-button" title="Edit times" aria-label={"Edit times for " + formatDay(day.date)} onClick={() => onEditShift(shift, person)}><Pencil size={15} /></button></td>
          </tr>))}</tbody>
        </table></div> : <p className="panel-note muted">No attendance in {formatMonth(data.month)}.</p>}
        {employee.days.some(day => day.shifts.some(shift => shift.autoCheckout)) && <p className="panel-note muted">* Check-out was set when the session was closed. Check it before paying.</p>}
      </section>
      <SalaryPanel key={employee.payment?.id ?? "due-" + employee.pay?.total} month={data.month} employee={employee} onEditPerson={onEditPerson} onChanged={onChanged} />
    </div>
  </>;
}

function Calculation({ pay }: { pay: Pay }) {
  const worked = formatMinutes(pay.regularMinutes), day = formatMinutes(pay.minutesPerDay);
  const base = {
    monthly: `${formatMoney(pay.rate)} × ${worked} ÷ ${formatMinutes(pay.minutesPerDay * pay.workingDays)} (${pay.workingDays} days of ${day})`,
    daily: `${formatMoney(pay.rate)} × ${worked} ÷ ${day}`,
    hourly: `${formatMoney(pay.rate)} × ${worked}`,
  }[pay.type];
  return <dl className="calculation">
    <div><dt>Pay for hours worked<small>{base}</small></dt><dd>{formatMoney(pay.base)}</dd></div>
    {pay.overtimeMinutes > 0 && <div><dt>Overtime<small>{pay.overtimeRate ? `${formatMoney(pay.overtimeRate)} × ${formatMinutes(pay.overtimeMinutes)}` : `${formatMinutes(pay.overtimeMinutes)}, no overtime rate set`}</small></dt><dd>{formatMoney(pay.overtime)}</dd></div>}
    <div className="calculation-total"><dt>Salary</dt><dd>{formatMoney(pay.total)}</dd></div>
  </dl>;
}

function SalaryPanel({ month, employee, onEditPerson, onChanged }: {
  month: string; employee: EmployeeMonth; onEditPerson: (person: Person) => void; onChanged: (message: string) => void;
}) {
  const { pay, payment, person } = employee;
  const [amount, setAmount] = useState(pay ? String(pay.total / 100) : "");
  const [undoing, setUndoing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const differs = pay !== null && Math.round(Number(amount) * 100) !== pay.total;

  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError("");
    try {
      await action();
      onChanged(message);
    } catch (error) {
      setError(explain(error));
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel salary-panel">
    <div className="panel-heading"><div><h2>Salary</h2><p>{person.payType ? formatMoney(person.payRate) + " per " + payUnits[person.payType] : formatMonth(month)}</p></div>
      {payment ? <span className="pill positive">Paid</span> : pay && <span className="pill warning">Not paid</span>}</div>
    <div className="salary-body">
      {(employee.missingCheckouts > 0 || employee.inProgress > 0) && <p className="notice"><TriangleAlert size={16} /><span>
        {employee.missingCheckouts > 0 && `${employee.missingCheckouts} ${employee.missingCheckouts === 1 ? "shift has" : "shifts have"} no check-out time and ${employee.missingCheckouts === 1 ? "is" : "are"} not counted. Add the time under Daily hours. `}
        {employee.inProgress > 0 && "A shift is still in progress and will count after check-out."}</span></p>}
      {!pay && !payment && <><p className="muted">Add how {person.name} is paid to calculate their salary.</p>
        {person.active && <button className="button primary" onClick={() => onEditPerson(person)}>Add salary details</button>}</>}
      {payment ? <>
        <dl className="calculation">
          <div><dt>Calculated salary<small>{payment.daysWorked} days, {formatMinutes(payment.workedMinutes)}</small></dt><dd>{formatMoney(payment.calculated)}</dd></div>
          <div className="calculation-total"><dt>Paid on {formatDate(payment.paidAt)}</dt><dd>{formatMoney(payment.amount)}</dd></div>
        </dl>
        {payment.note && <p className="muted">Note: {payment.note}</p>}
        {pay && pay.total !== payment.calculated && <p className="notice"><TriangleAlert size={16} /><span>Hours or pay details changed after this payment. The salary would now be {formatMoney(pay.total)}.</span></p>}
        <ErrorText message={error} />
        {undoing ? <div className="button-group"><button className="button danger" disabled={busy} onClick={() => run(() => api("/payments/" + payment.id, { method: "DELETE" }), "Payment undone.")}>Undo this payment</button>
          <button className="button quiet" disabled={busy} onClick={() => setUndoing(false)}>Keep it</button></div>
          : <button className="button quiet undo-button" onClick={() => setUndoing(true)}><RotateCcw size={15} /> Undo payment</button>}
      </> : pay && <>
        <Calculation pay={pay} />
        <form className="form-stack" onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const note = new FormData(event.currentTarget).get("note");
          void run(() => api("/months/" + month + "/payments", json({
            personID: person.id, calculated: pay.total, amount: Math.round(Number(amount) * 100), note,
          })), person.name + " marked as paid.");
        }}>
          <label>Amount paid<NumberInput value={amount} onChange={event => setAmount(event.target.value)} required /></label>
          <label>Note<input name="note" maxLength={300} placeholder={differs ? "Why the amount is different" : "Optional"} required={differs} /></label>
          <ErrorText message={error} />
          <button className="button primary" disabled={busy}><Banknote size={17} /> {busy ? "Saving…" : "Mark as paid"}</button>
        </form>
      </>}
    </div>
  </section>;
}
