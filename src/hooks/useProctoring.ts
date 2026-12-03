"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  extractHeadPoseFromMatrix,
  MovementAnomalyDetector,
} from "@/lib/proctoring/detector";
import type {
  ProctoringFlagEvent,
  ProctoringLogItem,
} from "@/lib/proctoring/types";

export type ProctoringStatus =
  | "idle"
  | "requesting_camera"
  | "active"
  | "camera_denied"
  | "camera_disconnected"
  | "error";

interface UseProctoringOptions {
  sessionId: string;
  enabled: boolean;
  chunkDurationMs?: number;
  sampleIntervalMs?: number;
}

const MEDIAPIPE_WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm";
const FACE_LANDMARKER_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

function computeAverageBrightness(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): number {
  const { data } = ctx.getImageData(0, 0, width, height);
  let total = 0;
  const pixelCount = width * height;
  for (let i = 0; i < data.length; i += 4) {
    total += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return pixelCount > 0 ? total / pixelCount : 0;
}

export function useProctoring({
  sessionId,
  enabled,
  chunkDurationMs = 10_000,
  sampleIntervalMs = 350,
}: UseProctoringOptions) {
  const [status, setStatus] = useState<ProctoringStatus>("idle");
  const [isRecording, setIsRecording] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [recentFlags, setRecentFlags] = useState<ProctoringLogItem[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const detectorRef = useRef<MovementAnomalyDetector | null>(null);
  const chunkIndexRef = useRef(0);
  const startedAtRef = useRef<number>(Date.now());
  const supabaseRef = useRef(createClient());

  const captureSnapshotBlob = useCallback(async (): Promise<Blob | null> => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return null;

    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = Math.round((video.videoHeight / video.videoWidth) * 320);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.72);
    });
  }, []);

  const reportFlag = useCallback(
    async (flag: ProctoringFlagEvent) => {
      let snapshotPath: string | undefined;

      if (flag.severity !== "low") {
        try {
          const blob = await captureSnapshotBlob();
          if (blob) {
            const path = `${sessionId}/${Date.now()}-${flag.eventType.toLowerCase()}.jpg`;
            const { error } = await supabaseRef.current.storage
              .from("proctoring-snapshots")
              .upload(path, blob, { contentType: "image/jpeg", upsert: false });
            if (!error) {
              snapshotPath = path;
            }
          }
        } catch {
          // Non-fatal: still log the event even if snapshot upload fails
        }
      }

      const payload: ProctoringFlagEvent = {
        ...flag,
        ...(snapshotPath ? { snapshotPath } : {}),
      };

      const optimisticItem: ProctoringLogItem = {
        ...payload,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
      };
      setRecentFlags((prev) => [optimisticItem, ...prev].slice(0, 20));

      try {
        await fetch(`/api/sessions/${sessionId}/proctoring/events`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ events: [payload] }),
        });
      } catch {
        // Keep UI resilient if network drops momentarily
      }
    },
    [captureSnapshotBlob, sessionId]
  );

  const uploadRecordingChunk = useCallback(
    async (blob: Blob, chunkIndex: number) => {
      if (blob.size === 0) return;
      const mimeType = blob.type || "video/webm";
      const ext = mimeType.includes("mp4") ? "mp4" : "webm";
      const storagePath = `${sessionId}/chunk-${String(chunkIndex).padStart(4, "0")}.${ext}`;

      try {
        const { error } = await supabaseRef.current.storage
          .from("proctoring-recordings")
          .upload(storagePath, blob, { contentType: mimeType, upsert: true });

        if (!error) {
          await fetch(`/api/sessions/${sessionId}/proctoring/recordings`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chunkIndex,
              storagePath,
              mimeType,
              durationMs: chunkDurationMs,
              sizeBytes: blob.size,
            }),
          });
        }
      } catch {
        // Non-fatal chunk upload failure
      }
    },
    [chunkDurationMs, sessionId]
  );

  const stopProctoring = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    setIsRecording(false);
    setStatus("idle");
  }, []);

  useEffect(() => {
    if (!enabled) {
      stopProctoring();
      return;
    }

    let cancelled = false;
    let intervalId: number | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let faceLandmarker: any = null;

    async function start() {
      setStatus("requesting_camera");
      setErrorMessage(null);
      startedAtRef.current = Date.now();
      detectorRef.current = new MovementAnomalyDetector(startedAtRef.current);

      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus("error");
        setErrorMessage("Camera API is not supported in this browser.");
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
          audio: false,
        });
      } catch (err) {
        if (cancelled) return;
        setStatus("camera_denied");
        setErrorMessage(
          err instanceof Error ? err.message : "Camera permission was denied."
        );
        await reportFlag({
          eventType: "CAMERA_PERMISSION_DENIED",
          severity: "high",
          confidence: 1,
          sessionOffsetMs: 0,
          metadata: { reason: err instanceof Error ? err.message : "denied" },
        });
        return;
      }

      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }

      // Detect if candidate unplugs camera or revokes permission mid-session
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (cancelled) return;
          setStatus("camera_disconnected");
          setIsRecording(false);
          void reportFlag({
            eventType: "CAMERA_DISCONNECTED",
            severity: "high",
            confidence: 1,
            sessionOffsetMs: Date.now() - startedAtRef.current,
            metadata: { label: videoTrack.label },
          });
        };
      }

      // Start chunked MediaRecorder
      try {
        const preferredMime = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
          ? "video/webm;codecs=vp8"
          : MediaRecorder.isTypeSupported("video/webm")
            ? "video/webm"
            : "";

        const recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            const idx = chunkIndexRef.current++;
            void uploadRecordingChunk(ev.data, idx);
          }
        };

        recorder.start(chunkDurationMs);
        recorderRef.current = recorder;
        setIsRecording(true);
      } catch {
        // Recording unsupported, continue with live CV detection
      }

      setStatus("active");

      // Lazily load MediaPipe FaceLandmarker in browser
      try {
        const vision = await import("@mediapipe/tasks-vision");
        const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
        if (cancelled) return;

        faceLandmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath: FACE_LANDMARKER_MODEL_URL,
            delegate: "GPU",
          },
          runningMode: "VIDEO",
          numFaces: 3,
          outputFacialTransformationMatrixes: true,
        });
        if (!cancelled) setModelReady(true);
      } catch {
        // Fall back to brightness-only camera-blocked detection if WASM/CDN fails
        if (!cancelled) setModelReady(false);
      }

      // Sample frames for movement & pose anomalies
      const sampleCanvas = document.createElement("canvas");
      sampleCanvas.width = 64;
      sampleCanvas.height = 48;
      const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });

      intervalId = window.setInterval(() => {
        const video = videoRef.current;
        const detector = detectorRef.current;
        if (!video || !detector || video.readyState < 2) return;

        const nowMs = Date.now();
        let brightness = 128;
        if (sampleCtx) {
          sampleCtx.drawImage(video, 0, 0, sampleCanvas.width, sampleCanvas.height);
          brightness = computeAverageBrightness(
            sampleCtx,
            sampleCanvas.width,
            sampleCanvas.height
          );
        }

        let faceCount = 1;
        let headPose = null;
        let nosePoint: { x: number; y: number } | null = null;

        if (faceLandmarker) {
          try {
            const result = faceLandmarker.detectForVideo(video, performance.now());
            const landmarks = result.faceLandmarks ?? [];
            faceCount = landmarks.length;

            if (faceCount >= 1) {
              // Landmark 1 is the nose tip in MediaPipe FaceMesh
              const nose = landmarks[0]?.[1];
              if (nose) {
                nosePoint = { x: nose.x, y: nose.y };
              }
              const matrix = result.facialTransformationMatrixes?.[0]?.data;
              if (matrix) {
                headPose = extractHeadPoseFromMatrix(matrix);
              }
            }
          } catch {
            // Skip transient frame inference error
          }
        }

        const flags = detector.evaluate({
          timestampMs: nowMs,
          faceCount,
          headPose,
          nosePoint,
          frameBrightness: brightness,
        });

        for (const flag of flags) {
          void reportFlag(flag);
        }
      }, sampleIntervalMs);
    }

    void start();

    return () => {
      cancelled = true;
      if (intervalId !== null) window.clearInterval(intervalId);
      if (faceLandmarker?.close) {
        try {
          faceLandmarker.close();
        } catch {
          // ignore
        }
      }
      stopProctoring();
    };
  }, [enabled, chunkDurationMs, sampleIntervalMs, reportFlag, stopProctoring, uploadRecordingChunk]);

  return {
    videoRef,
    status,
    isRecording,
    modelReady,
    recentFlags,
    errorMessage,
    stopProctoring,
  };
}
