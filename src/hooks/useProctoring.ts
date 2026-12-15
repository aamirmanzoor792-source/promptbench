"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  computeNeutralPoseBaseline,
  extractHeadPoseFromMatrix,
  MovementAnomalyDetector,
} from "@/lib/proctoring/detector";
import {
  computeEyeAspectRatio,
  cosineSimilarity,
  encryptEmbeddingAES256GCM,
  extractNormalizedFaceDescriptor,
} from "@/lib/proctoring/identity";
import {
  AdaptiveInferenceGovernor,
  type GovernorSnapshot,
} from "@/lib/proctoring/governor";
import {
  enqueueOfflineOutbox,
  flushOfflineOutbox,
} from "@/lib/offline-outbox";
import type {
  HeadPoseAngles,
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
  captureMode?: "event_only" | "chunked_video";
}

const MEDIAPIPE_WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm";
const FACE_LANDMARKER_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const OBJECT_DETECTOR_MODEL_URLS = [
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite",
  "https://storage.googleapis.com/mediapipe-models/object_detector/ssd_mobilenet_v2/float16/1/ssd_mobilenet_v2.tflite",
];

const ID_REVERIFY_INTERVAL_MS = 120_000; // 120s periodic biometric check

// Module-level singleton cache so MediaPipe WASM + models download concurrently
// with getUserMedia and stay warm across retries/remounts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedFaceLandmarker: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedObjectDetector: any = null;
let modelInitPromise: Promise<{
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  faceLandmarker: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  objectDetector: any;
}> | null = null;

async function fetchModelBytes(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

function loadVisionModelsOnce() {
  if (cachedFaceLandmarker && cachedObjectDetector) {
    return Promise.resolve({
      faceLandmarker: cachedFaceLandmarker,
      objectDetector: cachedObjectDetector,
    });
  }
  if (modelInitPromise) return modelInitPromise;

  modelInitPromise = (async () => {
    const [vision, faceBuf, primaryObjBuf] = await Promise.all([
      import("@mediapipe/tasks-vision"),
      fetchModelBytes(FACE_LANDMARKER_MODEL_URL),
      fetchModelBytes(OBJECT_DETECTOR_MODEL_URLS[0]),
    ]);
    const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);

    // 1. Load FaceLandmarker sequentially (MediaPipe shares self.ModuleFactory globally)
    if (!cachedFaceLandmarker) {
      try {
        for (const delegate of ["GPU", "CPU"] as const) {
          try {
            const baseOptions = faceBuf
              ? { modelAssetBuffer: new Uint8Array(faceBuf), delegate }
              : { modelAssetPath: FACE_LANDMARKER_MODEL_URL, delegate };
            cachedFaceLandmarker = await vision.FaceLandmarker.createFromOptions(
              fileset,
              {
                baseOptions,
                runningMode: "VIDEO",
                numFaces: 2,
                outputFacialTransformationMatrixes: true,
              }
            );
            break;
          } catch {
            // Fallback to CPU delegate if GPU fails
          }
        }
      } catch {
        // Non-fatal
      }
    }

    // 2. Independently load float16 ObjectDetector with warm-up inference verification
    if (!cachedObjectDetector) {
      try {
        const warmupCanvas = document.createElement("canvas");
        warmupCanvas.width = 64;
        warmupCanvas.height = 64;
        const warmupCtx = warmupCanvas.getContext("2d");
        if (warmupCtx) {
          warmupCtx.fillStyle = "#000000";
          warmupCtx.fillRect(0, 0, 64, 64);
        }

        outer: for (let i = 0; i < OBJECT_DETECTOR_MODEL_URLS.length; i++) {
          const modelUrl = OBJECT_DETECTOR_MODEL_URLS[i];
          const preloadedBuf = i === 0 ? primaryObjBuf : null;
          for (const delegate of ["GPU", "CPU"] as const) {
            let candidate: Awaited<
              ReturnType<typeof vision.ObjectDetector.createFromOptions>
            > | null = null;
            try {
              const baseOptions = preloadedBuf
                ? { modelAssetBuffer: new Uint8Array(preloadedBuf), delegate }
                : { modelAssetPath: modelUrl, delegate };
              candidate = await vision.ObjectDetector.createFromOptions(fileset, {
                baseOptions,
                runningMode: "IMAGE",
                scoreThreshold: 0.25,
                maxResults: 10,
              });
              // Verify inference actually works on this delegate before accepting it
              candidate.detect(warmupCanvas);
              cachedObjectDetector = candidate;
              break outer;
            } catch {
              try {
                candidate?.close();
              } catch {
                // ignore
              }
            }
          }
        }
      } catch {
        // Non-fatal
      }
    }

    return {
      faceLandmarker: cachedFaceLandmarker,
      objectDetector: cachedObjectDetector,
    };
  })().catch(() => {
    modelInitPromise = null;
    return {
      faceLandmarker: cachedFaceLandmarker,
      objectDetector: cachedObjectDetector,
    };
  });

  return modelInitPromise;
}

function computeAverageBrightness(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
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
  sampleIntervalMs = 200,
  trackAudioLevel = true,
  captureMode = process.env.NEXT_PUBLIC_PROCTORING_MODE === "event_only"
    ? "event_only"
    : "chunked_video",
}: UseProctoringOptions) {
  const [status, setStatus] = useState<ProctoringStatus>("idle");
  const [isRecording, setIsRecording] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [phoneDetectorReady, setPhoneDetectorReady] = useState(false);
  const [poseCalibrated, setPoseCalibrated] = useState(false);
  const [poseBaseline, setPoseBaseline] = useState<HeadPoseAngles | null>(null);
  const [livenessVerified, setLivenessVerified] = useState(false);
  const [identityEnrolled, setIdentityEnrolled] = useState(false);
  const [governorState, setGovernorState] = useState<GovernorSnapshot>({
    tier: "standard",
    sampleIntervalMs,
    objectDetectorStride: 1,
    avgInferenceMs: 0,
    offscreenSupported: typeof OffscreenCanvas !== "undefined",
  });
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
  const governorRef = useRef<AdaptiveInferenceGovernor>(
    new AdaptiveInferenceGovernor(sampleIntervalMs)
  );
  const calibrationSamplesRef = useRef<HeadPoseAngles[]>([]);
  const baselineDescriptorRef = useRef<number[] | null>(null);
  const lastIdCheckMsRef = useRef<number>(0);
  const needRecoveryIdCheckRef = useRef<boolean>(false);
  const blinkStateRef = useRef<{ sawClosed: boolean; blinks: number }>({
    sawClosed: false,
    blinks: 0,
  });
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
        void el.play().catch(() => { });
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

    const targetW = 320;
    const targetH = Math.round((video.videoHeight / video.videoWidth) * targetW);

    if (typeof OffscreenCanvas !== "undefined") {
      const oc = new OffscreenCanvas(targetW, targetH);
      const ctx = oc.getContext("2d");
      if (ctx) {
        ctx.drawImage(video, 0, 0, targetW, targetH);
        return oc.convertToBlob({ type: "image/jpeg", quality: 0.72 });
      }
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, targetW, targetH);
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.72);
    });
  }, []);

  const reportFlag = useCallback(
    async (flag: ProctoringFlagEvent) => {
      // Surface warning/log in UI immediately before snapshot capture & network upload.
      const optimisticItem: ProctoringLogItem = {
        ...flag,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
      };
      setRecentFlags((prev) => [optimisticItem, ...prev].slice(0, 20));

      let snapshotPath: string | undefined;

      if (flag.severity !== "low") {
        const uploadSnapshot = async (): Promise<string | undefined> => {
          try {
            const blob = await captureSnapshotBlob();
            if (!blob) return undefined;

            // Try direct R2 pre-signed PUT first; fall back seamlessly to Supabase private storage
            const presignRes = await fetch(
              `/api/sessions/${sessionId}/proctoring/presign`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  eventType: flag.eventType,
                  contentType: "image/jpeg",
                }),
              }
            ).catch(() => null);

            if (presignRes?.ok) {
              const presign = (await presignRes.json()) as {
                provider: string;
                objectKey: string;
                uploadUrl: string | null;
              };
              if (presign.provider === "cloudflare_r2" && presign.uploadUrl) {
                const putRes = await fetch(presign.uploadUrl, {
                  method: "PUT",
                  headers: { "Content-Type": "image/jpeg" },
                  body: blob,
                });
                if (putRes.ok) {
                  return `r2://${presign.objectKey}`;
                }
              }
            }

            const path = `${sessionId}/${Date.now()}-${flag.eventType.toLowerCase()}.jpg`;
            const { error } = await supabaseRef.current.storage
              .from("proctoring-snapshots")
              .upload(path, blob, { contentType: "image/jpeg", upsert: false });
            if (!error) {
              return path;
            }
          } catch {
            // Non-fatal: still log the event even if snapshot upload fails
          }
          return undefined;
        };

        // Bound snapshot upload wait so server telemetry persists within ~1.2s
        snapshotPath = await Promise.race([
          uploadSnapshot(),
          new Promise<undefined>((resolve) =>
            window.setTimeout(() => resolve(undefined), 1200)
          ),
        ]);
      }

      const payload: ProctoringFlagEvent = {
        ...flag,
        ...(snapshotPath ? { snapshotPath } : {}),
      };

      const eventEndpoint = `/api/sessions/${sessionId}/proctoring/events`;
      const eventBody = JSON.stringify({ events: [payload] });

      try {
        const res = await fetch(eventEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: eventBody,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        // Queue failed telemetry into IndexedDB offline outbox for automatic retry on reconnect
        await enqueueOfflineOutbox({
          url: eventEndpoint,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: eventBody,
        });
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
      void audioCtxRef.current.close().catch(() => { });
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

  // Flush queued offline proctoring events whenever connectivity returns
  useEffect(() => {
    if (!enabled) return;
    const onOnline = () => {
      void flushOfflineOutbox();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      stopProctoring();
      return;
    }

    let cancelled = false;
    let loopTimerId: number | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let faceLandmarker: any = cachedFaceLandmarker;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let objectDetector: any = cachedObjectDetector;
    let analyser: AnalyserNode | null = null;
    let audioSamples: Uint8Array<ArrayBuffer> | null = null;
    let loudAudioStartMs: number | null = null;
    let lastLoudAudioFlagMs = 0;
    let lastProcessedVideoTime = -1;
    let lastReportedAudioLevel = -1;
    let tickCounter = 0;
    let lastPhoneScanMs = 0;
    let lastPhoneConfidence = 0;
    let hadMissingOrBlocked = false;

    // Immediately kick off concurrent WASM + model download in parallel with getUserMedia
    if (faceLandmarker) setModelReady(true);
    if (objectDetector) setPhoneDetectorReady(true);
    void loadVisionModelsOnce().then((models) => {
      if (cancelled) return;
      if (models.faceLandmarker) {
        faceLandmarker = models.faceLandmarker;
        setModelReady(true);
      } else {
        setModelReady(false);
      }
      if (models.objectDetector) {
        objectDetector = models.objectDetector;
        setPhoneDetectorReady(true);
      } else {
        setPhoneDetectorReady(false);
      }
    });

    async function start() {
      setStatus("requesting_media");
      setErrorMessage(null);
      startedAtRef.current = Date.now();
      detectorRef.current = new MovementAnomalyDetector(startedAtRef.current);
      governorRef.current = new AdaptiveInferenceGovernor(sampleIntervalMs);
      calibrationSamplesRef.current = [];
      baselineDescriptorRef.current = null;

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
            width: { ideal: 640, max: 1280 },
            height: { ideal: 480, max: 720 },
            frameRate: { ideal: 24, max: 30 },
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
          // Non-fatal
        }
      }

      if (captureMode === "chunked_video") {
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
          // Recording unsupported, continue with CV/audio edge monitoring
        }
      }

      setStatus("active");

      // OffscreenCanvas when available to keep DOM canvas churn off main layout
      const sampleW = 32;
      const sampleH = 24;
      const sampleCanvas =
        typeof OffscreenCanvas !== "undefined"
          ? new OffscreenCanvas(sampleW, sampleH)
          : document.createElement("canvas");
      sampleCanvas.width = sampleW;
      sampleCanvas.height = sampleH;
      const sampleCtx = sampleCanvas.getContext("2d", {
        willReadFrequently: true,
      }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;

      const runTick = () => {
        if (cancelled) return;
        const video = videoElRef.current;
        const detector = detectorRef.current;
        let nextInterval = governorRef.current.getSnapshot().sampleIntervalMs;

        if (detector) {
          if (video && streamRef.current && video.srcObject !== streamRef.current) {
            bindStreamToVideo(video, streamRef.current);
          }

          const nowMs = Date.now();

          // Audio RMS level + sustained loud background audio check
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

            if (level >= 42) {
              if (loudAudioStartMs === null) {
                loudAudioStartMs = nowMs;
              } else if (
                nowMs - loudAudioStartMs >= 400 &&
                nowMs - lastLoudAudioFlagMs >= 3500
              ) {
                lastLoudAudioFlagMs = nowMs;
                void reportFlag({
                  eventType: "LOUD_AUDIO_DETECTED",
                  severity: "medium",
                  confidence: 0.85,
                  sessionOffsetMs: nowMs - startedAtRef.current,
                  metadata: {
                    audioLevel: level,
                    durationMs: nowMs - loudAudioStartMs,
                  },
                });
              }
            } else {
              loudAudioStartMs = null;
            }
          }

          if (
            video &&
            video.readyState >= 2 &&
            video.videoWidth > 0 &&
            video.currentTime !== lastProcessedVideoTime
          ) {
            lastProcessedVideoTime = video.currentTime;
            tickCounter += 1;

            let brightness = 128;
            if (sampleCtx) {
              sampleCtx.drawImage(video, 0, 0, sampleW, sampleH);
              brightness = computeAverageBrightness(sampleCtx, sampleW, sampleH);
            }

            let faceCount = 1;
            let headPose: HeadPoseAngles | null = null;
            let nosePoint: { x: number; y: number } | null = null;
            let identitySimilarity: number | null = null;

            const tInferStart = performance.now();

            if (faceLandmarker) {
              try {
                const result = faceLandmarker.detectForVideo(video, performance.now());
                const landmarks = result.faceLandmarks ?? [];
                faceCount = landmarks.length;

                if (faceCount >= 1 && landmarks[0]) {
                  const primaryLm = landmarks[0];
                  const nose = primaryLm[1];
                  if (nose) {
                    nosePoint = { x: nose.x, y: nose.y };
                  }
                  const matrix = result.facialTransformationMatrixes?.[0]?.data;
                  if (matrix) {
                    headPose = extractHeadPoseFromMatrix(matrix);
                  }

                  // 1. Neutral 5-frame pose calibration at exam start
                  if (headPose && calibrationSamplesRef.current.length < 5) {
                    calibrationSamplesRef.current.push(headPose);
                    if (calibrationSamplesRef.current.length === 5) {
                      const base = computeNeutralPoseBaseline(
                        calibrationSamplesRef.current
                      );
                      if (base) {
                        detector.setPoseBaseline(base);
                        setPoseBaseline(base);
                        setPoseCalibrated(true);
                      }
                    }
                  }

                  // 2. Passive EAR blink / micro-motion liveness check
                  const ear = computeEyeAspectRatio(primaryLm);
                  if (ear < 0.21) {
                    blinkStateRef.current.sawClosed = true;
                  } else if (blinkStateRef.current.sawClosed && ear > 0.24) {
                    blinkStateRef.current.sawClosed = false;
                    blinkStateRef.current.blinks += 1;
                    if (blinkStateRef.current.blinks >= 1) {
                      setLivenessVerified(true);
                    }
                  }

                  // 3. Biometric baseline enrollment + 120s periodic + post-recovery verification
                  const shouldVerifyId =
                    baselineDescriptorRef.current === null ||
                    needRecoveryIdCheckRef.current ||
                    nowMs - lastIdCheckMsRef.current >= ID_REVERIFY_INTERVAL_MS;

                  if (shouldVerifyId) {
                    const desc = extractNormalizedFaceDescriptor(primaryLm);
                    if (desc) {
                      if (baselineDescriptorRef.current === null) {
                        baselineDescriptorRef.current = desc;
                        lastIdCheckMsRef.current = nowMs;
                        setIdentityEnrolled(true);
                        // Persist AES-256-GCM encrypted embedding digest for session audit
                        void encryptEmbeddingAES256GCM(desc, sessionId)
                          .then((enc) =>
                            fetch(`/api/sessions/${sessionId}`, {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                face_embedding_enc: `${enc.ivB64}:${enc.ciphertextB64}`,
                              }),
                            })
                          )
                          .catch(() => { });
                      } else {
                        identitySimilarity = cosineSimilarity(
                          baselineDescriptorRef.current,
                          desc
                        );
                        lastIdCheckMsRef.current = nowMs;
                        needRecoveryIdCheckRef.current = false;
                      }
                    }
                  }
                }
              } catch {
                // Skip transient frame inference error
              }
            }

            const faceInferDuration = performance.now() - tInferStart;

            if (brightness < 18 || faceCount === 0) {
              hadMissingOrBlocked = true;
            } else if (hadMissingOrBlocked && faceCount >= 1) {
              hadMissingOrBlocked = false;
              needRecoveryIdCheckRef.current = true;
            }

            // Float16 EfficientDet/SSD-MobileNet mobile phone scan (~4.5 FPS)
            if (objectDetector && nowMs - lastPhoneScanMs >= 220) {
              lastPhoneScanMs = nowMs;
              try {
                const objRes = objectDetector.detect(video);
                const detections = objRes?.detections ?? [];
                let maxPhone = 0;
                for (const det of detections) {
                  for (const cat of det.categories ?? []) {
                    const label = (cat.categoryName || cat.displayName || "")
                      .trim()
                      .toLowerCase();
                    const score = typeof cat.score === "number" ? cat.score : 0;
                    if (
                      (label === "cell phone" || label.includes("phone")) &&
                      score > maxPhone
                    ) {
                      maxPhone = score;
                    } else if (label === "remote" && score >= 0.4 && score > maxPhone) {
                      // COCO detectors frequently classify dark/back-facing smartphones held to webcams as "remote"
                      maxPhone = score;
                    }
                  }
                }
                lastPhoneConfidence = maxPhone;
              } catch {
                lastPhoneConfidence = 0;
              }
            }

            const updatedGov = governorRef.current.recordInference(faceInferDuration);
            nextInterval = Math.min(updatedGov.sampleIntervalMs, 350);
            if (tickCounter % 5 === 0) {
              setGovernorState(updatedGov);
            }

            const flags = detector.evaluate({
              timestampMs: nowMs,
              faceCount,
              headPose,
              nosePoint,
              frameBrightness: brightness,
              phoneConfidence: lastPhoneConfidence,
              identitySimilarity,
            });

            for (const flag of flags) {
              void reportFlag(flag);
            }
          }
        }

        loopTimerId = window.setTimeout(runTick, nextInterval);
      };

      loopTimerId = window.setTimeout(runTick, 80);
    }

    void start();

    return () => {
      cancelled = true;
      if (loopTimerId !== null) window.clearTimeout(loopTimerId);
      stopProctoring();
    };
  }, [
    enabled,
    retryToken,
    chunkDurationMs,
    sampleIntervalMs,
    captureMode,
    sessionId,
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
    phoneDetectorReady,
    poseCalibrated,
    poseBaseline,
    livenessVerified,
    identityEnrolled,
    governorState,
    micActive,
    audioLevel,
    recentFlags,
    errorMessage,
    retry,
    stopProctoring,
  };
}
