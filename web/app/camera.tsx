"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export function useCamera() {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const revision = useRef(0);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");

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

  const start = useCallback(async () => {
    if (stream.current) return;
    const request = ++revision.current;
    setStarting(true);
    setError("");
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera access requires localhost or HTTPS.");
      }
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 720 } },
        audio: false,
      });
      if (revision.current !== request || !video.current) {
        media.getTracks().forEach(track => track.stop());
        return;
      }
      stream.current = media;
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
  }, [stop]);

  return { video, active, starting, error, start, stop };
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
