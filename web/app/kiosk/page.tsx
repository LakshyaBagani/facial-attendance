"use client";

import { ArrowLeft, CalendarDays, Camera, Check, CircleAlert, Clock3, Coffee, LogIn, LogOut, Play, ScanFace, SwitchCamera } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { APIError, api, explain, formatMinutes, formatTime, type KioskAction, type Scan, type Session } from "../api";
import { capture, useCamera } from "../camera";
import { Brand, ErrorText } from "../components";

const prompts: Record<Scan["status"], [string, string]> = {
  marked: ["Checked in", "Your working time has started."],
  break_started: ["Break started", "Tap End break and scan again when you’re back."],
  break_ended: ["Break ended", "Your working time is running again."],
  checked_out: ["Checked out", "Your shift is finished."],
  already_marked: ["Already checked in", "Tap Start break or Check out, then scan again."],
  on_break: ["You’re on a break", "Tap End break, then scan again."],
  not_on_break: ["You’re not on a break", "Tap Start break or Check out, then scan again."],
  already_out: ["Already checked out", "Ask staff if this needs to change."],
  not_checked_in: ["You haven’t checked in", "Tap Check in, or ask staff to add the time you started."],
  no_face: ["Ready to scan", "Look at the camera and center your face in the frame."],
  multiple_faces: ["One person at a time", "Please give the person at the camera some room."],
  poor_quality: ["Move a little closer", "Center your face and make sure it is well lit."],
  busy: ["Scanning", "Hold still for a moment."],
  unknown: ["Face not recognized", "Look straight at the camera or ask staff to check you in."],
  review: ["Please see staff", "Staff can review your attendance for this session."],
  idle: ["Waiting for a session", "Ask staff to start the next session."],
};

const actions: { value: KioskAction; label: string; icon: typeof LogIn }[] = [
  { value: "in", label: "Check in", icon: LogIn },
  { value: "break_start", label: "Start break", icon: Coffee },
  { value: "break_end", label: "End break", icon: Play },
  { value: "out", label: "Check out", icon: LogOut },
];
const recorded: Scan["status"][] = ["marked", "break_started", "break_ended", "checked_out"];
const attention: Scan["status"][] = ["unknown", "multiple_faces", "poor_quality", "review", "not_checked_in", "on_break", "not_on_break", "already_out"];
// A recorded scan stays on screen this long while the same person is still in front of the camera.
const holdTime = 4000;
// An action nobody completes falls back to check in.
const actionTimeout = 20000;

export default function Kiosk() {
  const camera = useCamera();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Scan>();
  const [clock, setClock] = useState("");
  const [action, setAction] = useState<KioskAction>("in");
  const chosen = useRef<KioskAction>("in");
  const held = useRef<{ name?: string; until: number }>({ until: 0 });
  const sessionId = session?.id;

  function choose(next: KioskAction) {
    chosen.current = next;
    held.current = { until: 0 };
    setAction(next);
    setResult(undefined);
  }

  useEffect(() => {
    if (action === "in") return;
    const timer = window.setTimeout(() => choose("in"), actionTimeout);
    return () => window.clearTimeout(timer);
  }, [action]);

  useEffect(() => {
    const tick = () => setClock(formatTime(new Date().toISOString()));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function load() {
      if (inFlight) return;
      inFlight = true;
      try {
        const current = await api<Session | null>("/kiosk/session", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setSession(current);
        setReady(true);
        setDenied(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof APIError && [401, 403].includes(error.status)) {
          setDenied(true);
          setReady(true);
          setSession(null);
        } else {
          setError(explain(error));
        }
      } finally {
        inFlight = false;
      }
    }
    void load();
    const timer = window.setInterval(load, 3500);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    setResult(undefined);
    if (!camera.active || !sessionId) return;
    const controller = new AbortController();
    const canvas = document.createElement("canvas");
    let timer: number;
    async function scan() {
      if (controller.signal.aborted) return;
      let delay = 325;
      try {
        const frame = await capture(camera.video.current, canvas);
        if (controller.signal.aborted) return;
        if (!frame) {
          timer = window.setTimeout(scan, delay);
          return;
        }
        const used = chosen.current;
        const next = await api<Scan>("/kiosk/scan?sessionId=" + sessionId + "&action=" + used, {
          method: "POST", headers: { "Content-Type": "image/jpeg" }, body: frame, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setError("");
        if (next.status === "idle") {
          setSession(null);
          return;
        }
        if (recorded.includes(next.status)) {
          // Only this scan used the action. The next person starts from check in.
          if (used === chosen.current) {
            chosen.current = "in";
            setAction("in");
          }
          held.current = { name: next.name, until: Date.now() + holdTime };
          setResult(next);
          delay = 1600;
        } else if (next.status !== "busy" && used === chosen.current) {
          const samePerson = !next.name || next.name === held.current.name;
          if (Date.now() > held.current.until || !samePerson) setResult(next);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof APIError && [401, 403].includes(error.status)) {
          setDenied(true);
          setSession(null);
          return;
        }
        setError(explain(error));
        delay = 1600;
      }
      timer = window.setTimeout(scan, delay);
    }
    void scan();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [camera.active, camera.video, sessionId]);

  useEffect(() => {
    if (denied || (ready && !sessionId)) camera.stop();
  }, [camera.stop, denied, ready, sessionId]);

  const scanning = camera.active && Boolean(session);
  const state = scanning ? result?.status ?? "no_face" : "idle";
  const confirmed = recorded.includes(state);
  const needsHelp = attention.includes(state);
  const [title, description] = scanning ? prompts[state] : !ready
    ? ["Connecting to kiosk", "Checking for an active session."]
    : denied ? ["Sign-in expired", "Tap Back, sign in again, then open the kiosk."]
    : session ? ["Enable the camera", "Allow the front and back cameras when your browser asks. Scanning starts by itself."]
    : prompts.idle;

  return <main className="kiosk">
    <header className="kiosk-header"><Brand />
      <div className="kiosk-header-actions">
        {clock && <span className="kiosk-clock"><Clock3 size={16} />{clock}</span>}
        <a href="/" className="button secondary"><ArrowLeft size={16} /> Back</a>
      </div>
    </header>
    <div className="kiosk-wrap">
      <div className="kiosk-heading">
        <div><p className="page-date"><CalendarDays size={15} /> {session ? "Active session" : "Check-in kiosk"}</p><h1>{session?.name ?? "Face check-in"}</h1></div>
        {session && <span className="kiosk-live"><i /> Session live</span>}
      </div>
      {session && <div className="kiosk-actions" role="group" aria-label="What do you want to record?">
        {actions.map(({ value, label, icon: Icon }) => <button key={value} aria-pressed={action === value} onClick={() => choose(value)}><Icon size={20} /> {label}</button>)}
      </div>}
      <div className="kiosk-grid">
        <section className={"camera-stage" + (scanning ? " scanning" : "") + (confirmed ? " confirmed" : "")} aria-label="Live check-in camera">
          <video ref={camera.video} autoPlay muted playsInline aria-label="Live camera" className={(scanning ? "" : "camera-hidden") + (camera.facing === "environment" ? " back-camera" : "")} />
          <div className="camera-target" aria-hidden="true"><i /><i /><i /><i />{!scanning && <ScanFace size={66} strokeWidth={1.15} />}</div>
          <span className="camera-caption"><i />{scanning ? "Camera on" : "Camera off"}</span>
          {scanning && camera.hasBoth && <button className="button camera-flip" onClick={camera.flip}><SwitchCamera size={15} /> {camera.facing === "user" ? "Back camera" : "Front camera"}</button>}
          {scanning && <button className="button camera-stop" onClick={camera.stop}>Pause camera</button>}
        </section>
        <section className="kiosk-instructions">
          <div className="kiosk-instructions-body">
            <span className={"kiosk-state-icon" + (confirmed ? " is-confirmed" : "")}>{confirmed ? <Check size={28} /> : needsHelp ? <CircleAlert size={26} /> : <ScanFace size={28} />}</span>
            <div aria-live="polite">
              <h2>{title}</h2>
              {scanning && result?.name && <p className="kiosk-name">{result.name}{confirmed && result.at ? " · " + formatTime(result.at) : ""}</p>}
              <p>{state === "checked_out" && result ? "You worked " + formatMinutes(result.workedMinutes ?? 0) + ". " : ""}{description}</p>
            </div>
            <ErrorText message={camera.error || error} />
            {session && !camera.active && <button className="button primary" onClick={() => camera.start()} disabled={camera.starting}><Camera size={18} />{camera.starting ? "Starting camera…" : "Enable camera"}</button>}
          </div>
        </section>
      </div>
    </div>
  </main>;
}
