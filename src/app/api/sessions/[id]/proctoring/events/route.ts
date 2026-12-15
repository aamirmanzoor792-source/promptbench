import { NextResponse } from "next/server";
import { z } from "zod";
import { createServerSupabase } from "@/lib/supabase/server";

const proctoringEventSchema = z.object({
  eventType: z.enum([
    "FACE_MISSING",
    "MULTIPLE_FACES",
    "LOOKING_AWAY",
    "RAPID_MOVEMENT",
    "MOBILE_PHONE_DETECTED",
    "IDENTITY_MISMATCH",
    "CAMERA_BLOCKED",
    "CAMERA_DISCONNECTED",
    "CAMERA_PERMISSION_DENIED",
    "MIC_DISCONNECTED",
    "MIC_PERMISSION_DENIED",
    "LOUD_AUDIO_DETECTED",
  ]),
  severity: z.enum(["low", "medium", "high"]),
  confidence: z.number().min(0).max(1),
  sessionOffsetMs: z.number().int().min(0),
  snapshotPath: z.string().min(1).max(500).optional(),
  metadata: z.record(z.unknown()).default({}),
});

const batchSchema = z.object({
  events: z.array(proctoringEventSchema).min(1).max(50),
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await supabase
    .from("integrity_events")
    .select("*")
    .eq("session_id", id)
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ events: data ?? [] });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = batchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid proctoring event payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  // Verify session exists and is accessible under RLS
  const { data: session, error: sessionErr } = await supabase
    .from("candidate_sessions")
    .select("id")
    .eq("id", id)
    .single();

  if (sessionErr || !session) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  const rows = parsed.data.events.map((ev) => ({
    session_id: id,
    event_type: ev.eventType,
    severity: ev.severity,
    confidence: ev.confidence,
    session_offset_ms: ev.sessionOffsetMs,
    snapshot_path: ev.snapshotPath ?? null,
    metadata: ev.metadata,
  }));

  const { data, error } = await supabase
    .from("integrity_events")
    .insert(rows)
    .select("id, event_type, severity, session_offset_ms, created_at");

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Publish MEDIUM/HIGH alerts to Upstash Redis Pub/Sub channel when configured
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (redisUrl && redisToken) {
    const highMed = rows.filter((r) => r.severity !== "low");
    if (highMed.length > 0) {
      void fetch(`${redisUrl.replace(/\/$/, "")}/publish/proctoring_alerts`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${redisToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sessionId: id, events: highMed }),
      }).catch(() => {});
    }
  }

  return NextResponse.json({ logged: data?.length ?? 0, events: data ?? [] }, { status: 201 });
}
