"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Video,
  Mic,
  Download,
  Play,
  Loader2,
  AlertTriangle,
  Camera,
  X,
  Clock,
  RefreshCw,
} from "lucide-react";
import type { IntegrityEvent, ProctoringRecordingRow } from "@/types/assessment";

export interface RecordingWithUrl extends ProctoringRecordingRow {
  signedUrl: string | null;
}

export interface EventWithSnapshot extends IntegrityEvent {
  snapshotUrl?: string | null;
}

interface ProctoringPlaybackPanelProps {
  sessionId: string;
  recordings: RecordingWithUrl[];
  events: EventWithSnapshot[];
}

const EVENT_LABELS: Record<string, string> = {
  FACE_MISSING: "Face Left Frame",
  MULTIPLE_FACES: "Multiple Faces Detected",
  LOOKING_AWAY: "Sustained Gaze Away",
  RAPID_MOVEMENT: "Rapid Movement",
  MOBILE_PHONE_DETECTED: "Mobile Phone Detected",
  IDENTITY_MISMATCH: "Identity Mismatch",
  CAMERA_BLOCKED: "Camera Obstructed",
  CAMERA_DISCONNECTED: "Camera Disconnected",
  CAMERA_PERMISSION_DENIED: "Camera/Mic Permission Denied",
  MIC_DISCONNECTED: "Microphone Disconnected",
  MIC_PERMISSION_DENIED: "Microphone Denied",
  LOUD_AUDIO_DETECTED: "Sustained Background Audio",
  tab_switched: "Tab Switched",
  tab_blur: "Tab Switched",
};

const PROCTORING_EVENT_SET = new Set(Object.keys(EVENT_LABELS));

function formatOffset(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ProctoringPlaybackPanel({
  sessionId,
  recordings,
  events,
}: ProctoringPlaybackPanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const fixingDurationRef = useRef<boolean>(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadedCount, setLoadedCount] = useState<number>(0);
  const [failedChunks, setFailedChunks] = useState<number[]>([]);
  const [resolvedDurationSec, setResolvedDurationSec] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState<number>(0);

  const orderedRecordings = useMemo(
    () =>
      [...recordings]
        .filter((r) => Boolean(r.signedUrl))
        .sort((a, b) => a.chunk_index - b.chunk_index),
    [recordings]
  );

  const totalSizeBytes = useMemo(
    () => orderedRecordings.reduce((sum, r) => sum + (r.size_bytes || 0), 0),
    [orderedRecordings]
  );

  const approxDurationMs = useMemo(
    () =>
      orderedRecordings.reduce(
        (sum, r) => sum + (r.duration_ms || 10_000),
        0
      ),
    [orderedRecordings]
  );

  const proctoringEvents = useMemo(
    () =>
      events.filter(
        (ev) =>
          PROCTORING_EVENT_SET.has(ev.event_type) ||
          typeof ev.session_offset_ms === "number" ||
          Boolean(ev.snapshotUrl)
      ),
    [events]
  );

  const snapshotEvents = useMemo(
    () => proctoringEvents.filter((ev) => Boolean(ev.snapshotUrl)),
    [proctoringEvents]
  );

  useEffect(() => {
    if (orderedRecordings.length === 0) {
      setBlobUrl(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;

    async function fetchChunkWithRetry(
      url: string,
      maxAttempts = 3
    ): Promise<ArrayBuffer> {
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const res = await fetch(url);
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          return await res.arrayBuffer();
        } catch (err) {
          lastErr = err;
          if (attempt < maxAttempts - 1) {
            await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
          }
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error("Chunk fetch failed");
    }

    async function assembleRecording() {
      setLoading(true);
      setLoadError(null);
      setLoadedCount(0);
      setFailedChunks([]);
      setResolvedDurationSec(null);
      fixingDurationRef.current = false;

      try {
        const buffers: Array<ArrayBuffer | null> = new Array(
          orderedRecordings.length
        ).fill(null);
        const failed: number[] = [];
        let completed = 0;
        let nextIdx = 0;

        // Bounded concurrency pool (4 workers) + 3x per-chunk auto-retry avoids connection saturation
        const workerCount = Math.min(4, orderedRecordings.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (!cancelled) {
              const idx = nextIdx++;
              if (idx >= orderedRecordings.length) break;
              const rec = orderedRecordings[idx];
              if (!rec?.signedUrl) continue;
              try {
                buffers[idx] = await fetchChunkWithRetry(rec.signedUrl, 3);
              } catch {
                failed.push(rec.chunk_index);
              } finally {
                completed += 1;
                if (!cancelled) {
                  setLoadedCount(completed);
                }
              }
            }
          })
        );

        if (cancelled) return;
        setFailedChunks(failed);

        const validParts = buffers.filter(
          (b): b is ArrayBuffer => b !== null && b.byteLength > 0
        );
        if (validParts.length === 0) {
          throw new Error(
            "Could not load recording chunks after automatic retries."
          );
        }

        const mimeType = orderedRecordings[0]?.mime_type || "video/webm";
        const fullBlob = new Blob(validParts, { type: mimeType });
        createdUrl = URL.createObjectURL(fullBlob);
        setBlobUrl(createdUrl);
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error
              ? err.message
              : "Could not assemble webcam & microphone recording."
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void assembleRecording();

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [orderedRecordings, reloadToken]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, blobUrl]);

  function handleLoadedMetadata() {
    const video = videoRef.current;
    if (!video) return;

    // MediaRecorder WebM blobs often report duration=Infinity; force demuxer scan so seeking works
    if (!Number.isFinite(video.duration) || video.duration === 0) {
      if (fixingDurationRef.current) return;
      fixingDurationRef.current = true;
      const onSeekedOrUpdate = () => {
        video.removeEventListener("timeupdate", onSeekedOrUpdate);
        video.removeEventListener("seeked", onSeekedOrUpdate);
        fixingDurationRef.current = false;
        const dur = Number.isFinite(video.duration) ? video.duration : null;
        setResolvedDurationSec(dur);
        const target = pendingSeekRef.current ?? 0;
        pendingSeekRef.current = null;
        video.currentTime = dur ? Math.min(target, Math.max(0, dur - 0.1)) : target;
      };
      video.addEventListener("timeupdate", onSeekedOrUpdate);
      video.addEventListener("seeked", onSeekedOrUpdate);
      try {
        video.currentTime = 1e101;
      } catch {
        fixingDurationRef.current = false;
      }
      return;
    }

    setResolvedDurationSec(video.duration);
    if (pendingSeekRef.current !== null) {
      const target = pendingSeekRef.current;
      pendingSeekRef.current = null;
      video.currentTime = Math.min(target, Math.max(0, video.duration - 0.1));
    }
  }

  function seekToOffset(offsetMs: number) {
    const video = videoRef.current;
    if (!video) return;
    const targetSec = Math.max(0, offsetMs / 1000 - 1);
    if (video.readyState < 1 || fixingDurationRef.current || !Number.isFinite(video.duration)) {
      pendingSeekRef.current = targetSec;
      return;
    }
    try {
      const clamped = Math.min(targetSec, Math.max(0, video.duration - 0.1));
      video.currentTime = clamped;
      void video.play().catch(() => {});
    } catch {
      pendingSeekRef.current = targetSec;
    }
  }

  return (
    <section className="surface-card rounded-2xl p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
            <Video className="h-4 w-4 text-rose-500" />
            Candidate Webcam &amp; Microphone Recording
          </h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Full-session video + microphone audio playback with synchronized
            proctoring anomaly markers.
          </p>
        </div>

        {orderedRecordings.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-500">
              <Mic className="h-3 w-3" />
              Video + Audio · {orderedRecordings.length} chunks (
              {formatBytes(totalSizeBytes)})
            </span>
            <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-2)] p-0.5 text-[11px]">
              {[1, 1.5, 2].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => setPlaybackRate(rate)}
                  className={`rounded-md px-2 py-0.5 font-mono font-semibold transition-colors ${
                    playbackRate === rate
                      ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {rate}x
                </button>
              ))}
            </div>
            {blobUrl && (
              <a
                href={blobUrl}
                download={`promptbench-proctoring-${sessionId.slice(0, 8)}.webm`}
                className="btn-tactile inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
              >
                <Download className="h-3.5 w-3.5" />
                Download .webm
              </a>
            )}
          </div>
        )}
      </div>

      {orderedRecordings.length === 0 && proctoringEvents.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-6 text-center text-xs text-[var(--text-muted)]">
          No webcam/microphone recording chunks or proctoring flags were captured for this session.
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: Video + Audio Player (or Event-Only Mode Notice) */}
          <div className="lg:col-span-7">
            {orderedRecordings.length === 0 ? (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-6 text-center text-xs text-[var(--text-muted)]">
                <Camera className="h-6 w-6 text-[var(--accent)]" />
                <p className="font-semibold text-[var(--text-primary)]">
                  Event-Only Snapshot Mode / Short Session
                </p>
                <p className="max-w-sm">
                  No 10s WebM video chunks were uploaded for this session, but all
                  timestamped proctoring flags and evidence snapshots are listed on the right.
                </p>
              </div>
            ) : (
            <>
            <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-[var(--border-strong)] bg-slate-950">
              {loading && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-slate-950/90 text-xs text-slate-300">
                  <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" />
                  <span>
                    Assembling recording ({loadedCount} /{" "}
                    {orderedRecordings.length} chunks)...
                  </span>
                </div>
              )}

              {loadError && !loading && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-slate-950/95 p-4 text-center text-xs text-rose-400">
                  <AlertTriangle className="h-6 w-6" />
                  <p className="max-w-sm">{loadError}</p>
                  <button
                    type="button"
                    onClick={() => setReloadToken((n) => n + 1)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry Loading Video
                  </button>
                </div>
              )}

              {blobUrl && (
                <video
                  ref={videoRef}
                  src={blobUrl}
                  controls
                  playsInline
                  preload="auto"
                  onLoadedMetadata={handleLoadedMetadata}
                  onError={() => {
                    const code = videoRef.current?.error?.code;
                    setLoadError(
                      `Browser could not decode this WebM recording (MediaError ${code ?? "unknown"}). Try downloading the .webm file.`
                    );
                  }}
                  className="h-full w-full bg-black object-contain"
                />
              )}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" />
                {resolvedDurationSec !== null
                  ? `Duration: ${formatOffset(resolvedDurationSec * 1000)}`
                  : `Approx. recorded length: ~${formatOffset(approxDurationMs)}`}
                {failedChunks.length > 0 && (
                  <span className="ml-1 text-amber-500">
                    ({failedChunks.length} chunk{failedChunks.length > 1 ? "s" : ""} skipped after retry)
                  </span>
                )}
              </span>
              <span>
                Tip: Ensure your browser tab is unmuted to hear candidate
                microphone audio.
              </span>
            </div>
            </>
            )}
          </div>

          {/* Right: Interactive Proctoring Anomaly Timeline + Snapshots */}
          <div className="flex min-h-0 flex-col lg:col-span-5">
            <div className="mb-2 flex items-center justify-between text-xs font-semibold text-[var(--text-primary)]">
              <span>Proctoring Flags ({proctoringEvents.length})</span>
              {snapshotEvents.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                  <Camera className="h-3 w-3" />
                  {snapshotEvents.length} snapshots
                </span>
              )}
            </div>

            {proctoringEvents.length === 0 ? (
              <div className="flex flex-1 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-4 text-center text-xs text-emerald-500">
                No camera, movement, audio, or tab-switch anomalies flagged
                during this session.
              </div>
            ) : (
              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {proctoringEvents.map((ev) => {
                  const sev = ev.severity || "low";
                  const badgeCls =
                    sev === "high"
                      ? "bg-rose-500/15 text-rose-400 border-rose-500/30"
                      : sev === "medium"
                      ? "bg-amber-500/15 text-amber-400 border-amber-500/30"
                      : "bg-cyan-500/15 text-cyan-400 border-cyan-500/30";

                  return (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${badgeCls}`}
                          >
                            {sev}
                          </span>
                          <span className="truncate font-semibold text-[var(--text-primary)]">
                            {EVENT_LABELS[ev.event_type] || ev.event_type}
                          </span>
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
                          {new Date(ev.created_at).toLocaleTimeString("en-US", {
                            hour: "numeric",
                            minute: "2-digit",
                            second: "2-digit",
                          })}
                          {typeof ev.session_offset_ms === "number"
                            ? ` · @ ${formatOffset(ev.session_offset_ms)}`
                            : ""}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {ev.snapshotUrl && (
                          <button
                            type="button"
                            onClick={() => setLightboxUrl(ev.snapshotUrl!)}
                            className="overflow-hidden rounded-md border border-[var(--border-strong)] hover:border-[var(--accent)]"
                            title="View captured snapshot"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={ev.snapshotUrl}
                              alt={ev.event_type}
                              className="h-9 w-12 object-cover"
                            />
                          </button>
                        )}
                        {typeof ev.session_offset_ms === "number" && blobUrl && (
                          <button
                            type="button"
                            onClick={() => seekToOffset(ev.session_offset_ms!)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] hover:opacity-90"
                            title="Jump to this moment in the recording"
                          >
                            <Play className="h-3 w-3" />
                            {formatOffset(ev.session_offset_ms)}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Snapshot Lightbox Modal */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-2xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-950 p-3 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              className="absolute right-3 top-3 rounded-lg bg-slate-900/80 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
              aria-label="Close snapshot"
            >
              <X className="h-4 w-4" />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={lightboxUrl}
              alt="Proctoring anomaly snapshot"
              className="max-h-[75vh] w-auto rounded-xl object-contain"
            />
          </div>
        </div>
      )}
    </section>
  );
}
