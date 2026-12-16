import { Banknote, CheckCheck, ChevronRight, Hourglass, WalletCards } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, explain, formatMinutes, formatMoney, json, type EmployeeMonth, type Month } from "../api";
import { Empty, ErrorText, Initials, NumberInput, Stat } from "../components";
import { SearchField, matches } from "./employees";

export function payTotals(data: Month) {
  const paid = data.employees.reduce((sum, employee) => sum + (employee.payment?.amount ?? 0), 0);
  const due = data.employees.reduce((sum, employee) => sum + (employee.payment ? 0 : employee.pay?.total ?? 0), 0);
  return { paid, due, unpaid: data.employees.filter(employee => !employee.payment && employee.pay && employee.pay.total > 0).length };
}

function PayStatus({ employee }: { employee: EmployeeMonth }) {
  if (employee.payment) return <span className="pill positive">Paid</span>;
  if (!employee.pay) return <span className="pill neutral">No salary set</span>;
  if (employee.missingCheckouts) return <span className="pill critical">Check-out missing</span>;
  return employee.pay.total ? <span className="pill warning">Not paid</span> : <span className="pill neutral">Nothing due</span>;
}

export function Payments({ data, onOpen, onChanged }: { data: Month; onOpen: (employee: EmployeeMonth) => void; onChanged: (message: string) => void }) {
  const [search, setSearch] = useState("");
  const shown = data.employees.filter(employee => matches(employee.person, search));
  const totals = payTotals(data);

  return <>
    <section className="stat-grid" aria-label="Salary totals">
      <Stat title="Total salaries" value={formatMoney(totals.paid + totals.due)}><WalletCards size={18} /></Stat>
      <Stat title="Paid" value={formatMoney(totals.paid)}><CheckCheck size={18} /></Stat>
      <Stat title="Still to pay" value={formatMoney(totals.due)}><Hourglass size={18} /></Stat>
    </section>
    <WorkingDays key={data.month + data.workingDays} data={data} onChanged={onChanged} />
    <section className="panel" aria-label="Employee salaries">
      <div className="panel-toolbar"><SearchField value={search} onChange={setSearch} label="Search name, ID or phone" /></div>
      {shown.length ? <div className="table-scroll"><table>
        <thead><tr><th>Employee</th><th>Days</th><th>Hours</th><th>Overtime</th><th>Salary</th><th>Status</th><th><span className="sr-only">Open</span></th></tr></thead>
        <tbody>{shown.map(employee => <tr key={employee.person.id}>
          <td><button className="person-link" onClick={() => onOpen(employee)}><Initials name={employee.person.name} /><span><strong>{employee.person.name}</strong><small>{employee.person.reference}</small></span></button></td>
          <td className="monotext">{employee.daysWorked}</td>
          <td className="monotext">{formatMinutes(employee.workedMinutes)}</td>
          <td className="monotext">{employee.overtimeMinutes ? formatMinutes(employee.overtimeMinutes) : "—"}</td>
          <td className="monotext"><b>{employee.payment ? formatMoney(employee.payment.amount) : employee.pay ? formatMoney(employee.pay.total) : "—"}</b></td>
          <td><PayStatus employee={employee} /></td>
          <td className="row-actions"><button className="icon-button" aria-label={"Open salary for " + employee.person.name} onClick={() => onOpen(employee)}><ChevronRight size={17} /></button></td>
        </tr>)}</tbody>
      </table></div> : <Empty title={search ? "No matches" : "No employees yet"} text={search ? "Search by a different name, ID or phone number." : "Add employees and their salary details first."} icon={<Banknote size={24} />} />}
    </section>
  </>;
}

function WorkingDays({ data, onChanged }: { data: Month; onChanged: (message: string) => void }) {
  const [days, setDays] = useState(String(data.workingDays));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <form className="panel working-days" onSubmit={async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/months/" + data.month, { ...json({ workingDays: Number(days) }), method: "PUT" });
      onChanged("Working days saved.");
    } catch (error) {
      setError(explain(error));
    } finally {
      setBusy(false);
    }
  }}>
    <label htmlFor="working-days"><strong>Working days this month</strong>
      <span className="muted">Monthly salaries are divided by this number. It starts as every day except Sundays ({data.defaultWorkingDays}). Lower it for holidays so nobody loses pay for them.</span></label>
    <div className="button-group"><NumberInput id="working-days" whole value={days} onChange={event => setDays(event.target.value)} required />
      <button className="button secondary" disabled={busy || days === String(data.workingDays)}>Save</button></div>
    <ErrorText message={error} />
  </form>;
}
