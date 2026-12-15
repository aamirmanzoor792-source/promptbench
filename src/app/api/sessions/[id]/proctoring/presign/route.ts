import { NextResponse } from "next/server";
import { z } from "zod";
import { createServerSupabase } from "@/lib/supabase/server";
import { createR2PresignedUrl, getR2Config } from "@/lib/storage/r2-presign";

const presignSchema = z.object({
  eventType: z.string().min(1).max(64),
  contentType: z
    .enum(["image/jpeg", "image/webp", "video/webm", "video/mp4"])
    .default("image/jpeg"),
});

/**
 * Generates a 60-second direct pre-signed PUT URL for Cloudflare R2 (when configured)
 * so violation snapshots bypass Next.js server memory completely.
 * Falls back cleanly to Supabase Storage client upload when R2 env vars are unset.
 */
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
  const parsed = presignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid presign request" },
      { status: 400 }
    );
  }

  const { data: session } = await supabase
    .from("candidate_sessions")
    .select("id")
    .eq("id", id)
    .single();

  if (!session) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  const ext = parsed.data.contentType.includes("webp")
    ? "webp"
    : parsed.data.contentType.includes("webm")
      ? "webm"
      : parsed.data.contentType.includes("mp4")
        ? "mp4"
        : "jpg";
  const safeEvent = parsed.data.eventType
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_");
  const objectKey = `${id}/${Date.now()}-${safeEvent}.${ext}`;

  const r2 = getR2Config();
  if (!r2) {
    return NextResponse.json({
      provider: "supabase_storage",
      objectKey,
      uploadUrl: null,
      expiresInSeconds: 60,
    });
  }

  const uploadUrl = createR2PresignedUrl({
    config: r2,
    method: "PUT",
    objectKey,
    expiresInSeconds: 60,
    contentType: parsed.data.contentType,
  });

  return NextResponse.json({
    provider: "cloudflare_r2",
    objectKey,
    uploadUrl,
    expiresInSeconds: 60,
  });
}
