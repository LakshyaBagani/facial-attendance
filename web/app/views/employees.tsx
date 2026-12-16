import { Pencil, RotateCcw, ScanFace, Search, Trash2, UsersRound } from "lucide-react";
import { useState } from "react";
import { formatMoney, payUnits, type Person } from "../api";
import { Empty, Initials } from "../components";

export function matches(person: Person, search: string) {
  return (person.name + " " + person.reference + " " + person.phone).toLowerCase().includes(search.trim().toLowerCase());
}

export function SearchField({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return <label className="search-field"><Search size={17} /><input aria-label={label} placeholder={label} value={value} onChange={event => onChange(event.target.value)} /></label>;
}

export function Employees({ people, onEdit, onFace, onDelete, onRestore }: {
  people: Person[]; onEdit: (person: Person) => void; onFace: (person: Person) => void;
  onDelete: (person: Person) => void; onRestore: (person: Person) => void;
}) {
  const [search, setSearch] = useState("");
  const [showDeleted, setShowDeleted] = useState(false);
  const active = people.filter(person => person.active);
  const deleted = people.length - active.length;
  const shown = (showDeleted ? people : active).filter(person => matches(person, search));

  return <section className="panel">
    <div className="panel-heading wrap-heading"><div><h2>Employee directory</h2><p>{active.length} {active.length === 1 ? "employee" : "employees"}</p></div>
      <div className="button-group wrap-buttons">
        {deleted > 0 && <label className="check-label"><input type="checkbox" checked={showDeleted} onChange={event => setShowDeleted(event.target.checked)} /> Show {deleted} deleted</label>}
        <SearchField value={search} onChange={setSearch} label="Search name, ID or phone" />
      </div>
    </div>
    {shown.length > 0 ? <div className="table-scroll"><table>
      <thead><tr><th>Employee</th><th>ID</th><th>Phone</th><th>Salary</th><th>Kiosk</th><th><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{shown.map(person => <tr key={person.id}>
        <td><div className="person-cell"><Initials name={person.name} /><span><strong>{person.name}</strong>{person.jobTitle && <small>{person.jobTitle}</small>}</span></div></td>
        <td className="monotext">{person.reference}</td>
        <td className="monotext">{person.phone || "—"}</td>
        <td className="monotext">{person.payType ? formatMoney(person.payRate) + " / " + payUnits[person.payType] : "Not set"}</td>
        <td><span className={"pill " + (person.faceEnabled ? "positive" : "neutral")}>{person.faceEnabled ? "Face added" : person.active ? "No face photos" : "Deleted"}</span></td>
        <td className="row-actions">{person.active ? <>
          <button className="icon-button" aria-label={"Edit details for " + person.name} title="Edit details" onClick={() => onEdit(person)}><Pencil size={16} /></button>
          <button className="icon-button" aria-label={"Face photos for " + person.name} title="Face photos" onClick={() => onFace(person)}><ScanFace size={17} /></button>
          <button className="icon-button" aria-label={"Delete " + person.name} title="Delete employee" onClick={() => onDelete(person)}><Trash2 size={16} /></button>
        </> : <button className="button quiet" onClick={() => onRestore(person)}><RotateCcw size={15} /> Restore</button>}</td>
      </tr>)}</tbody>
    </table></div> : search
      ? <Empty title="No matches" text="Search by a different name, ID or phone number." icon={<Search size={23} />} />
      : <Empty title="Your directory is empty" text="Add an employee to start tracking attendance." icon={<UsersRound size={25} />} />}
  </section>;
}
