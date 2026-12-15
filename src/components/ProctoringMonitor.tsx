"use client";

import { useEffect, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  ChevronDown,
  ChevronUp,
  Circle,
  GripHorizontal,
  Mic,
  MicOff,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useProctoring } from "@/hooks/useProctoring";
import type { ProctoringEventType } from "@/lib/proctoring/types";

interface ProctoringMonitorProps {
  sessionId: string;
  isSubmitted: boolean;
  onGatePassed?: () => void;
}

const EVENT_LABELS: Record<ProctoringEventType, string> = {
  FACE_MISSING: "Face left frame",
  MULTIPLE_FACES: "Multiple faces detected",
  LOOKING_AWAY: "Sustained gaze away",
  RAPID_MOVEMENT: "Rapid movement",
  MOBILE_PHONE_DETECTED: "Mobile phone detected",
  IDENTITY_MISMATCH: "Identity verification mismatch",
  CAMERA_BLOCKED: "Camera obstructed",
  CAMERA_DISCONNECTED: "Camera disconnected",
  CAMERA_PERMISSION_DENIED: "Camera/mic denied",
  MIC_DISCONNECTED: "Microphone disconnected",
  MIC_PERMISSION_DENIED: "Microphone denied",
  LOUD_AUDIO_DETECTED: "Sustained background audio",
};

export function ProctoringMonitor({
  sessionId,
  isSubmitted,
  onGatePassed,
}: ProctoringMonitorProps) {
  // Request camera & microphone + DPDP 2023/2025 informed consent immediately at start
  const [gateDismissed, setGateDismissed] = useState(false);
  const [dpdpConsent, setDpdpConsent] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [panelWidth, setPanelWidth] = useState<number>(256);
  const [panelPos, setPanelPos] = useState<{ x: number; y: number } | null>(
    null
  );
  const floatingCardRef = useRef<HTMLDivElement | null>(null);
  const dragModeRef = useRef<
    | {
        type: "move";
        startX: number;
        startY: number;
        originX: number;
        originY: number;
      }
    | {
        type: "resize-left" | "resize-right" | "resize-br" | "resize-tl";
        startX: number;
        startWidth: number;
        originX: number;
      }
    | null
  >(null);
  const [draggingPanel, setDraggingPanel] = useState<string | null>(null);

  useEffect(() => {
    if (!draggingPanel) return;

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor =
      draggingPanel === "move"
        ? "move"
        : draggingPanel === "resize-br" || draggingPanel === "resize-tl"
        ? "nwse-resize"
        : "ew-resize";

    const onPointerMove = (e: PointerEvent) => {
      const mode = dragModeRef.current;
      if (!mode) return;

      if (mode.type === "move") {
        const card = floatingCardRef.current;
        const w = card?.offsetWidth ?? panelWidth;
        const h = card?.offsetHeight ?? 200;
        const nextX = Math.max(
          8,
          Math.min(window.innerWidth - w - 8, mode.originX + (e.clientX - mode.startX))
        );
        const nextY = Math.max(
          8,
          Math.min(window.innerHeight - h - 8, mode.originY + (e.clientY - mode.startY))
        );
        setPanelPos({ x: nextX, y: nextY });
      } else {
        const dx = e.clientX - mode.startX;
        const deltaW =
          mode.type === "resize-left" || mode.type === "resize-tl" ? -dx : dx;
        const clampedW = Math.max(200, Math.min(480, mode.startWidth + deltaW));
        setPanelWidth(clampedW);
        if (
          (mode.type === "resize-left" || mode.type === "resize-tl") &&
          panelPos
        ) {
          const appliedDelta = clampedW - mode.startWidth;
          setPanelPos((prev) =>
            prev
              ? {
                  ...prev,
                  x: Math.max(8, mode.originX - appliedDelta),
                }
              : prev
          );
        }
      }
    };

    const onPointerUp = () => {
      dragModeRef.current = null;
      setDraggingPanel(null);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [draggingPanel, panelPos, panelWidth]);

  function startPanelMove(e: React.PointerEvent) {
    if ((e.target as HTMLElement).closest("button")) return;
    const card = floatingCardRef.current;
    if (!card) return;
    e.preventDefault();
    const rect = card.getBoundingClientRect();
    const originX = panelPos ? panelPos.x : rect.left;
    const originY = panelPos ? panelPos.y : rect.top;
    if (!panelPos) {
      setPanelPos({ x: rect.left, y: rect.top });
    }
    dragModeRef.current = {
      type: "move",
      startX: e.clientX,
      startY: e.clientY,
      originX,
      originY,
    };
    setDraggingPanel("move");
  }

  function startPanelResize(
    type: "resize-left" | "resize-right" | "resize-br" | "resize-tl",
    e: React.PointerEvent
  ) {
    const card = floatingCardRef.current;
    if (!card) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = card.getBoundingClientRect();
    dragModeRef.current = {
      type,
      startX: e.clientX,
      startWidth: rect.width,
      originX: rect.left,
    };
    setDraggingPanel(type);
  }

  const {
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
  } = useProctoring({
    sessionId,
    enabled: !isSubmitted,
    trackAudioLevel: !gateDismissed,
  });

  const [activeWarningId, setActiveWarningId] = useState<string | null>(null);
  const lastSeenFlagIdRef = useRef<string | null>(null);

  useEffect(() => {
    const latest = recentFlags[0];
    if (!latest || latest.id === lastSeenFlagIdRef.current) return;
    lastSeenFlagIdRef.current = latest.id;
    setActiveWarningId(latest.id);
    const timer = window.setTimeout(() => {
      setActiveWarningId((curr) => (curr === latest.id ? null : curr));
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [recentFlags]);

  const activeWarning = activeWarningId
    ? recentFlags.find((f) => f.id === activeWarningId) ?? null
    : null;

  if (isSubmitted) return null;

  const isReady = status === "active" && micActive && dpdpConsent;
  const showGateModal = !gateDismissed || status === "disconnected" || status === "permission_denied";

  async function handleConfirmStart() {
    try {
      const rootEl = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (!document.fullscreenElement) {
        if (rootEl.requestFullscreen) {
          await rootEl.requestFullscreen();
        } else if (rootEl.webkitRequestFullscreen) {
          await rootEl.webkitRequestFullscreen();
        }
      }
    } catch {
      // Continue if browser restricts fullscreen
    }
    setGateDismissed(true);
    onGatePassed?.();
    void fetch(`/api/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dpdp_consent_at: new Date().toISOString() }),
    }).catch(() => {});
  }

  return (
    <>
      {/* Pre-test blocking Camera & Microphone Gate Modal */}
      {showGateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900 text-slate-100 shadow-2xl">
            <div className="border-b border-slate-800 px-5 py-4">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <ShieldCheck className="h-4 w-4 text-indigo-400" />
                <span>Camera & Microphone Check Required</span>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                This assessment records your webcam and microphone, runs in{" "}
                <strong className="text-slate-200">Fullscreen Lockdown</strong>,
                and prohibits exiting fullscreen or switching tabs.
              </p>
            </div>

            <div className="space-y-4 p-5">
              <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-slate-950 border border-slate-800">
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  autoPlay
                  className="h-full w-full -scale-x-100 transform-gpu object-cover will-change-transform"
                />
                {status !== "active" && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/90 p-4 text-center text-xs text-slate-300">
                    <CameraOff className="h-6 w-6 text-rose-400" />
                    <p className="max-w-xs leading-relaxed">
                      {status === "requesting_media"
                        ? "Please allow camera and microphone access in your browser prompt..."
                        : errorMessage ?? "Waiting for camera & microphone..."}
                    </p>
                  </div>
                )}
              </div>

              {/* Status indicators */}
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
                  {status === "active" ? (
                    <Camera className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <CameraOff className="h-4 w-4 text-rose-400" />
                  )}
                  <span>{status === "active" ? "Camera Ready" : "Camera Off"}</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
                  {micActive ? (
                    <Mic className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <MicOff className="h-4 w-4 text-rose-400" />
                  )}
                  <span>{micActive ? "Mic Ready" : "Mic Off"}</span>
                </div>
                <div className="col-span-2 flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-1.5 text-[11px]">
                  <span className="flex items-center gap-1.5 text-slate-300">
                    <ShieldCheck
                      className={`h-3.5 w-3.5 ${
                        modelReady && phoneDetectorReady
                          ? "text-emerald-400"
                          : "animate-pulse text-amber-400"
                      }`}
                    />
                    {modelReady && phoneDetectorReady
                      ? "Edge AI + Phone Detector Ready"
                      : "Loading Edge AI Models..."}
                  </span>
                  <span
                    className={
                      modelReady && phoneDetectorReady
                        ? "font-semibold text-emerald-400"
                        : "text-amber-300"
                    }
                  >
                    {modelReady && phoneDetectorReady ? "Active" : "Warming up"}
                  </span>
                </div>
              </div>

              {/* Live mic level meter */}
              {micActive && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Microphone Level</span>
                    <span>{audioLevel}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-emerald-400 transition-all duration-150"
                      style={{ width: `${audioLevel}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Edge AI Calibration & Liveness Status */}
              <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-2 py-1.5 text-center">
                  <span className={poseCalibrated ? "font-semibold text-emerald-400" : "text-slate-400"}>
                    {poseCalibrated && poseBaseline
                      ? `Pose Calibrated (${poseBaseline.yawDeg}°)`
                      : "Calibrating 3D Pose..."}
                  </span>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-2 py-1.5 text-center">
                  <span className={identityEnrolled ? "font-semibold text-emerald-400" : "text-slate-400"}>
                    {identityEnrolled ? "128-D ID Locked" : "Enrolling ID..."}
                  </span>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-2 py-1.5 text-center">
                  <span className={livenessVerified ? "font-semibold text-emerald-400" : "text-amber-300"}>
                    {livenessVerified ? "Liveness Verified" : "Blink Naturally"}
                  </span>
                </div>
              </div>

              {/* DPDP Act 2023 / Rules 2025 Itemized Consent Gate */}
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-800 bg-slate-950/80 p-2.5 text-[11px] leading-snug text-slate-300">
                <input
                  type="checkbox"
                  checked={dpdpConsent}
                  onChange={(e) => setDpdpConsent(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-600 accent-indigo-500"
                />
                <span>
                  <strong className="text-slate-100">Privacy Notice (DPDP Act 2023):</strong>{" "}
                  I consent to browser-edge proctoring (head pose, encrypted biometric digest,
                  event-only snapshots &amp; mic level) strictly for exam integrity. No AI model
                  training; media auto-purges per retention policy.
                </span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-1">
                {!(status === "active" && micActive) && (
                  <button
                    type="button"
                    onClick={retry}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry Permissions
                  </button>
                )}
                <button
                  type="button"
                  disabled={!isReady}
                  onClick={handleConfirmStart}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Enter Fullscreen &amp; Start Assessment
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Spontaneous live proctoring warning banner */}
      {!showGateModal && activeWarning && (
        <div
          role="alert"
          className={`fixed left-1/2 top-14 z-[60] flex -translate-x-1/2 items-center gap-2 rounded-full border px-4 py-2 text-xs font-semibold shadow-2xl backdrop-blur ${
            activeWarning.severity === "high"
              ? "border-rose-500/80 bg-rose-950/95 text-rose-100"
              : "border-amber-500/80 bg-amber-950/95 text-amber-100"
          }`}
        >
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
          <span>Proctoring Warning: {EVENT_LABELS[activeWarning.eventType]}</span>
        </div>
      )}

      {/* Compact movable & resizable floating monitor during the assessment */}
      {!showGateModal && (
        <div
          ref={floatingCardRef}
          style={{
            width: `${panelWidth}px`,
            ...(panelPos
              ? { left: `${panelPos.x}px`, top: `${panelPos.y}px` }
              : { right: "16px", bottom: "16px" }),
          }}
          className={`fixed z-40 overflow-hidden rounded-xl border bg-slate-950/95 text-slate-100 shadow-2xl backdrop-blur transition-colors ${
            activeWarning
              ? "border-rose-500 ring-2 ring-rose-500/50"
              : "border-slate-700/80"
          }`}
        >
          {/* Left & Right edge resize handles (double-sided horizontal arrow) */}
          <div
            onPointerDown={(e) => startPanelResize("resize-left", e)}
            title="Drag to resize"
            className="absolute inset-y-2 left-0 z-20 w-1.5 cursor-ew-resize"
          />
          <div
            onPointerDown={(e) => startPanelResize("resize-right", e)}
            title="Drag to resize"
            className="absolute inset-y-2 right-0 z-20 w-1.5 cursor-ew-resize"
          />
          {/* Top-left & bottom-right diagonal resize handles (double-sided diagonal arrow) */}
          <div
            onPointerDown={(e) => startPanelResize("resize-tl", e)}
            title="Drag to resize"
            className="absolute left-0 top-0 z-30 h-3 w-3 cursor-nwse-resize"
          />
          <div
            onPointerDown={(e) => startPanelResize("resize-br", e)}
            title="Drag to resize"
            className="absolute bottom-0 right-0 z-30 h-3 w-3 cursor-nwse-resize"
          />

          <div
            onPointerDown={startPanelMove}
            title="Drag to move proctoring window"
            className="flex cursor-move select-none items-center justify-between border-b border-slate-800 px-3 py-2"
          >
            <div className="flex items-center gap-2 text-xs font-medium">
              <GripHorizontal className="h-3.5 w-3.5 text-slate-500" />
              {isRecording ? (
                <Circle className="h-2.5 w-2.5 animate-pulse fill-rose-500 text-rose-500" />
              ) : (
                <Camera className="h-3.5 w-3.5 text-slate-400" />
              )}
              <span>Live Proctoring</span>
              {recentFlags.length > 0 && (
                <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                  {recentFlags.length}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              aria-label={collapsed ? "Expand proctoring panel" : "Collapse proctoring panel"}
            >
              {collapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
          </div>

          {collapsed && activeWarning && (
            <div className="flex items-center gap-1.5 border-b border-rose-500/40 bg-rose-950/90 px-2.5 py-1.5 text-[10px] font-semibold text-rose-200">
              <ShieldAlert className="h-3 w-3 shrink-0 text-rose-400" />
              <span className="truncate">{EVENT_LABELS[activeWarning.eventType]}</span>
            </div>
          )}

          <div className={collapsed ? "hidden" : "space-y-2 p-2.5"}>
            <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-slate-900">
              <video
                ref={videoRef}
                muted
                playsInline
                autoPlay
                className="h-full w-full -scale-x-100 transform-gpu object-cover will-change-transform"
              />
              {activeWarning && (
                <div className="absolute inset-x-1.5 bottom-1.5 flex items-center gap-1.5 rounded bg-rose-950/90 px-2 py-1 text-[10px] font-semibold text-rose-200 ring-1 ring-rose-500/70">
                  <ShieldAlert className="h-3 w-3 shrink-0 text-rose-400" />
                  <span className="truncate">{EVENT_LABELS[activeWarning.eventType]}</span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span className="flex items-center gap-1">
                {status === "active" ? (
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
                )}
                {modelReady || phoneDetectorReady
                  ? `Edge AI${phoneDetectorReady ? "+Phone" : ""} (${governorState.tier})`
                  : "Recording + Mic"}
              </span>
              <span className="flex items-center gap-1.5">
                <Mic className={`h-3 w-3 ${micActive ? "text-emerald-400" : "text-rose-400"}`} />
                {isRecording && <span className="font-medium text-rose-400">REC</span>}
              </span>
            </div>

            {recentFlags.length > 0 && (
              <div className="max-h-24 space-y-1 overflow-y-auto border-t border-slate-800 pt-2">
                {recentFlags.slice(0, 4).map((flag) => (
                  <div
                    key={flag.id}
                    className="flex items-center justify-between rounded bg-slate-900/90 px-2 py-1 text-[10px]"
                  >
                    <span className="truncate text-amber-300">
                      {EVENT_LABELS[flag.eventType]}
                    </span>
                    <span className="ml-2 shrink-0 text-slate-500">
                      {Math.round(flag.sessionOffsetMs / 1000)}s
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
