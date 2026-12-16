import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { dispatchEmailNotification } from "@/lib/engines/mailer";

interface BulkRecipient {
  email: string;
  name: string;
  score?: number | null;
  challenge?: string | null;
}

function interpolateTemplate(template: string, recipient: BulkRecipient): string {
  const scoreStr =
    typeof recipient.score === "number" && Number.isFinite(recipient.score)
      ? `${recipient.score.toFixed(1)}/100`
      : "N/A";
  const challengeStr = recipient.challenge?.trim() || "AI-Assisted Coding Assessment";
  return template
    .replace(/\{\{\s*name\s*\}\}/gi, recipient.name || "Candidate")
    .replace(/\{\{\s*score\s*\}\}/gi, scoreStr)
    .replace(/\{\{\s*challenge\s*\}\}/gi, challengeStr);
}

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
      { error: "Only Admins can send bulk candidate emails." },
      { status: 403 }
    );
  }

  const body = (await request.json()) as {
    recipients?: BulkRecipient[];
    subject?: string;
    body_template?: string;
    action_url?: string | null;
  };

  const subjectTemplate = (body.subject || "").trim();
  const bodyTemplate = (body.body_template || "").trim();
  if (!subjectTemplate || !bodyTemplate) {
    return NextResponse.json(
      { error: "Subject and email body are required." },
      { status: 400 }
    );
  }

  const rawRecipients = Array.isArray(body.recipients) ? body.recipients : [];
  const uniqueByEmail = new Map<string, BulkRecipient>();
  for (const r of rawRecipients) {
    const email = (r.email || "").trim().toLowerCase();
    if (!email.includes("@")) continue;
    if (!uniqueByEmail.has(email)) {
      uniqueByEmail.set(email, {
        email,
        name: (r.name || "").trim() || email.split("@")[0],
        score: r.score ?? null,
        challenge: r.challenge ?? null,
      });
    }
  }

  const targets = Array.from(uniqueByEmail.values()).slice(0, 500);
  if (targets.length === 0) {
    return NextResponse.json(
      { error: "No valid recipient email addresses found." },
      { status: 400 }
    );
  }

  const deliveryCounts: Record<string, number> = {
    sent_smtp: 0,
    sent_resend: 0,
    logged_outbox: 0,
  };

  for (const recipient of targets) {
    const subject = interpolateTemplate(subjectTemplate, recipient);
    const messageBody = interpolateTemplate(bodyTemplate, recipient);

    const { deliveryStatus } = await dispatchEmailNotification({
      supabase,
      recipientEmail: recipient.email,
      recipientName: recipient.name,
      emailType: "score_released",
      subject,
      body: messageBody,
      actionUrl: body.action_url || undefined,
    });
    deliveryCounts[deliveryStatus] = (deliveryCounts[deliveryStatus] || 0) + 1;
  }

  return NextResponse.json({
    sent_count: targets.length,
    delivery_counts: deliveryCounts,
  });
}
