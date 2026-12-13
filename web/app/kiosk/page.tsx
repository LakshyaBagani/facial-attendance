"use client";

import { ArrowLeft, CalendarDays, Camera, Check, CircleAlert, Clock3, ScanFace } from "lucide-react";
import { useEffect, useState } from "react";
import { APIError, api, explain, formatTime, type Scan, type Session } from "../api";
import { capture, useCamera } from "../camera";
import { Brand, ErrorText } from "../components";

const prompts: Record<Scan["status"], [string, string]> = {
  marked: ["Attendance marked", "You’re checked in. Please make room for the next person."],
  already_marked: ["Already checked in", "Your attendance is already recorded for this session."],
  no_face: ["Ready to scan", "Look at the camera and center your face in the frame."],
  multiple_faces: ["One person at a time", "Please give the person at the camera some room."],
  poor_quality: ["Move a little closer", "Center your face and make sure it is well lit."],
  busy: ["Scanning", "Hold still for a moment."],
  unknown: ["Face not recognized", "Look straight at the camera or ask staff to check you in."],
  review: ["Please see staff", "Staff can review your attendance for this session."],
  idle: ["Waiting for a session", "Ask staff to start the next session."],
};

export default function Kiosk() {
  const camera = useCamera();
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Scan>();
  const [clock, setClock] = useState("");
  const sessionId = session?.id;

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
    let displayedCheckIn = "";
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
        const next = await api<Scan>("/kiosk/scan?sessionId=" + sessionId, {
          method: "POST", headers: { "Content-Type": "image/jpeg" }, body: frame, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setError("");
        if (next.status === "idle") {
          setSession(null);
          return;
        }
        if (next.status === "marked" || next.status === "already_marked") {
          const checkIn = next.name + " " + next.markedAt;
          if (checkIn !== displayedCheckIn) {
            setResult(next);
            displayedCheckIn = checkIn;
            delay = 1600;
          }
        } else if (next.status !== "busy") {
          displayedCheckIn = "";
          setResult(next);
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
  const confirmed = state === "marked" || state === "already_marked";
  const needsHelp = state === "unknown" || state === "multiple_faces" || state === "poor_quality" || state === "review";
  const [title, description] = scanning ? prompts[state] : !ready
    ? ["Connecting to kiosk", "Checking for an active session."]
    : denied ? ["Kiosk is locked", "Sign in as staff and open the kiosk from an active session."]
    : session ? ["Enable the camera", "The kiosk will start scanning as soon as the camera is ready."]
    : prompts.idle;

  return <main className="kiosk">
    <header className="kiosk-header"><Brand />
      <div className="kiosk-header-actions">
        {clock && <span className="kiosk-clock"><Clock3 size={16} />{clock}</span>}
        <a href="/" className="button secondary"><ArrowLeft size={16} /> Staff sign in</a>
      </div>
    </header>
    <div className="kiosk-wrap">
      <div className="kiosk-heading">
        <div><p className="page-date"><CalendarDays size={15} /> {session ? "Active session" : "Check-in kiosk"}</p><h1>{session?.name ?? "Face check-in"}</h1></div>
        {session && <span className="kiosk-live"><i /> Session live</span>}
      </div>
      <div className="kiosk-grid">
        <section className={"camera-stage" + (scanning ? " scanning" : "") + (confirmed ? " confirmed" : "")} aria-label="Live check-in camera">
          <video ref={camera.video} autoPlay muted playsInline aria-label="Live camera" className={scanning ? "" : "camera-hidden"} />
          <div className="camera-target" aria-hidden="true"><i /><i /><i /><i />{!scanning && <ScanFace size={66} strokeWidth={1.15} />}</div>
          <span className="camera-caption"><i />{scanning ? "Camera on" : "Camera off"}</span>
          {scanning && <button className="button camera-stop" onClick={camera.stop}>Pause camera</button>}
        </section>
        <section className="kiosk-instructions">
          <div className="kiosk-instructions-body">
            <span className={"kiosk-state-icon" + (confirmed ? " is-confirmed" : "")}>{confirmed ? <Check size={28} /> : needsHelp ? <CircleAlert size={26} /> : <ScanFace size={28} />}</span>
            <div aria-live="polite">
              <h2>{title}</h2>
              {confirmed && result?.name && <p className="kiosk-name">{result.name}</p>}
              <p>{description}</p>
            </div>
            <ErrorText message={camera.error || error} />
            {session && !camera.active && <button className="button primary" onClick={camera.start} disabled={camera.starting}><Camera size={18} />{camera.starting ? "Starting camera…" : "Enable camera"}</button>}
          </div>
        </section>
      </div>
    </div>
  </main>;
}
