"use client";

import { useState } from "react";
import {
  Camera,
  CameraOff,
  ChevronDown,
  ChevronUp,
  Circle,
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
}

const EVENT_LABELS: Record<ProctoringEventType, string> = {
  FACE_MISSING: "Face left frame",
  MULTIPLE_FACES: "Multiple faces detected",
  LOOKING_AWAY: "Sustained gaze away",
  RAPID_MOVEMENT: "Rapid movement",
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
}: ProctoringMonitorProps) {
  // Request camera & microphone immediately at the start of the assessment
  const [gateDismissed, setGateDismissed] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const {
    videoRef,
    status,
    isRecording,
    modelReady,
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

  if (isSubmitted) return null;

  const isReady = status === "active" && micActive;
  const showGateModal = !gateDismissed || status === "disconnected" || status === "permission_denied";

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
                This assessment records your webcam and microphone and monitors for unusual movements.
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

              <div className="flex items-center justify-end gap-2 pt-1">
                {!isReady && (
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
                  onClick={() => setGateDismissed(true)}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Start Assessment
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Compact floating monitor during the assessment */}
      {!showGateModal && (
        <div className="fixed bottom-4 right-4 z-40 w-64 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950/95 text-slate-100 shadow-2xl backdrop-blur">
          <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
            <div className="flex items-center gap-2 text-xs font-medium">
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

          <div className={collapsed ? "hidden" : "space-y-2 p-2.5"}>
            <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-slate-900">
              <video
                ref={videoRef}
                muted
                playsInline
                autoPlay
                className="h-full w-full -scale-x-100 transform-gpu object-cover will-change-transform"
              />
            </div>

            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span className="flex items-center gap-1">
                {status === "active" ? (
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
                )}
                {modelReady ? "AI Vision + Mic" : "Recording + Mic"}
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
