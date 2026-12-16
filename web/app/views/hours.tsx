import { Clock3 } from "lucide-react";
import { useState } from "react";
import { formatDay, formatDays, formatMinutes, toWall, weeksOf, type Day, type EmployeeMonth, type Month } from "../api";
import { Empty, Initials } from "../components";
import { SearchField, matches } from "./employees";

const missingCheckout = (day: Day) => day.shifts.some(shift => shift.state === "missing_checkout");

function Cell({ date, day, today }: { date: string | null; day?: Day; today: string }) {
  if (!date) return <td className="day-cell outside" />;
  if (!day) return <td className="day-cell">{date > today ? "" : "—"}</td>;
  const missing = missingCheckout(day);
  const working = day.shifts.some(shift => shift.state === "in_progress");
  return <td className={"day-cell worked" + (missing ? " missing" : working ? " live" : "")}>
    {(day.workedMinutes > 0 || !(missing || working)) && <b>{formatMinutes(day.workedMinutes)}</b>}
    {(missing || working) && <small>{missing ? "No check-out" : "Working"}</small>}
  </td>;
}

export function Hours({ data, week, onWeek, onOpen }: {
  data: Month; week?: number; onWeek: (week: number) => void; onOpen: (employee: EmployeeMonth) => void;
}) {
  const [search, setSearch] = useState("");
  const today = toWall(new Date()).slice(0, 10);
  const weeks = weeksOf(data.month);
  const selected = week ?? Math.max(0, weeks.findIndex(dates => dates.includes(today)));
  const dates = weeks[selected];
  const incomplete = new Set(data.employees.flatMap(employee => employee.days.filter(missingCheckout).map(day => day.date)));
  const shown = data.employees.filter(employee => matches(employee.person, search));

  return <section className="panel" aria-label="Working hours">
    <div className="panel-toolbar">
      <div className="week-tabs" role="group" aria-label="Week">
        {weeks.map((dates, index) => {
          const inMonth = dates.filter(date => date !== null);
          return <button key={index} aria-pressed={index === selected} onClick={() => onWeek(index)}>
            <strong>Week {index + 1}{inMonth.some(date => incomplete.has(date)) && <i title="A check-out is missing"><span className="sr-only">, a check-out is missing</span></i>}</strong>
            <small>{formatDays(inMonth[0], inMonth[inMonth.length - 1])}</small>
          </button>;
        })}
      </div>
      <SearchField value={search} onChange={setSearch} label="Search name, ID or phone" />
    </div>
    {shown.length ? <div className="table-scroll"><table className="timesheet">
      <thead><tr><th>Employee</th>
        {dates.map((date, index) => <th key={index} className={"day-cell" + (index === 6 ? " sunday" : "") + (date === today ? " today" : "")}>{date && formatDay(date)}</th>)}
        <th className="total">Week</th><th className="total">Month</th></tr></thead>
      <tbody>{shown.map(employee => {
        const days = new Map(employee.days.map(day => [day.date, day]));
        const worked = dates.reduce((sum, date) => sum + (date && days.get(date)?.workedMinutes || 0), 0);
        return <tr key={employee.person.id}>
          <td><button className="person-link" onClick={() => onOpen(employee)}><Initials name={employee.person.name} /><span><strong>{employee.person.name}</strong><small>{employee.person.reference}</small></span></button></td>
          {dates.map((date, index) => <Cell key={index} date={date} day={date ? days.get(date) : undefined} today={today} />)}
          <td className="total"><b>{formatMinutes(worked)}</b></td>
          <td className="total"><b>{formatMinutes(employee.workedMinutes)}</b><small>{employee.daysWorked} {employee.daysWorked === 1 ? "day" : "days"}</small></td>
        </tr>;
      })}</tbody>
    </table></div> : <Empty title={search ? "No matches" : "No hours yet"} text={search ? "Search by a different name, ID or phone number." : "Hours appear after employees check in and out."} icon={<Clock3 size={24} />} />}
    {shown.length > 0 && <p className="panel-note muted">Break time is not counted.</p>}
  </section>;
}
