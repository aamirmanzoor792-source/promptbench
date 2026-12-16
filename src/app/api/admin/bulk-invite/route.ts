import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { createServerSupabase } from "@/lib/supabase/server";
import { dispatchEmailNotification } from "@/lib/engines/mailer";
import {
  buildRandomBulkAssignments,
  type ParsedCandidateUploadRow,
  type ParsedEvaluatorUploadRow,
} from "@/lib/admin/bulk-import";

export async function POST(request: Request) {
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

  if (profile?.role !== "admin") {
    return NextResponse.json(
      { error: "Only Admins can dispatch bulk invitations." },
      { status: 403 }
    );
  }

  const origin =
    request.headers.get("origin") ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "http://localhost:3001";

  const body = (await request.json()) as {
    role?: "candidate" | "evaluator";
    candidates?: ParsedCandidateUploadRow[];
    application_ids?: string[];
    evaluators?: ParsedEvaluatorUploadRow[];
    challenge_pool_ids?: string[];
    problems_per_candidate?: number;
    evaluator_mode?: "random" | "fixed" | "none";
    fixed_evaluator_id?: string | null;
  };

  const nowIso = new Date().toISOString();

  // ---------------------------------------------------------------------------
  // 1. BULK EVALUATOR INVITATIONS
  // ---------------------------------------------------------------------------
  if (body.role === "evaluator") {
    const rawEvaluators = Array.isArray(body.evaluators) ? body.evaluators : [];
    const dedupedMap = new Map<string, ParsedEvaluatorUploadRow>();
    for (const ev of rawEvaluators) {
      const email = (ev.email || "").trim().toLowerCase();
      const fullName = (ev.full_name || "").trim();
      if (!email.includes("@") || fullName.length < 2) continue;
      if (!dedupedMap.has(email)) {
        dedupedMap.set(email, { full_name: fullName, email });
      }
    }

    const targets = Array.from(dedupedMap.values()).slice(0, 200);
    if (targets.length === 0) {
      return NextResponse.json(
        { error: "Provide at least one valid evaluator (name + email)." },
        { status: 400 }
      );
    }

    const { data: existingRows } = await supabase
      .from("candidate_applications")
      .select("id, email, status, invite_token")
      .eq("invite_role", "evaluator");

    const existingByEmail = new Map<
      string,
      { id: string; status: string; invite_token: string | null }
    >();
    for (const row of existingRows ?? []) {
      existingByEmail.set(String(row.email).toLowerCase(), {
        id: row.id,
        status: row.status,
        invite_token: row.invite_token,
      });
    }

    const results: Array<{
      full_name: string;
      email: string;
      invite_url: string;
      delivery_status: string;
    }> = [];

    for (const ev of targets) {
      const existing = existingByEmail.get(ev.email);
      const inviteToken =
        existing?.invite_token || randomBytes(16).toString("hex");
      const inviteUrl = `${origin}/register?invite=${inviteToken}`;

      if (existing) {
        await supabase
          .from("candidate_applications")
          .update({
            full_name: ev.full_name,
            status: existing.status === "registered" ? "registered" : "invited",
            invite_token: inviteToken,
            invited_at: nowIso,
          })
          .eq("id", existing.id);
      } else {
        await supabase.from("candidate_applications").insert({
          full_name: ev.full_name,
          email: ev.email,
          track: "Evaluator Review Panel",
          preferred_language: "python",
          status: "invited",
          invite_role: "evaluator",
          invite_token: inviteToken,
          assigned_challenge_ids: [],
          invited_at: nowIso,
        });
      }

      const { deliveryStatus } = await dispatchEmailNotification({
        supabase,
        recipientEmail: ev.email,
        recipientName: ev.full_name,
        emailType: "invite",
        subject: "You're Invited as an Evaluator on PromptBench",
        body: `Hi ${ev.full_name},\n\nAn Administrator has invited you to join PromptBench as an Assessment Evaluator.\n\nUse your personal, single-use registration link below to create your Evaluator account and access your assigned candidate review queue:\n${inviteUrl}\n\nNote: Account creation is invitation-only and locked to ${ev.email}.`,
        actionUrl: inviteUrl,
      });

      results.push({
        full_name: ev.full_name,
        email: ev.email,
        invite_url: inviteUrl,
        delivery_status: deliveryStatus,
      });
    }

    return NextResponse.json(
      {
        role: "evaluator",
        sent_count: results.length,
        invites: results,
      },
      { status: 201 }
    );
  }

  // ---------------------------------------------------------------------------
  // 2. BULK CANDIDATE INVITATIONS (RANDOM N PROBLEMS + RANDOM EVALUATORS)
  // ---------------------------------------------------------------------------
  const challengePoolIds = Array.from(
    new Set(
      Array.isArray(body.challenge_pool_ids)
        ? body.challenge_pool_ids.filter(Boolean)
        : []
    )
  );
  if (challengePoolIds.length === 0) {
    return NextResponse.json(
      { error: "Select at least one coding challenge in the challenge pool." },
      { status: 400 }
    );
  }

  const requestedCount = Number(body.problems_per_candidate);
  const problemsPerCandidate = Math.max(
    1,
    Math.min(
      Number.isFinite(requestedCount) && requestedCount >= 1
        ? Math.floor(requestedCount)
        : Math.min(2, challengePoolIds.length),
      challengePoolIds.length
    )
  );

  const candidateMap = new Map<
    string,
    {
      existingId?: string;
      full_name: string;
      email: string;
      track: string;
      preferred_language: "python" | "javascript";
      github_url: string | null;
    }
  >();

  // Load existing applications if application_ids were passed
  if (Array.isArray(body.application_ids) && body.application_ids.length > 0) {
    const { data: appRows } = await supabase
      .from("candidate_applications")
      .select("*")
      .in("id", body.application_ids);

    for (const row of appRows ?? []) {
      if (row.invite_role === "evaluator") continue;
      const email = String(row.email).toLowerCase();
      candidateMap.set(email, {
        existingId: row.id,
        full_name: row.full_name,
        email,
        track: row.track || "Full-Stack Engineer",
        preferred_language:
          row.preferred_language === "javascript" ? "javascript" : "python",
        github_url: row.github_url || null,
      });
    }
  }

  // Merge uploaded candidates
  if (Array.isArray(body.candidates)) {
    for (const c of body.candidates) {
      const email = (c.email || "").trim().toLowerCase();
      if (!email.includes("@")) continue;
      if (!candidateMap.has(email)) {
        candidateMap.set(email, {
          full_name: (c.full_name || "").trim() || email.split("@")[0],
          email,
          track: (c.track || "").trim() || "Full-Stack Engineer",
          preferred_language:
            c.preferred_language === "javascript" ? "javascript" : "python",
          github_url: c.github_url || null,
        });
      }
    }
  }

  const candidates = Array.from(candidateMap.values()).slice(0, 500);
  if (candidates.length === 0) {
    return NextResponse.json(
      { error: "Provide at least one valid candidate to invite." },
      { status: 400 }
    );
  }

  // Resolve evaluator pool for random / fixed assignment
  const evaluatorMode = body.evaluator_mode || "random";
  let evaluatorPoolIds: string[] = [];
  if (evaluatorMode === "random") {
    const { data: evalProfiles } = await supabase
      .from("profiles")
      .select("id")
      .eq("role", "evaluator");
    evaluatorPoolIds = (evalProfiles ?? []).map((e) => e.id);
  } else if (
    evaluatorMode === "fixed" &&
    typeof body.fixed_evaluator_id === "string" &&
    body.fixed_evaluator_id.trim().length > 0
  ) {
    evaluatorPoolIds = [body.fixed_evaluator_id.trim()];
  }

  const assignments = buildRandomBulkAssignments({
    count: candidates.length,
    challengePoolIds,
    problemsPerCandidate,
    evaluatorPoolIds,
  });

  // Fetch existing non-evaluator applications so re-uploads update cleanly
  const { data: existingApps } = await supabase
    .from("candidate_applications")
    .select("id, email, status, invite_token, invite_role")
    .neq("invite_role", "evaluator");

  const existingAppByEmail = new Map<
    string,
    { id: string; status: string; invite_token: string | null }
  >();
  for (const row of existingApps ?? []) {
    existingAppByEmail.set(String(row.email).toLowerCase(), {
      id: row.id,
      status: row.status,
      invite_token: row.invite_token,
    });
  }

  const results: Array<{
    full_name: string;
    email: string;
    invite_url: string;
    assigned_challenge_count: number;
    assigned_evaluator_id: string | null;
    delivery_status: string;
  }> = [];

  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const assignment = assignments[i];
    const existing = existingAppByEmail.get(cand.email);
    const targetId = cand.existingId || existing?.id;
    const inviteToken =
      existing?.invite_token || randomBytes(16).toString("hex");
    const inviteUrl = `${origin}/register?invite=${inviteToken}`;

    if (targetId) {
      await supabase
        .from("candidate_applications")
        .update({
          full_name: cand.full_name,
          track: cand.track,
          preferred_language: cand.preferred_language,
          github_url: cand.github_url,
          status: existing?.status === "registered" ? "registered" : "invited",
          invite_token: inviteToken,
          assigned_challenge_ids: assignment.challengeIds,
          assigned_evaluator_id: assignment.evaluatorId,
          invited_at: nowIso,
        })
        .eq("id", targetId);
    } else {
      await supabase.from("candidate_applications").insert({
        full_name: cand.full_name,
        email: cand.email,
        track: cand.track,
        preferred_language: cand.preferred_language,
        github_url: cand.github_url,
        status: "invited",
        invite_role: "candidate",
        invite_token: inviteToken,
        assigned_challenge_ids: assignment.challengeIds,
        assigned_evaluator_id: assignment.evaluatorId,
        invited_at: nowIso,
      });
    }

    const { deliveryStatus } = await dispatchEmailNotification({
      supabase,
      recipientEmail: cand.email,
      recipientName: cand.full_name,
      emailType: "invite",
      subject: "Your PromptBench Coding Assessment Access Link",
      body: `Hi ${cand.full_name},\n\nYou have been invited to complete your AI-Assisted Coding Assessment (${assignment.challengeIds.length} coding challenge(s) assigned for the ${cand.track} track).\n\nUse your personal registration link below to create your candidate account and start your timed assessment:\n${inviteUrl}\n\nGood luck!\nPromptBench Assessment Team`,
      actionUrl: inviteUrl,
    });

    results.push({
      full_name: cand.full_name,
      email: cand.email,
      invite_url: inviteUrl,
      assigned_challenge_count: assignment.challengeIds.length,
      assigned_evaluator_id: assignment.evaluatorId,
      delivery_status: deliveryStatus,
    });
  }

  return NextResponse.json(
    {
      role: "candidate",
      sent_count: results.length,
      problems_per_candidate: problemsPerCandidate,
      evaluator_pool_size: evaluatorPoolIds.length,
      invites: results,
    },
    { status: 201 }
  );
}
