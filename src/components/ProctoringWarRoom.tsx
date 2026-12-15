"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Radio, ShieldAlert, Eye, RefreshCw } from "lucide-react";

interface WarRoomCandidate {
  id: string;
  candidate_name: string;
  candidate_email: string;
  phase: string;
  challenge_title: string;
  high_count: number;
  medium_count: number;
  low_count: number;
  tab_switches: number;
  risk_score: number;
  risk_tier: "CRITICAL" | "ELEVATED" | "NORMAL";
  updated_at: string;
}

interface WarRoomSnapshot {
  timestamp: string;
  total_monitored: number;
  critical_count: number;
  elevated_count: number;
  candidates: WarRoomCandidate[];
}

export function ProctoringWarRoom() {
  const [liveEnabled, setLiveEnabled] = useState(false);
  const [snapshot, setSnapshot] = useState<WarRoomSnapshot | null>(null);
  const [connected, setConnected] = useState(false);

  async function loadOnce() {
    try {
      const res = await fetch("/api/admin/proctoring/war-room?snapshot=1");
      if (res.ok) {
        setSnapshot((await res.json()) as WarRoomSnapshot);
      }
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadOnce();
  }, []);

  useEffect(() => {
    if (!liveEnabled) {
      setConnected(false);
      return;
    }

    const es = new EventSource("/api/admin/proctoring/war-room");
    es.addEventListener("war_room", (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as WarRoomSnapshot;
        setSnapshot(parsed);
        setConnected(true);
      } catch {
        // ignore parse error
      }
    });
    es.onerror = () => setConnected(false);

    return () => {
      es.close();
      setConnected(false);
    };
  }, [liveEnabled]);

  return (
    <div className="surface-card mt-6 rounded-2xl p-6 lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
            <ShieldAlert className="h-4 w-4 text-rose-500" />
            Live Proctoring War-Room (SSE Risk Triage)
          </h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Exception-based 600-user queue sorted by Composite Risk Score{" "}
            <code className="rounded bg-[var(--surface-2)] px-1 font-mono text-[10px]">
              min(100, 25×High + 8×Med + 2×Low + 5×Tab)
            </code>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {snapshot && (
            <div className="flex items-center gap-2 text-xs">
              <span className="rounded-full bg-rose-500/15 px-2.5 py-1 font-semibold text-rose-500">
                Critical: {snapshot.critical_count}
              </span>
              <span className="rounded-full bg-amber-500/15 px-2.5 py-1 font-semibold text-amber-500">
                Elevated: {snapshot.elevated_count}
              </span>
            </div>
          )}
          <button
            type="button"
            onClick={loadOnce}
            className="btn-tactile inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setLiveEnabled((v) => !v)}
            className={`btn-tactile inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold text-white ${
              liveEnabled
                ? "bg-emerald-600 hover:bg-emerald-500"
                : "bg-indigo-600 hover:bg-indigo-500"
            }`}
          >
            <Radio className={`h-3.5 w-3.5 ${connected ? "animate-pulse" : ""}`} />
            {liveEnabled ? (connected ? "SSE Live" : "Connecting...") : "Start Live Stream"}
          </button>
        </div>
      </div>

      {snapshot && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                <th className="py-2 pr-3">Risk Tier</th>
                <th className="py-2 pr-3">Candidate</th>
                <th className="py-2 pr-3">Phase</th>
                <th className="py-2 pr-3">High / Med / Low / Tabs</th>
                <th className="py-2 pr-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {snapshot.candidates.slice(0, 12).map((c) => (
                <tr key={c.id} className="hover:bg-[var(--surface-2)]/60">
                  <td className="py-2.5 pr-3">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-bold ${
                        c.risk_tier === "CRITICAL"
                          ? "bg-rose-500/15 text-rose-500"
                          : c.risk_tier === "ELEVATED"
                            ? "bg-amber-500/15 text-amber-500"
                            : "bg-emerald-500/15 text-emerald-500"
                      }`}
                    >
                      {c.risk_tier} ({c.risk_score})
                    </span>
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold text-[var(--text-primary)]">
                      {c.candidate_name}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {c.challenge_title}
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-[11px] text-[var(--text-secondary)]">
                    {c.phase}
                  </td>
                  <td className="tabular-nums py-2.5 pr-3 font-mono text-[11px] text-[var(--text-secondary)]">
                    {c.high_count}H · {c.medium_count}M · {c.low_count}L ·{" "}
                    {c.tab_switches} Tabs
                  </td>
                  <td className="py-2.5 text-right">
                    <Link
                      href={`/admin/sessions/${c.id}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                    >
                      <Eye className="h-3 w-3" />
                      Inspect
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
