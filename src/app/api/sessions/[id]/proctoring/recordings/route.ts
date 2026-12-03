import { NextResponse } from "next/server";
import { z } from "zod";
import { createServerSupabase } from "@/lib/supabase/server";

const recordingChunkSchema = z.object({
  chunkIndex: z.number().int().min(0),
  storagePath: z.string().min(1).max(500),
  mimeType: z.string().min(1).max(100).default("video/webm"),
  durationMs: z.number().int().min(0).default(0),
  sizeBytes: z.number().int().min(0).default(0),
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
    .from("proctoring_recordings")
    .select("*")
    .eq("session_id", id)
    .order("chunk_index", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ recordings: data ?? [] });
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
  const parsed = recordingChunkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid recording chunk payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { data: session, error: sessionErr } = await supabase
    .from("candidate_sessions")
    .select("id")
    .eq("id", id)
    .single();

  if (sessionErr || !session) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  const { data, error } = await supabase
    .from("proctoring_recordings")
    .upsert(
      {
        session_id: id,
        chunk_index: parsed.data.chunkIndex,
        storage_path: parsed.data.storagePath,
        mime_type: parsed.data.mimeType,
        duration_ms: parsed.data.durationMs,
        size_bytes: parsed.data.sizeBytes,
      },
      { onConflict: "session_id,chunk_index" }
    )
    .select("*")
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ recording: data }, { status: 201 });
}
