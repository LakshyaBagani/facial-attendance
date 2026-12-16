"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type Facing = "user" | "environment";

function open(facingMode: ConstrainDOMString) {
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode, width: { ideal: 960 }, height: { ideal: 720 } },
    audio: false,
  });
}

/** Phones run one camera at a time, so this opens the other camera just long enough to ask for it. */
async function askFor(facing: Facing) {
  try {
    const media = await open({ exact: facing });
    media.getTracks().forEach(track => track.stop());
    return true;
  } catch {
    // The device has no such camera, or access was denied. The main camera request reports a denial.
    return false;
  }
}

/** A phone can need a moment to release one camera before it opens another. */
async function openWhenFree(facing: Facing) {
  try {
    return await open({ ideal: facing });
  } catch (error) {
    if (!(error instanceof DOMException) || !["NotReadableError", "AbortError"].includes(error.name)) throw error;
    await new Promise(resolve => setTimeout(resolve, 400));
    return open({ ideal: facing });
  }
}

const opposite = (facing: Facing): Facing => facing === "user" ? "environment" : "user";

export function useCamera() {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const revision = useRef(0);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [facing, setFacing] = useState<Facing>("user");
  const [hasBoth, setHasBoth] = useState(false);
  const asked = useRef(false);

  const disconnect = useCallback(() => {
    revision.current++;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const stop = useCallback(() => {
    disconnect();
    setActive(false);
    setStarting(false);
  }, [disconnect]);

  useEffect(() => disconnect, [disconnect]);

  const start = useCallback(async (next: Facing = facing) => {
    if (stream.current) return;
    const request = ++revision.current;
    setStarting(true);
    setError("");
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera access requires localhost or HTTPS.");
      }
      if (!asked.current) {
        const both = await askFor(opposite(next));
        if (revision.current !== request) return;
        asked.current = true;
        setHasBoth(both);
      }
      const media = await openWhenFree(next);
      if (revision.current !== request || !video.current) {
        media.getTracks().forEach(track => track.stop());
        return;
      }
      stream.current = media;
      setFacing(next);
      video.current.srcObject = media;
      media.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (revision.current !== request) return;
        stop();
        setError("Camera disconnected. Connect it and try again.");
      });
      await video.current.play();
      if (revision.current === request) setActive(true);
    } catch (error) {
      if (revision.current !== request) return;
      stop();
      asked.current = false;
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        setError("Camera access was denied. Allow it in your browser and try again.");
      } else if (error instanceof DOMException && error.name === "NotFoundError") {
        setError("No camera was found. Connect a camera and try again.");
      } else if (error instanceof DOMException && error.name === "NotReadableError") {
        setError("The camera is busy or unavailable. Close other camera apps and try again.");
      } else {
        setError(error instanceof Error ? error.message : "Camera could not start.");
      }
    } finally {
      if (revision.current === request) setStarting(false);
    }
  }, [facing, stop]);

  const flip = useCallback(() => {
    stop();
    void start(opposite(facing));
  }, [facing, start, stop]);

  return { video, active, starting, error, facing, hasBoth, start, stop, flip };
}

export function capture(video: HTMLVideoElement | null, canvas: HTMLCanvasElement) {
  if (!video?.videoWidth || !video.videoHeight || video.readyState < 2) return Promise.resolve(null);
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.88));
}
