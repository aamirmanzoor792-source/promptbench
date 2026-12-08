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
  | "requesting_media"
  | "active"
  | "permission_denied"
  | "disconnected"
  | "insecure_context"
  | "error";

interface UseProctoringOptions {
  sessionId: string;
  enabled: boolean;
  chunkDurationMs?: number;
  sampleIntervalMs?: number;
  trackAudioLevel?: boolean;
}

const MEDIAPIPE_WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm";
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
  sampleIntervalMs = 600,
  trackAudioLevel = true,
}: UseProctoringOptions) {
  const [status, setStatus] = useState<ProctoringStatus>("idle");
  const [isRecording, setIsRecording] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [recentFlags, setRecentFlags] = useState<ProctoringLogItem[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const detectorRef = useRef<MovementAnomalyDetector | null>(null);
  const chunkIndexRef = useRef(0);
  const startedAtRef = useRef<number>(Date.now());
  const supabaseRef = useRef(createClient());
  const trackAudioLevelRef = useRef(trackAudioLevel);
  trackAudioLevelRef.current = trackAudioLevel;

  const bindStreamToVideo = useCallback(
    (el: HTMLVideoElement | null, stream: MediaStream | null) => {
      if (!el || !stream) return;
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      if (el.paused) {
        void el.play().catch(() => {});
      }
    },
    []
  );

  const videoRef = useCallback(
    (el: HTMLVideoElement | null) => {
      videoElRef.current = el;
      if (el && streamRef.current) {
        bindStreamToVideo(el, streamRef.current);
      }
    },
    [bindStreamToVideo]
  );

  const retry = useCallback(() => {
    setRetryToken((n) => n + 1);
  }, []);

  const captureSnapshotBlob = useCallback(async (): Promise<Blob | null> => {
    const video = videoElRef.current;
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

    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    setIsRecording(false);
    setMicActive(false);
    setAudioLevel(0);
    setStatus("idle");
  }, []);

  useEffect(() => {
    if (!enabled) {
      stopProctoring();
      return;
    }

    let cancelled = false;
    let intervalId: number | null = null;
    let modelLoadTimerId: number | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let faceLandmarker: any = null;
    let analyser: AnalyserNode | null = null;
    let audioSamples: Uint8Array<ArrayBuffer> | null = null;
    let loudAudioStartMs: number | null = null;
    let lastLoudAudioFlagMs = 0;
    let lastProcessedVideoTime = -1;
    let lastReportedAudioLevel = -1;

    async function start() {
      setStatus("requesting_media");
      setErrorMessage(null);
      startedAtRef.current = Date.now();
      detectorRef.current = new MovementAnomalyDetector(startedAtRef.current);

      if (typeof window !== "undefined" && !window.isSecureContext) {
        setStatus("insecure_context");
        setErrorMessage(
          "Camera & microphone require a secure context. Open this page via https:// or http://localhost:3001."
        );
        return;
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus("error");
        setErrorMessage("Camera & microphone APIs are not supported in this browser.");
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 480, max: 640 },
            height: { ideal: 360, max: 480 },
            frameRate: { ideal: 30, max: 30 },
            facingMode: "user",
          },
          audio: { echoCancellation: true, noiseSuppression: true },
        });
      } catch (err) {
        if (cancelled) return;
        setStatus("permission_denied");
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Camera and microphone permissions are required to start."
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
      bindStreamToVideo(videoElRef.current, stream);

      // Monitor video track disconnect
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (cancelled) return;
          setStatus("disconnected");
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

      // Monitor audio track disconnect & set up Web Audio level analyser
      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) {
        setMicActive(true);
        audioTrack.onended = () => {
          if (cancelled) return;
          setMicActive(false);
          setStatus("disconnected");
          void reportFlag({
            eventType: "MIC_DISCONNECTED",
            severity: "high",
            confidence: 1,
            sessionOffsetMs: Date.now() - startedAtRef.current,
            metadata: { label: audioTrack.label },
          });
        };

        try {
          const audioCtx = new AudioContext();
          const source = audioCtx.createMediaStreamSource(stream);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          audioSamples = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
          audioCtxRef.current = audioCtx;
        } catch {
          // Non-fatal: still record audio via MediaRecorder
        }
      }

      // Start chunked MediaRecorder (video + audio) with lightweight bitrates to avoid UI/CPU lag
      try {
        const preferredMime = MediaRecorder.isTypeSupported("video/webm;codecs=vp8,opus")
          ? "video/webm;codecs=vp8,opus"
          : MediaRecorder.isTypeSupported("video/webm")
            ? "video/webm"
            : "";

        const recorderOptions: MediaRecorderOptions = {
          videoBitsPerSecond: 250_000,
          audioBitsPerSecond: 32_000,
          ...(preferredMime ? { mimeType: preferredMime } : {}),
        };

        const recorder = new MediaRecorder(stream, recorderOptions);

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
        // Recording unsupported, continue with live CV/audio detection
      }

      setStatus("active");

      // Defer MediaPipe FaceLandmarker load slightly so the live camera preview renders instantaneously
      modelLoadTimerId = window.setTimeout(async () => {
        if (cancelled) return;
        try {
          const vision = await import("@mediapipe/tasks-vision");
          const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
          if (cancelled) return;

          const landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: FACE_LANDMARKER_MODEL_URL,
              delegate: "GPU",
            },
            runningMode: "VIDEO",
            numFaces: 2,
            outputFacialTransformationMatrixes: true,
          });
          if (cancelled) {
            landmarker.close();
            return;
          }
          faceLandmarker = landmarker;
          setModelReady(true);
        } catch {
          if (!cancelled) setModelReady(false);
        }
      }, 150);

      const sampleCanvas = document.createElement("canvas");
      sampleCanvas.width = 32;
      sampleCanvas.height = 24;
      const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });

      intervalId = window.setInterval(() => {
        const video = videoElRef.current;
        const detector = detectorRef.current;
        if (!detector) return;

        // Re-bind if a newly mounted video element lost its stream reference
        if (video && streamRef.current && video.srcObject !== streamRef.current) {
          bindStreamToVideo(video, streamRef.current);
        }

        const nowMs = Date.now();

        // Audio level + sustained loud background audio check
        if (analyser && audioSamples) {
          analyser.getByteTimeDomainData(audioSamples);
          let sumSq = 0;
          for (let i = 0; i < audioSamples.length; i++) {
            const norm = (audioSamples[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / audioSamples.length);
          const level = Math.min(100, Math.round(rms * 260));
          if (
            trackAudioLevelRef.current &&
            Math.abs(level - lastReportedAudioLevel) >= 3
          ) {
            lastReportedAudioLevel = level;
            setAudioLevel(level);
          }

          if (level >= 45) {
            if (loudAudioStartMs === null) {
              loudAudioStartMs = nowMs;
            } else if (nowMs - loudAudioStartMs >= 3000 && nowMs - lastLoudAudioFlagMs >= 15_000) {
              lastLoudAudioFlagMs = nowMs;
              void reportFlag({
                eventType: "LOUD_AUDIO_DETECTED",
                severity: "medium",
                confidence: 0.85,
                sessionOffsetMs: nowMs - startedAtRef.current,
                metadata: { audioLevel: level, durationMs: nowMs - loudAudioStartMs },
              });
            }
          } else {
            loudAudioStartMs = null;
          }
        }

        if (!video || video.readyState < 2 || video.videoWidth === 0) return;
        if (video.currentTime === lastProcessedVideoTime) return;
        lastProcessedVideoTime = video.currentTime;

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
      if (modelLoadTimerId !== null) window.clearTimeout(modelLoadTimerId);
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
  }, [
    enabled,
    retryToken,
    chunkDurationMs,
    sampleIntervalMs,
    bindStreamToVideo,
    reportFlag,
    stopProctoring,
    uploadRecordingChunk,
  ]);

  return {
    videoRef,
    status,
    isRecording,
    modelReady,
    micActive,
    audioLevel,
    recentFlags,
    errorMessage,
    retry,
    stopProctoring,
  };
}
