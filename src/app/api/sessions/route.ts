import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import {
  isDemoCandidateEmail,
  isPrefilledDemoChallenge,
} from "@/lib/demo-candidate";
import type { SupportedLanguage } from "@/types/assessment";

export async function GET() {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await supabase
    .from("candidate_sessions")
    .select(
      `
      *,
      challenge:challenges(id, slug, title, difficulty, time_limit_minutes, token_budget),
      scorecard:scorecards(*)
    `
    )
    .order("started_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ sessions: data ?? [] });
}

export async function POST(request: Request) {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as {
    challenge_id?: string;
    language?: SupportedLanguage;
    is_practice?: boolean;
  };

  if (!body.challenge_id) {
    return NextResponse.json(
      { error: "challenge_id is required" },
      { status: 400 }
    );
  }

  const language: SupportedLanguage =
    body.language === "javascript" ? "javascript" : "python";
  const isPractice = Boolean(body.is_practice);

  const [{ data: profile }, { data: challenge, error: chError }] =
    await Promise.all([
      supabase.from("profiles").select("*").eq("id", user.id).single(),
      supabase
        .from("challenges")
        .select("*")
        .eq("id", body.challenge_id)
        .single(),
    ]);

  if (chError || !challenge) {
    return NextResponse.json({ error: "Challenge not found" }, { status: 404 });
  }

  const candidateEmail = profile?.email || user.email || "";
  const isDemoCandidate = isDemoCandidateEmail(candidateEmail);

  // Enforce strict single-access lock for candidates on official exams (practice sessions & demo candidate account remain allowed)
  if (!isPractice && profile?.role === "candidate" && !isDemoCandidate) {
    const { data: existingOfficial } = await supabase
      .from("candidate_sessions")
      .select("id, phase")
      .eq("user_id", user.id)
      .eq("is_practice", false)
      .limit(1);

    if (existingOfficial && existingOfficial.length > 0) {
      return NextResponse.json(
        {
          error:
            "You can access the official assessment only once. Visit your Profile to check your assessment status.",
        },
        { status: 403 }
      );
    }
  }

  // Inherit pre-assigned evaluator from candidate_applications if Admin assigned one
  let assignedEvaluatorId: string | null = null;
  if (!isPractice) {
    const { data: appMatch } = await supabase
      .from("candidate_applications")
      .select("assigned_evaluator_id")
      .or(`user_id.eq.${user.id},email.ilike.${profile?.email || user.email || ""}`)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    assignedEvaluatorId = appMatch?.assigned_evaluator_id ?? null;
  }

  const starterCode =
    (challenge.starter_code as Record<string, string>)?.[language] || "";
  const referenceSolution =
    (challenge.reference_solution as Record<string, string>)?.[language] || "";
  const usePrefilledDemoSolution =
    isDemoCandidate &&
    isPrefilledDemoChallenge(challenge.slug) &&
    Boolean(referenceSolution.trim());
  const initialCode = usePrefilledDemoSolution ? referenceSolution : starterCode;
  const expiresAt = new Date(
    Date.now() + (challenge.time_limit_minutes || 45) * 60 * 1000
  ).toISOString();

  const { data: session, error: insertError } = await supabase
    .from("candidate_sessions")
    .insert({
      challenge_id: challenge.id,
      user_id: user.id,
      candidate_name: profile?.full_name || user.email?.split("@")[0] || "Candidate",
      candidate_email: candidateEmail,
      is_synthetic: false,
      is_practice: isPractice,
      assigned_evaluator_id: assignedEvaluatorId,
      language,
      phase: "coding",
      current_code: initialCode,
      token_budget: challenge.token_budget || 6000,
      tokens_used: usePrefilledDemoSolution ? 600 : 0,
      tokens_saved: usePrefilledDemoSolution ? 220 : 0,
      expires_at: expiresAt,
    })
    .select("*")
    .single();

  if (insertError || !session) {
    return NextResponse.json(
      { error: insertError?.message || "Failed to create session" },
      { status: 500 }
    );
  }

  const initTasks: Array<PromiseLike<unknown>> = [
    supabase.from("code_revisions").insert({
      session_id: session.id,
      revision_number: 1,
      source: usePrefilledDemoSolution ? "ai_apply" : "starter",
      code: initialCode,
      note: usePrefilledDemoSolution
        ? `Pre-loaded working ${language} solution for live demo (ready for Run Tests & Bug Injection)`
        : `Initialized ${language} starter template`,
    }),
    supabase.from("integrity_events").insert({
      session_id: session.id,
      event_type: "session_start",
      metadata: {
        language,
        challenge_slug: challenge.slug,
        ...(usePrefilledDemoSolution ? { demo_prefilled: true } : {}),
      },
    }),
  ];

  if (usePrefilledDemoSolution) {
    initTasks.push(
      supabase.from("prompt_turns").insert({
        session_id: session.id,
        turn_number: 1,
        phase: "coding",
        user_prompt: `Implement the sliding window API rate limiter in ${language} over (t - window_sec, t] using per-client queues in O(1) amortized time per request.`,
        ai_response: `Here is a clean O(1) amortized sliding window rate limiter implementation in ${language} that evicts timestamps at or before \`t - window_sec\` per client:\n\n\`\`\`${language}\n${initialCode}\n\`\`\``,
        extracted_code: initialCode,
        prompt_tokens: 310,
        completion_tokens: 290,
        cached_tokens: 0,
        naive_tokens_estimate: 820,
        tokens_saved: 220,
        context_strategy: "standard",
        efficiency_hints: [],
      })
    );
  }

  await Promise.all(initTasks);

  return NextResponse.json({ session }, { status: 201 });
}
