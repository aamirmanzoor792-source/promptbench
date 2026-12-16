import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { createServerSupabase } from "@/lib/supabase/server";
import { estimateSessionCostUsd } from "@/lib/engines/ai-provider";
import type { ScorecardBreakdown } from "@/types/assessment";

export async function GET(request: Request) {
  const url = request ? new URL(request.url) : null;
  const filterParam = (url?.searchParams.get("filter") || "all").toLowerCase();
  const topNRaw = Number(url?.searchParams.get("topN") || "10");
  const topN = Number.isFinite(topNRaw) && topNRaw > 0 ? Math.min(200, Math.floor(topNRaw)) : 10;

  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "admin" && profile?.role !== "evaluator") {
    return NextResponse.json(
      { error: "Admin or Evaluator access required" },
      { status: 403 }
    );
  }

  const [{ data: sessions }, { data: turns }, { data: integrityLogs }] =
    await Promise.all([
      supabase
        .from("candidate_sessions")
        .select(
          `
        *,
        challenge:challenges(title, difficulty),
        scorecard:scorecards(*)
      `
        )
        .eq("is_practice", false)
        .order("started_at", { ascending: false }),
      supabase
        .from("prompt_turns")
        .select(
          `
        *,
        session:candidate_sessions!inner(candidate_name, candidate_email, is_practice)
      `
        )
        .eq("session.is_practice", false)
        .order("created_at", { ascending: true }),
      supabase
        .from("integrity_events")
        .select(
          `
        *,
        session:candidate_sessions!inner(candidate_name, candidate_email, is_practice, challenge:challenges(title))
      `
        )
        .eq("session.is_practice", false)
        .order("created_at", { ascending: true }),
    ]);

  // Apply optional cohort filter (top_scorers, passed, rejected, awaiting_evaluator, released)
  let exportSessions = [...(sessions ?? [])];
  if (filterParam === "passed") {
    exportSessions = exportSessions.filter((s) => {
      const sc = Array.isArray(s.scorecard) ? s.scorecard[0] : s.scorecard;
      return sc?.evaluator_decision === "passed";
    });
  } else if (filterParam === "rejected" || filterParam === "failed") {
    exportSessions = exportSessions.filter((s) => {
      const sc = Array.isArray(s.scorecard) ? s.scorecard[0] : s.scorecard;
      return sc?.evaluator_decision === "rejected";
    });
  } else if (filterParam === "awaiting_evaluator") {
    exportSessions = exportSessions.filter((s) => {
      const sc = Array.isArray(s.scorecard) ? s.scorecard[0] : s.scorecard;
      return Boolean(sc) && !sc?.evaluator_decision;
    });
  } else if (filterParam === "released") {
    exportSessions = exportSessions.filter((s) => {
      const sc = Array.isArray(s.scorecard) ? s.scorecard[0] : s.scorecard;
      return Boolean(sc?.score_released);
    });
  } else if (filterParam === "top_scorers") {
    exportSessions = exportSessions
      .filter((s) => {
        const sc = Array.isArray(s.scorecard) ? s.scorecard[0] : s.scorecard;
        return Boolean(sc);
      })
      .sort((a, b) => {
        const scA = Array.isArray(a.scorecard) ? a.scorecard[0] : a.scorecard;
        const scB = Array.isArray(b.scorecard) ? b.scorecard[0] : b.scorecard;
        const scoreDiff = Number(scB?.total_score || 0) - Number(scA?.total_score || 0);
        if (scoreDiff !== 0) return scoreDiff;
        const debugDiff =
          Number(scB?.debug_test_cases_score || 0) -
          Number(scA?.debug_test_cases_score || 0);
        if (debugDiff !== 0) return debugDiff;
        const effA = a.tokens_used > 0 ? Number(scA?.total_score || 0) / (a.tokens_used / 1000) : 0;
        const effB = b.tokens_used > 0 ? Number(scB?.total_score || 0) / (b.tokens_used / 1000) : 0;
        return effB - effA;
      })
      .slice(0, topN);
  }

  const exportedSessionIds = new Set(exportSessions.map((s) => String(s.id)));

  // Precompute per-session tab switch & total integrity event counts
  const tabSwitchCountBySession = new Map<string, number>();
  const integrityCountBySession = new Map<string, number>();
  for (const ev of integrityLogs ?? []) {
    const sid = String(ev.session_id);
    integrityCountBySession.set(sid, (integrityCountBySession.get(sid) || 0) + 1);
    if (ev.event_type === "tab_switched" || ev.event_type === "tab_blur") {
      tabSwitchCountBySession.set(sid, (tabSwitchCountBySession.get(sid) || 0) + 1);
    }
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "PromptBench AI Coding Assessment Platform";
  workbook.created = new Date();

  // Sheet 1: Candidate Scorecards Summary
  const summarySheet = workbook.addWorksheet("Candidate Scorecards");
  summarySheet.columns = [
    { header: "Rank", key: "rank", width: 8 },
    { header: "Candidate Name", key: "name", width: 22 },
    { header: "Email", key: "email", width: 30 },
    { header: "Challenge", key: "challenge", width: 28 },
    { header: "Decision", key: "decision", width: 14 },
    { header: "Language", key: "language", width: 12 },
    { header: "Type", key: "type", width: 12 },
    { header: "Prompt Quality (/40)", key: "pq", width: 20 },
    { header: "Prompt Improvement (/10)", key: "pi", width: 24 },
    { header: "Test Cases (/30)", key: "tc", width: 18 },
    { header: "Debug Tests (/20)", key: "dt", width: 18 },
    { header: "Total Score (/100)", key: "total", width: 18 },
    { header: "Tokens Used", key: "tokens_used", width: 14 },
    { header: "Token Budget", key: "token_budget", width: 14 },
    { header: "Budget %", key: "budget_pct", width: 12 },
    { header: "Tokens Saved", key: "tokens_saved", width: 14 },
    { header: "Est. Cost (USD)", key: "cost_usd", width: 16 },
    { header: "Cost Saved (USD)", key: "saved_usd", width: 16 },
    { header: "Efficiency (Pts/1K Tok)", key: "efficiency_idx", width: 22 },
    { header: "Tab Switches", key: "tab_switches", width: 14 },
    { header: "Integrity Events", key: "integrity_events", width: 16 },
    { header: "Verdict", key: "verdict", width: 42 },
  ];

  summarySheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  summarySheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF1E293B" },
  };

  exportSessions.forEach((s, idx) => {
    const sc = Array.isArray(s.scorecard) ? s.scorecard[0] : s.scorecard;
    const breakdown = sc?.rubric_breakdown as ScorecardBreakdown | undefined;
    const budgetPct =
      s.token_budget > 0
        ? Math.round((s.tokens_used / s.token_budget) * 100)
        : 0;

    const cost = estimateSessionCostUsd(s.tokens_used, s.tokens_saved);
    const totalScoreNum = sc ? Number(sc.total_score) : 0;
    const efficiencyIdx =
      s.tokens_used > 0
        ? Number((totalScoreNum / (s.tokens_used / 1000)).toFixed(1))
        : 0;
    const decisionLabel =
      sc?.evaluator_decision === "passed"
        ? "Passed"
        : sc?.evaluator_decision === "rejected"
          ? "Failed"
          : sc
            ? "Pending Review"
            : "In Progress";

    summarySheet.addRow({
      rank: idx + 1,
      name: s.candidate_name,
      email: s.candidate_email,
      challenge: s.challenge?.title || "—",
      decision: decisionLabel,
      language: s.language,
      type: s.is_synthetic ? "Benchmark" : "Live",
      pq: sc ? Number(sc.prompt_quality_score) : 0,
      pi: sc ? Number(sc.prompt_improvement_score) : 0,
      tc: sc ? Number(sc.test_cases_score) : 0,
      dt: sc ? Number(sc.debug_test_cases_score) : 0,
      total: totalScoreNum,
      tokens_used: s.tokens_used,
      token_budget: s.token_budget,
      budget_pct: `${budgetPct}%`,
      tokens_saved: s.tokens_saved,
      cost_usd: `$${cost.costUsd.toFixed(5)}`,
      saved_usd: `$${cost.savedUsd.toFixed(5)}`,
      efficiency_idx: efficiencyIdx,
      tab_switches: tabSwitchCountBySession.get(s.id) || 0,
      integrity_events: integrityCountBySession.get(s.id) || 0,
      verdict: breakdown?.overall_verdict || s.phase,
    });
  });

  // Sheet 2: Explainable Rubric Breakdown
  const rubricSheet = workbook.addWorksheet("Explainable Rubric");
  rubricSheet.columns = [
    { header: "Candidate", key: "name", width: 22 },
    { header: "Category", key: "category", width: 26 },
    { header: "Score", key: "score", width: 12 },
    { header: "Max", key: "max", width: 10 },
    { header: "Cited Turns", key: "turns", width: 16 },
    { header: "Explanation", key: "explanation", width: 64 },
  ];
  rubricSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  rubricSheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF312E81" },
  };

  for (const s of exportSessions) {
    const sc = Array.isArray(s.scorecard) ? s.scorecard[0] : s.scorecard;
    const b = sc?.rubric_breakdown as ScorecardBreakdown | undefined;
    if (!b) continue;
    for (const c of b.prompt_quality?.criteria ?? []) {
      rubricSheet.addRow({
        name: s.candidate_name,
        category: `Prompt Quality: ${c.criterion}`,
        score: c.score,
        max: c.max_score,
        turns: (c.cited_turns || []).join(", "),
        explanation: c.explanation,
      });
    }
    rubricSheet.addRow({
      name: s.candidate_name,
      category: "Prompt Improvement",
      score: b.prompt_improvement?.total ?? 0,
      max: b.prompt_improvement?.max ?? 10,
      turns: (b.prompt_improvement?.cited_turns || []).join(", "),
      explanation: b.prompt_improvement?.summary || "",
    });
    rubricSheet.addRow({
      name: s.candidate_name,
      category: "Test Cases",
      score: b.test_cases?.total ?? 0,
      max: b.test_cases?.max ?? 30,
      turns: "—",
      explanation: b.test_cases?.summary || "",
    });
    rubricSheet.addRow({
      name: s.candidate_name,
      category: "Debug Test Cases",
      score: b.debug_test_cases?.total ?? 0,
      max: b.debug_test_cases?.max ?? 20,
      turns: "—",
      explanation: b.debug_test_cases?.summary || "",
    });
  }

  // Sheet 3: Per-Turn Token Analytics
  const tokenSheet = workbook.addWorksheet("Token Usage Logs");
  tokenSheet.columns = [
    { header: "Candidate", key: "name", width: 22 },
    { header: "Turn #", key: "turn", width: 10 },
    { header: "Phase", key: "phase", width: 12 },
    { header: "Prompt Tokens", key: "pt", width: 16 },
    { header: "Completion Tokens", key: "ct", width: 18 },
    { header: "Cached Tokens", key: "cached", width: 16 },
    { header: "Naive Estimate", key: "naive", width: 16 },
    { header: "Tokens Saved", key: "saved", width: 16 },
    { header: "Prompt Excerpt", key: "excerpt", width: 60 },
  ];
  tokenSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  tokenSheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF065F46" },
  };

  for (const t of turns ?? []) {
    if (!exportedSessionIds.has(String(t.session_id))) continue;
    tokenSheet.addRow({
      name: t.session?.candidate_name || "Unknown",
      turn: t.turn_number,
      phase: t.phase,
      pt: t.prompt_tokens,
      ct: t.completion_tokens,
      cached: t.cached_tokens,
      naive: t.naive_tokens_estimate,
      saved: t.tokens_saved,
      excerpt: String(t.user_prompt || "").slice(0, 140),
    });
  }

  // Sheet 4: Proctoring & Integrity Logs
  const integritySheet = workbook.addWorksheet("Integrity Logs");
  integritySheet.columns = [
    { header: "Candidate Name", key: "name", width: 22 },
    { header: "Email", key: "email", width: 30 },
    { header: "Challenge", key: "challenge", width: 28 },
    { header: "Event Type", key: "event_type", width: 22 },
    { header: "Timestamp (UTC)", key: "timestamp", width: 24 },
    { header: "Metadata / Details", key: "metadata", width: 56 },
  ];
  integritySheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  integritySheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF92400E" },
  };

  for (const ev of integrityLogs ?? []) {
    if (!exportedSessionIds.has(String(ev.session_id))) continue;
    const sess = ev.session as unknown as {
      candidate_name?: string;
      candidate_email?: string;
      challenge?: { title?: string } | null;
    } | null;
    const rawType = String(ev.event_type || "");
    const displayType =
      rawType === "tab_switched" || rawType === "tab_blur"
        ? "Tab Switched"
        : rawType;

    integritySheet.addRow({
      name: sess?.candidate_name || "Unknown",
      email: sess?.candidate_email || "—",
      challenge: sess?.challenge?.title || "—",
      event_type: displayType,
      timestamp: ev.created_at
        ? new Date(ev.created_at).toISOString().replace("T", " ").slice(0, 19)
        : "—",
      metadata: JSON.stringify(ev.metadata ?? {}),
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();

  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="promptbench-${filterParam}-${new Date()
        .toISOString()
        .slice(0, 10)}.xlsx"`,
    },
  });
}
