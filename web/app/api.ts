export type Role = "" | "staff" | "kiosk";

export type Person = {
  id: number;
  reference: string;
  name: string;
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

export type AttendanceRow = {
  personId: number;
  reference: string;
  name: string;
  markedAt: string | null;
  method: "face" | "staff" | null;
};

export type Report = {
  session: Session;
  rows: AttendanceRow[];
  audit: { name: string; action: "mark" | "void"; reason: string; recordedAt: string }[];
};

export type Scan = {
  status: "marked" | "already_marked" | "no_face" | "multiple_faces" | "poor_quality" | "busy" | "unknown" | "review" | "idle";
  name?: string;
  markedAt?: string;
};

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

export function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(value));
}
