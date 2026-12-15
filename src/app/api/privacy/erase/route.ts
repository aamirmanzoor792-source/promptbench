import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminSupabase, createServerSupabase } from "@/lib/supabase/server";

const eraseSchema = z.object({
  userId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  retentionDays: z.number().int().min(1).max(365).optional(),
  mode: z.enum(["erase_subject", "purge_expired"]).default("erase_subject"),
});

/**
 * DPDP Act 2023 / Rules 2025 Right-to-Erasure & Retention Purge endpoint.
 * Admins can erase a candidate's biometric/proctoring media & PII, or candidates
 * can request erasure of their own biometric & snapshot data post-assessment.
 */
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

  const body = await request.json().catch(() => null);
  const parsed = eraseSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid privacy erasure payload" },
      { status: 400 }
    );
  }

  const isAdmin = profile?.role === "admin";
  if (parsed.data.mode === "purge_expired") {
    if (!isAdmin) {
      return NextResponse.json({ error: "Admin access required" }, { status: 403 });
    }
    const { data, error } = await supabase.rpc("purge_expired_proctoring_data", {
      p_retention_days: parsed.data.retentionDays ?? 30,
    });
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, mode: "purge_expired", result: data });
  }

  const targetUserId = parsed.data.userId || user.id;
  if (!isAdmin && targetUserId !== user.id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let dbClient = supabase;
  try {
    dbClient = createAdminSupabase();
  } catch {
    // Fallback to authenticated client
  }

  let sessionQuery = dbClient
    .from("candidate_sessions")
    .select("id")
    .eq("user_id", targetUserId);
  if (parsed.data.sessionId) {
    sessionQuery = sessionQuery.eq("id", parsed.data.sessionId);
  }

  const { data: sessions } = await sessionQuery;
  const sessionIds = (sessions ?? []).map((s) => s.id as string);

  if (sessionIds.length > 0) {
    // Collect storage object paths before clearing DB metadata
    const [{ data: snapEvents }, { data: recRows }] = await Promise.all([
      dbClient
        .from("integrity_events")
        .select("snapshot_path")
        .in("session_id", sessionIds)
        .not("snapshot_path", "is", null),
      dbClient
        .from("proctoring_recordings")
        .select("storage_path")
        .in("session_id", sessionIds),
    ]);

    const snapPaths = (snapEvents ?? [])
      .map((e) => e.snapshot_path as string)
      .filter((p) => p && !p.startsWith("r2://"));
    const recPaths = (recRows ?? [])
      .map((r) => r.storage_path as string)
      .filter(Boolean);

    if (snapPaths.length > 0) {
      await dbClient.storage.from("proctoring-snapshots").remove(snapPaths);
    }
    if (recPaths.length > 0) {
      await dbClient.storage.from("proctoring-recordings").remove(recPaths);
    }

    await Promise.all([
      dbClient
        .from("candidate_sessions")
        .update({
          face_embedding_enc: null,
          candidate_name: "[ERASED]",
          candidate_email: `erased-${targetUserId.slice(0, 8)}@redacted.local`,
        })
        .in("id", sessionIds),
      dbClient
        .from("integrity_events")
        .update({ snapshot_path: null })
        .in("session_id", sessionIds),
      dbClient
        .from("proctoring_recordings")
        .delete()
        .in("session_id", sessionIds),
    ]);
  }

  if (isAdmin) {
    await dbClient.from("privacy_audit_logs").insert({
      actor_id: user.id,
      target_user_id: targetUserId,
      session_id: parsed.data.sessionId ?? null,
      action: "DPDP_RIGHT_TO_ERASURE",
      details: { erased_sessions: sessionIds.length },
    });
  }

  return NextResponse.json({
    ok: true,
    erased_sessions: sessionIds.length,
    target_user_id: targetUserId,
  });
}
