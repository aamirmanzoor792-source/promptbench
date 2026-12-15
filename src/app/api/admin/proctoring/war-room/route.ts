import { createServerSupabase } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Server-Sent Events (SSE) stream for the 600-Student Real-Time Proctoring War-Room.
 * Reads O(1) pre-aggregated composite risk scores (or falls back gracefully to
 * integrity_events aggregation if migration 0003 hasn't been applied yet).
 */
export async function GET(request: Request) {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "admin" && profile?.role !== "evaluator") {
    return new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();

  async function buildWarRoomPayload() {
    const { data: sessions } = await supabase
      .from("candidate_sessions")
      .select("*, challenge:challenges(title)")
      .eq("is_practice", false)
      .order("updated_at", { ascending: false })
      .limit(100);

    const sessionList = sessions ?? [];
    const hasPreAggregated = sessionList.some(
      (s) => typeof (s as Record<string, unknown>).risk_score === "number"
    );

    const fallbackCounts = new Map<
      string,
      { high: number; med: number; low: number; tabs: number }
    >();

    if (!hasPreAggregated && sessionList.length > 0) {
      const ids = sessionList.map((s) => s.id as string);
      const { data: events } = await supabase
        .from("integrity_events")
        .select("session_id, event_type, severity")
        .in("session_id", ids);

      for (const ev of events ?? []) {
        const sid = ev.session_id as string;
        const curr = fallbackCounts.get(sid) || {
          high: 0,
          med: 0,
          low: 0,
          tabs: 0,
        };
        if (ev.severity === "high") curr.high++;
        else if (ev.severity === "medium") curr.med++;
        else curr.low++;
        if (ev.event_type === "tab_switched" || ev.event_type === "tab_blur") {
          curr.tabs++;
        }
        fallbackCounts.set(sid, curr);
      }
    }

    const rows = sessionList
      .map((s) => {
        const rec = s as Record<string, unknown>;
        const fb = fallbackCounts.get(s.id as string);
        const high = Number(rec.high_violations_count ?? fb?.high ?? 0);
        const med = Number(rec.medium_violations_count ?? fb?.med ?? 0);
        const low = Number(rec.low_violations_count ?? fb?.low ?? 0);
        const tabs = Number(rec.tab_switch_count ?? fb?.tabs ?? 0);
        const computedRisk = Math.min(
          100,
          high * 25 + med * 8 + low * 2 + tabs * 5
        );
        const risk = Number(rec.risk_score ?? computedRisk);
        return {
          id: s.id as string,
          candidate_name: s.candidate_name as string,
          candidate_email: s.candidate_email as string,
          phase: s.phase as string,
          challenge_title:
            (s.challenge as { title?: string } | null)?.title || "Assessment",
          high_count: high,
          medium_count: med,
          low_count: low,
          tab_switches: tabs,
          risk_score: risk,
          risk_tier:
            risk >= 50 ? "CRITICAL" : risk >= 20 ? "ELEVATED" : "NORMAL",
          updated_at: s.updated_at as string,
        };
      })
      .sort((a, b) => b.risk_score - a.risk_score);

    return {
      timestamp: new Date().toISOString(),
      total_monitored: rows.length,
      critical_count: rows.filter((r) => r.risk_tier === "CRITICAL").length,
      elevated_count: rows.filter((r) => r.risk_tier === "ELEVATED").length,
      candidates: rows.slice(0, 50),
    };
  }

  const url = new URL(request.url);
  if (url.searchParams.get("snapshot") === "1") {
    const payload = await buildWarRoomPayload();
    return new Response(JSON.stringify(payload), {
      headers: { "Content-Type": "application/json" },
    });
  }

  let closed = false;
  const stream = new ReadableStream({
    async start(controller) {
      const send = async () => {
        if (closed) return;
        try {
          const payload = await buildWarRoomPayload();
          controller.enqueue(
            encoder.encode(`event: war_room\ndata: ${JSON.stringify(payload)}\n\n`)
          );
        } catch {
          // Ignore transient stream tick error
        }
      };

      await send();
      const interval = setInterval(() => {
        void send();
      }, 1000);

      request.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(interval);
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
