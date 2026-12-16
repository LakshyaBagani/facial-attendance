export type Role = "" | "staff";

export type PayType = "hourly" | "daily" | "monthly";

// Money is in minor units (paise for INR).
export type Details = {
  reference: string;
  name: string;
  phone: string;
  email: string;
  jobTitle: string;
  joinedOn: string;
  address: string;
  emergencyContact: string;
  payType: PayType | "";
  payRate: number;
  overtimeRate: number;
  minutesPerDay: number;
};

export type Person = Details & {
  id: number;
  active: boolean;
  faceEnabled: boolean;
  enrolledAt: string;
};

export type Session = {
  id: number;
  name: string;
  startedAt: string;
  closedAt: string | null;
  expected: number;
  present: number;
};

export type Break = { startedAt: string; endedAt: string | null };

export type AttendanceRow = {
  personId: number;
  reference: string;
  name: string;
  markedAt: string | null;
  method: "face" | "staff" | null;
  checkedOutAt: string | null;
  checkoutMethod: "face" | "staff" | "session_close" | null;
  breaks: Break[];
  workedMinutes: number;
  breakMinutes: number;
};

export type Report = {
  session: Session;
  rows: AttendanceRow[];
  audit: { name: string; action: "mark" | "void" | "edit"; reason: string; detail: string; recordedAt: string }[];
};

export type KioskAction = "in" | "break_start" | "break_end" | "out";

export type Scan = {
  status: "marked" | "break_started" | "break_ended" | "checked_out"
    | "already_marked" | "on_break" | "not_on_break" | "already_out" | "not_checked_in"
    | "no_face" | "multiple_faces" | "poor_quality" | "busy" | "unknown" | "review" | "idle";
  name?: string;
  at?: string;
  workedMinutes?: number;
};

export type Shift = {
  sessionId: number;
  session: string;
  checkIn: string;
  checkOut: string | null;
  state: "complete" | "in_progress" | "missing_checkout";
  autoCheckout: boolean;
  workedMinutes: number;
  breakMinutes: number;
};

export type Day = { date: string; workedMinutes: number; breakMinutes: number; shifts: Shift[] };

export type Pay = {
  type: PayType;
  rate: number;
  overtimeRate: number;
  minutesPerDay: number;
  workingDays: number;
  regularMinutes: number;
  overtimeMinutes: number;
  base: number;
  overtime: number;
  total: number;
};

export type Payment = {
  id: number;
  daysWorked: number;
  workedMinutes: number;
  calculated: number;
  amount: number;
  note: string;
  paidAt: string;
};

export type EmployeeMonth = {
  person: Person;
  days: Day[];
  daysWorked: number;
  workedMinutes: number;
  breakMinutes: number;
  overtimeMinutes: number;
  missingCheckouts: number;
  inProgress: number;
  pay: Pay | null;
  payment: Payment | null;
};

export type Month = { month: string; workingDays: number; defaultWorkingDays: number; employees: EmployeeMonth[] };

export class APIError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch("/api" + path, { ...init, cache: "no-store" });
  if (response.status === 204) return undefined as T;
  const body = response.headers.get("Content-Type")?.includes("application/json")
    ? await response.json()
    : null;
  if (!response.ok) throw new APIError(response.status, body?.error ?? "Unable to reach the attendance service.");
  return body as T;
}

export function json(value: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  };
}

export function explain(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

// The server decides which day a shift belongs to, so staff pages show times on the same business clock.
// The kiosk never sets this and uses the device clock.
let timeZone: string | undefined;
let currency = "INR";
export function configure(settings: { timezone: string; currency: string }) {
  timeZone = settings.timezone;
  currency = settings.currency;
}

export function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone }).format(new Date(value));
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone }).format(new Date(value));
}

/** Formats a calendar date such as 2026-12-01, which has no time zone. */
export function formatDay(date: string) {
  return new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(date + "T00:00Z"));
}

/** Formats the first and last calendar date of a range: 14 – 20 Dec. */
export function formatDays(first: string, last: string) {
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" }).formatRange(new Date(first + "T00:00Z"), new Date(last + "T00:00Z"));
}

/** Splits a month into Monday to Sunday weeks. Days that belong to another month are null. */
export function weeksOf(month: string) {
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const skipped = (new Date(month + "-01T00:00Z").getUTCDay() + 6) % 7;
  return Array.from({ length: Math.ceil((skipped + days) / 7) }, (_, week) => Array.from({ length: 7 }, (_, index) => {
    const day = week * 7 + index - skipped + 1;
    return day >= 1 && day <= days ? month + "-" + String(day).padStart(2, "0") : null;
  }));
}

/** The business clock in the form a datetime-local input uses: 2026-12-01T09:30. */
export function toWall(value: string | Date) {
  return new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(value)).replace(" ", "T");
}

export function currentMonth() {
  return toWall(new Date()).slice(0, 7);
}

export function shiftMonth(month: string, by: number) {
  const date = new Date(month + "-01T00:00Z");
  date.setUTCMonth(date.getUTCMonth() + by);
  return date.toISOString().slice(0, 7);
}

export function formatMonth(month: string) {
  return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(month + "-01T00:00Z"));
}

export function formatMinutes(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return (hours ? hours + "h " : "") + (minutes % 60 || !hours ? (minutes % 60) + "m" : "").trim() || "0m";
}

export function formatMoney(amount: number) {
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : undefined, {
    style: "currency", currency, minimumFractionDigits: amount % 100 ? 2 : 0, maximumFractionDigits: 2,
  }).format(amount / 100);
}

export const payUnits: Record<PayType, string> = { hourly: "hour", daily: "day", monthly: "month" };
