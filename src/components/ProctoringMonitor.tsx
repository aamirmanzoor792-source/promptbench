"use client";

import { useState } from "react";
import {
  Camera,
  CameraOff,
  ChevronDown,
  ChevronUp,
  Circle,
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
  CAMERA_PERMISSION_DENIED: "Camera access denied",
};

export function ProctoringMonitor({
  sessionId,
  isSubmitted,
}: ProctoringMonitorProps) {
  const [consented, setConsented] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const {
    videoRef,
    status,
    isRecording,
    modelReady,
    recentFlags,
    errorMessage,
  } = useProctoring({
    sessionId,
    enabled: consented && !isSubmitted,
  });

  if (isSubmitted) return null;

  return (
    <div className="fixed bottom-4 right-4 z-40 w-64 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950/95 text-slate-100 shadow-2xl backdrop-blur">
      {/* Header */}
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

      {/* Body */}
      {!collapsed && (
        <div className="p-2.5 space-y-2">
          {!consented ? (
            <div className="space-y-2 text-xs text-slate-300">
              <p className="leading-relaxed">
                Enable your webcam to record this session and monitor for unusual movements.
              </p>
              <button
                type="button"
                onClick={() => setConsented(true)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition-colors"
              >
                <Camera className="h-3.5 w-3.5" />
                Enable Camera & Start
              </button>
            </div>
          ) : (
            <>
              <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-slate-900">
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  autoPlay
                  className="h-full w-full -scale-x-100 object-cover"
                />
                {status !== "active" && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-slate-950/85 p-2 text-center text-[11px] text-slate-300">
                    <CameraOff className="h-5 w-5 text-rose-400" />
                    <span>
                      {status === "requesting_camera"
                        ? "Requesting camera..."
                        : errorMessage ?? "Camera inactive"}
                    </span>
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
                  {status === "active"
                    ? modelReady
                      ? "AI Vision Active"
                      : "Recording Active"
                    : status.replaceAll("_", " ")}
                </span>
                {isRecording && <span className="text-rose-400 font-medium">REC</span>}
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
            </>
          )}
        </div>
      )}
    </div>
  );
}
