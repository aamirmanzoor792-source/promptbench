"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Send,
  Copy,
  Check,
  Mail,
  UserPlus,
  Loader2,
  ExternalLink,
  Shuffle,
  UserCheck,
  XCircle,
  Trash2,
  Search,
  Upload,
  Download,
  X,
  FileSpreadsheet,
} from "lucide-react";
import type {
  ParsedCandidateUploadRow,
  ParsedEvaluatorUploadRow,
} from "@/lib/admin/bulk-import";

export interface ApplicantRow {
  id: string;
  full_name: string;
  email: string;
  track: string;
  preferred_language: string;
  github_url: string | null;
  status: "pending" | "invited" | "registered" | "rejected";
  invite_role?: "candidate" | "evaluator";
  invite_token: string | null;
  assigned_challenge_ids: string[];
  assigned_evaluator_id?: string | null;
  invited_at: string | null;
  created_at: string;
}

export interface EmailNotificationRow {
  id: string;
  recipient_email: string;
  recipient_name: string;
  email_type: "invite" | "submission_received" | "score_released";
  subject: string;
  body: string;
  action_url: string | null;
  delivery_status: "sent_smtp" | "sent_resend" | "logged_outbox";
  created_at: string;
}

interface BulkCandidateModalRow extends ParsedCandidateUploadRow {
  selected: boolean;
  existingApplicationId?: string;
}

interface BulkEvaluatorModalRow extends ParsedEvaluatorUploadRow {
  selected: boolean;
}

interface BulkInviteResultRow {
  full_name: string;
  email: string;
  invite_url: string;
  assigned_challenge_count?: number;
  assigned_evaluator_id?: string | null;
  delivery_status: string;
}

function downloadTextFile(filename: string, content: string, mime = "text/csv;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ApplicantsInvitesPanel({
  applications,
  challenges,
  evaluators = [],
  emails,
  viewMode = "all",
}: {
  applications: ApplicantRow[];
  challenges: Array<{ id: string; title: string; difficulty: string }>;
  evaluators?: Array<{ id: string; full_name: string; email: string }>;
  emails: EmailNotificationRow[];
  viewMode?: "all" | "candidates" | "evaluators" | "outbox";
}) {
  const router = useRouter();
  const candidateFileInputRef = useRef<HTMLInputElement | null>(null);
  const evaluatorFileInputRef = useRef<HTMLInputElement | null>(null);

  const candidateApplications = applications.filter(
    (a) => a.invite_role !== "evaluator"
  );
  const evaluatorApplications = applications.filter(
    (a) => a.invite_role === "evaluator"
  );
  const pendingCandidates = candidateApplications.filter(
    (a) => a.status === "pending"
  );

  const [selectedChallenges, setSelectedChallenges] = useState<
    Record<string, string[]>
  >(() =>
    Object.fromEntries(
      applications.map((a) => [
        a.id,
        a.assigned_challenge_ids?.length > 0
          ? a.assigned_challenge_ids
          : challenges.slice(0, Math.min(2, challenges.length)).map((c) => c.id),
      ])
    )
  );
  const [selectedEvaluators, setSelectedEvaluators] = useState<
    Record<string, string>
  >(() =>
    Object.fromEntries(
      applications.map((a) => [
        a.id,
        a.assigned_evaluator_id || evaluators[0]?.id || "",
      ])
    )
  );
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [appSearch, setAppSearch] = useState("");
  const [appStatusFilter, setAppStatusFilter] = useState("all");
  const [outboxSearch, setOutboxSearch] = useState("");

  // Single Evaluator Onboarding state
  const [evalName, setEvalName] = useState("");
  const [evalEmail, setEvalEmail] = useState("");
  const [invitingEval, setInvitingEval] = useState(false);
  const [evalInviteUrl, setEvalInviteUrl] = useState<string | null>(null);

  // Bulk Candidate Upload & Configuration Modal state
  const [parsingFile, setParsingFile] = useState(false);
  const [showBulkCandModal, setShowBulkCandModal] = useState(false);
  const [bulkCandSourceLabel, setBulkCandSourceLabel] = useState("");
  const [bulkCandRows, setBulkCandRows] = useState<BulkCandidateModalRow[]>([]);
  const [bulkChallengePool, setBulkChallengePool] = useState<string[]>(() =>
    challenges.map((c) => c.id)
  );
  const [problemsPerCandidate, setProblemsPerCandidate] = useState<number>(() =>
    Math.max(1, Math.min(2, challenges.length || 1))
  );
  const [evaluatorMode, setEvaluatorMode] = useState<"random" | "fixed" | "none">(
    evaluators.length > 0 ? "random" : "none"
  );
  const [fixedEvaluatorId, setFixedEvaluatorId] = useState<string>(
    evaluators[0]?.id || ""
  );
  const [sendingBulkCand, setSendingBulkCand] = useState(false);
  const [bulkCandResults, setBulkCandResults] = useState<BulkInviteResultRow[] | null>(
    null
  );

  // Bulk Evaluator Upload Modal state
  const [showBulkEvalModal, setShowBulkEvalModal] = useState(false);
  const [bulkEvalSourceLabel, setBulkEvalSourceLabel] = useState("");
  const [bulkEvalRows, setBulkEvalRows] = useState<BulkEvaluatorModalRow[]>([]);
  const [sendingBulkEval, setSendingBulkEval] = useState(false);
  const [bulkEvalResults, setBulkEvalResults] = useState<BulkInviteResultRow[] | null>(
    null
  );

  async function handleFileUpload(
    file: File,
    kind: "candidate" | "evaluator"
  ) {
    setParsingFile(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("kind", kind);
      const res = await fetch("/api/admin/parse-upload", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || "Failed to parse uploaded file.");
        return;
      }
      if (!Array.isArray(data.rows) || data.rows.length === 0) {
        setErrorMsg(
          `No valid ${kind} email rows found in "${file.name}". Ensure columns include Name and Email.`
        );
        return;
      }

      if (kind === "candidate") {
        setBulkCandRows(
          (data.rows as ParsedCandidateUploadRow[]).map((r) => ({
            ...r,
            selected: true,
          }))
        );
        setBulkCandSourceLabel(
          `${file.name} (${data.rows.length} valid${
            data.skipped_count ? `, ${data.skipped_count} skipped` : ""
          })`
        );
        setBulkChallengePool(challenges.map((c) => c.id));
        setProblemsPerCandidate(Math.max(1, Math.min(2, challenges.length || 1)));
        setEvaluatorMode(evaluators.length > 0 ? "random" : "none");
        setBulkCandResults(null);
        setShowBulkCandModal(true);
      } else {
        setBulkEvalRows(
          (data.rows as ParsedEvaluatorUploadRow[]).map((r) => ({
            ...r,
            selected: true,
          }))
        );
        setBulkEvalSourceLabel(
          `${file.name} (${data.rows.length} valid${
            data.skipped_count ? `, ${data.skipped_count} skipped` : ""
          })`
        );
        setBulkEvalResults(null);
        setShowBulkEvalModal(true);
      }
    } catch {
      setErrorMsg("Network error while uploading file.");
    } finally {
      setParsingFile(false);
    }
  }

  function openPendingBulkModal() {
    if (pendingCandidates.length === 0) return;
    setErrorMsg(null);
    setBulkCandRows(
      pendingCandidates.map((a) => ({
        full_name: a.full_name,
        email: a.email,
        track: a.track,
        preferred_language:
          a.preferred_language === "javascript" ? "javascript" : "python",
        github_url: a.github_url,
        existingApplicationId: a.id,
        selected: true,
      }))
    );
    setBulkCandSourceLabel(`${pendingCandidates.length} Pending Applicant(s)`);
    setBulkChallengePool(challenges.map((c) => c.id));
    setProblemsPerCandidate(Math.max(1, Math.min(2, challenges.length || 1)));
    setEvaluatorMode(evaluators.length > 0 ? "random" : "none");
    setBulkCandResults(null);
    setShowBulkCandModal(true);
  }

  function togglePoolChallenge(id: string) {
    setBulkChallengePool((prev) => {
      if (prev.includes(id)) {
        if (prev.length <= 1) return prev;
        const next = prev.filter((c) => c !== id);
        setProblemsPerCandidate((curr) => Math.min(curr, next.length));
        return next;
      }
      return [...prev, id];
    });
  }

  async function handleDispatchBulkCandidates() {
    const selected = bulkCandRows.filter((r) => r.selected);
    if (selected.length === 0) {
      setErrorMsg("Select at least one candidate to invite.");
      return;
    }
    if (bulkChallengePool.length === 0) {
      setErrorMsg("Select at least one challenge in the eligible pool.");
      return;
    }

    setSendingBulkCand(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/admin/bulk-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "candidate",
          candidates: selected.map((r) => ({
            full_name: r.full_name,
            email: r.email,
            track: r.track,
            preferred_language: r.preferred_language,
            github_url: r.github_url,
          })),
          challenge_pool_ids: bulkChallengePool,
          problems_per_candidate: problemsPerCandidate,
          evaluator_mode: evaluatorMode,
          fixed_evaluator_id:
            evaluatorMode === "fixed" ? fixedEvaluatorId || null : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || "Bulk candidate invitation failed.");
        return;
      }
      setBulkCandResults(data.invites || []);
      setStatusMsg(
        `Dispatched ${data.sent_count} candidate invitation(s) (${data.problems_per_candidate} random problem(s) each${
          evaluatorMode === "random" && data.evaluator_pool_size > 0
            ? `, auto-assigned randomly across ${data.evaluator_pool_size} evaluator(s)`
            : ""
        }).`
      );
      router.refresh();
    } catch {
      setErrorMsg("Network error dispatching bulk candidate invitations.");
    } finally {
      setSendingBulkCand(false);
    }
  }

  async function handleDispatchBulkEvaluators() {
    const selected = bulkEvalRows.filter((r) => r.selected);
    if (selected.length === 0) {
      setErrorMsg("Select at least one evaluator to invite.");
      return;
    }
    setSendingBulkEval(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/admin/bulk-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "evaluator",
          evaluators: selected.map((r) => ({
            full_name: r.full_name,
            email: r.email,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || "Bulk evaluator invitation failed.");
        return;
      }
      setBulkEvalResults(data.invites || []);
      setStatusMsg(
        `Dispatched ${data.sent_count} evaluator invitation email(s).`
      );
      router.refresh();
    } catch {
      setErrorMsg("Network error dispatching bulk evaluator invitations.");
    } finally {
      setSendingBulkEval(false);
    }
  }

  function downloadInviteResultsCsv(rows: BulkInviteResultRow[], filename: string) {
    const header = "full_name,email,assigned_problems,delivery_status,invite_url";
    const lines = rows.map(
      (r) =>
        `"${r.full_name.replace(/"/g, '""')}","${r.email}",${
          r.assigned_challenge_count ?? 0
        },"${r.delivery_status}","${r.invite_url}"`
    );
    downloadTextFile(filename, [header, ...lines].join("\n"));
  }

  async function handleRejectInvite(appId: string) {
    setActionId(appId);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/applications/${appId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "rejected" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || "Could not reject invitation");
      } else {
        setStatusMsg("Invitation rejected and access link revoked.");
        router.refresh();
      }
    } finally {
      setActionId(null);
    }
  }

  async function handleDeleteInvite(appId: string) {
    setActionId(appId);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/applications/${appId}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || "Could not delete invitation");
      } else {
        setStatusMsg("Application / invitation deleted permanently.");
        router.refresh();
      }
    } finally {
      setActionId(null);
    }
  }

  async function handleInviteEvaluator(e: React.FormEvent) {
    e.preventDefault();
    setInvitingEval(true);
    setStatusMsg(null);
    setErrorMsg(null);
    setEvalInviteUrl(null);
    try {
      const res = await fetch("/api/admin/invite-evaluator", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ full_name: evalName, email: evalEmail }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || "Could not send evaluator invite");
      } else {
        setEvalName("");
        setEvalEmail("");
        setEvalInviteUrl(data.invite_url || null);
        setStatusMsg(
          `Evaluator invitation emailed (${data.delivery_status}). They can now register via their personal invite link.`
        );
        router.refresh();
      }
    } finally {
      setInvitingEval(false);
    }
  }

  function toggleChallenge(appId: string, challengeId: string) {
    setSelectedChallenges((prev) => {
      const curr = prev[appId] || [];
      return {
        ...prev,
        [appId]: curr.includes(challengeId)
          ? curr.filter((id) => id !== challengeId)
          : [...curr, challengeId],
      };
    });
  }

  function assignRandomChallenges(appId: string) {
    if (challenges.length === 0) return;
    const k = Math.min(2, challenges.length);
    const shuffled = [...challenges].sort(() => Math.random() - 0.5).slice(0, k);
    setSelectedChallenges((prev) => ({
      ...prev,
      [appId]: shuffled.map((c) => c.id),
    }));
    if (evaluators.length > 0) {
      const randomEval =
        evaluators[Math.floor(Math.random() * evaluators.length)];
      setSelectedEvaluators((prev) => ({ ...prev, [appId]: randomEval.id }));
    }
    setStatusMsg(
      `Randomly picked ${shuffled.length} challenge(s) (${shuffled
        .map((c) => c.title)
        .join(", ")})${
        evaluators.length > 0 ? " + random evaluator" : ""
      }. Click Approve & Send Access Link to dispatch.`
    );
  }

  async function handleSendInvite(appId: string) {
    const ids = selectedChallenges[appId] || [];
    if (ids.length === 0) {
      setErrorMsg("Please select at least one challenge to assign.");
      return;
    }
    setSendingId(appId);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/applications/${appId}/invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assigned_challenge_ids: ids,
          assigned_evaluator_id: selectedEvaluators[appId] || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || "Could not send invite");
      } else {
        setStatusMsg(
          `Access link, ${ids.length} challenge(s), and evaluator saved & emailed (${data.delivery_status}).`
        );
        router.refresh();
      }
    } finally {
      setSendingId(null);
    }
  }

  function copyLink(id: string, url: string) {
    navigator.clipboard.writeText(url).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  }

  const showEvaluatorsSection = viewMode === "all" || viewMode === "evaluators";
  const showCandidatesSection = viewMode === "all" || viewMode === "candidates";
  const showOutboxSection = viewMode === "all" || viewMode === "outbox";

  const visibleCandidateApps = (
    viewMode === "candidates" ? candidateApplications : applications
  ).filter((a) => {
    if (appStatusFilter !== "all" && a.status !== appStatusFilter) return false;
    if (appSearch.trim()) {
      const q = appSearch.trim().toLowerCase();
      return `${a.full_name} ${a.email} ${a.track}`.toLowerCase().includes(q);
    }
    return true;
  });

  const visibleEmails = emails.filter((em) => {
    if (!outboxSearch.trim()) return true;
    const q = outboxSearch.trim().toLowerCase();
    return `${em.recipient_name} ${em.recipient_email} ${em.subject} ${em.email_type}`
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-6">
      {/* Hidden file inputs for CSV / Excel / TSV / JSON bulk upload */}
      <input
        ref={candidateFileInputRef}
        type="file"
        accept=".csv,.xlsx,.tsv,.txt,.json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFileUpload(f, "candidate");
          e.target.value = "";
        }}
      />
      <input
        ref={evaluatorFileInputRef}
        type="file"
        accept=".csv,.xlsx,.tsv,.txt,.json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFileUpload(f, "evaluator");
          e.target.value = "";
        }}
      />

      {statusMsg && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-medium text-emerald-500">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs font-medium text-red-400">
          {errorMsg}
        </div>
      )}

      {/* ===================================================================== */}
      {/* EVALUATORS SECTION (Single + Bulk CSV/XLSX Upload + Active Roster)    */}
      {/* ===================================================================== */}
      {showEvaluatorsSection && (
        <div className="space-y-6">
          {/* Active Evaluators Roster */}
          <div className="surface-card rounded-2xl p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
                  <UserCheck className="h-4 w-4 text-cyan-500" />
                  Registered Evaluators ({evaluators.length})
                </h2>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Bulk candidate invitations automatically shuffle and assign
                  across all active evaluators listed below.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      "evaluators_sample.csv",
                      "full_name,email\nPriya Sharma,priya.eval@company.com\nRahul Verma,rahul.eval@company.com\n"
                    )
                  }
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  Sample CSV
                </button>
                <button
                  type="button"
                  disabled={parsingFile}
                  onClick={() => evaluatorFileInputRef.current?.click()}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
                >
                  {parsingFile ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  Bulk Upload Evaluators (.csv / .xlsx / .json)
                </button>
              </div>
            </div>

            {evaluators.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-4 text-xs text-[var(--text-muted)]">
                No registered evaluators yet. Send single or bulk evaluator
                invitations below.
              </div>
            ) : (
              <div className="mt-4 flex flex-wrap gap-2">
                {evaluators.map((ev) => (
                  <div
                    key={ev.id}
                    className="inline-flex items-center gap-2 rounded-xl border border-cyan-500/25 bg-cyan-500/10 px-3 py-1.5 text-xs"
                  >
                    <span className="font-semibold text-[var(--text-primary)]">
                      {ev.full_name}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      {ev.email}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Single Invite-Only Evaluator Onboarding */}
          <form
            onSubmit={handleInviteEvaluator}
            className="surface-card rounded-2xl border-cyan-500/25 p-4 sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
                  <Send className="h-4 w-4 text-cyan-500" />
                  Quick Single Evaluator Invite
                </h2>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Evaluators cannot self-register. Send a personal registration
                  link locked to their email address.
                </p>
              </div>
              {evalInviteUrl && (
                <button
                  type="button"
                  onClick={() => copyLink("eval-new", evalInviteUrl)}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-500"
                >
                  {copiedId === "eval-new" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedId === "eval-new"
                    ? "Copied Evaluator Link"
                    : "Copy Evaluator Invite Link"}
                </button>
              )}
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <input
                type="text"
                required
                value={evalName}
                onChange={(e) => setEvalName(e.target.value)}
                placeholder="Evaluator Full Name"
                className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3.5 py-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <input
                type="email"
                required
                value={evalEmail}
                onChange={(e) => setEvalEmail(e.target.value)}
                placeholder="evaluator@company.com"
                className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3.5 py-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={invitingEval}
                className="btn-tactile inline-flex items-center justify-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
              >
                {invitingEval ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send Evaluator Invite Email
              </button>
            </div>
          </form>

          {/* Evaluator Invitation History */}
          {viewMode === "evaluators" && evaluatorApplications.length > 0 && (
            <div className="surface-card rounded-2xl p-4 sm:p-6">
              <h3 className="text-sm font-bold text-[var(--text-primary)]">
                Evaluator Invitations ({evaluatorApplications.length})
              </h3>
              <div className="mt-3 space-y-2.5">
                {evaluatorApplications.map((app) => {
                  const inviteUrl =
                    app.invite_token && typeof window !== "undefined"
                      ? `${window.location.origin}/register?invite=${app.invite_token}`
                      : app.invite_token
                        ? `/register?invite=${app.invite_token}`
                        : null;
                  return (
                    <div
                      key={app.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-3.5 text-xs"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-[var(--text-primary)]">
                            {app.full_name}
                          </span>
                          <span className="rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-cyan-500">
                            {app.status}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-[var(--text-muted)]">
                          {app.email}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {inviteUrl && (
                          <button
                            type="button"
                            onClick={() => copyLink(app.id, inviteUrl)}
                            className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)]"
                          >
                            {copiedId === app.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {copiedId === app.id ? "Copied" : "Copy Link"}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={actionId === app.id}
                          onClick={() => handleDeleteInvite(app.id)}
                          className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-xs font-semibold text-red-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* CANDIDATE APPLICATIONS & BULK CSV/XLSX INVITES                        */}
      {/* ===================================================================== */}
      {showCandidatesSection && (
        <div className="surface-card rounded-2xl p-4 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
                <UserPlus className="h-4 w-4 text-[var(--accent)]" />
                Candidate Invitations &amp; Bulk Upload (
                {viewMode === "candidates"
                  ? candidateApplications.length
                  : applications.length}
                )
              </h2>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Upload a CSV, Excel (.xlsx), TSV, or JSON list (e.g. Google Form
                export) to auto-assign random evaluators and configurable N
                random problems (min 2 recommended) in one click.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(
                    "candidates_sample.csv",
                    "full_name,email,track,preferred_language,github_url\nAarav Mehta,aarav.mehta@example.com,Backend Engineer,python,https://github.com/aarav\nDiya Nair,diya.nair@example.com,Full-Stack Engineer,javascript,https://github.com/diya\n"
                  )
                }
                className="btn-tactile inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <Download className="h-3.5 w-3.5" />
                Sample CSV
              </button>
              <button
                type="button"
                disabled={parsingFile || challenges.length === 0}
                onClick={() => candidateFileInputRef.current?.click()}
                className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-95 disabled:opacity-60"
              >
                {parsingFile ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                Upload CSV / Excel &amp; Bulk Invite
              </button>
              {pendingCandidates.length > 0 && challenges.length > 0 && (
                <button
                  type="button"
                  onClick={openPendingBulkModal}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-xl border border-cyan-500/35 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-500 hover:bg-cyan-500/20"
                >
                  <Shuffle className="h-3.5 w-3.5" />
                  Bulk Invite Pending ({pendingCandidates.length})
                </button>
              )}
              <a
                href="/apply"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--accent)] hover:border-[var(--accent)]"
              >
                Public /apply
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>

          {visibleCandidateApps.length === 0 &&
          (viewMode === "candidates"
            ? candidateApplications.length === 0
            : applications.length === 0) ? (
            <div className="mt-6 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-8 text-center text-xs text-[var(--text-muted)]">
              No candidate applications yet. Click{" "}
              <strong className="text-[var(--text-primary)]">
                Upload CSV / Excel &amp; Bulk Invite
              </strong>{" "}
              above or share <code className="font-mono text-[var(--accent)]">/apply</code>.
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="relative sm:col-span-2">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={appSearch}
                    onChange={(e) => setAppSearch(e.target.value)}
                    placeholder="Search applicant name, email, or track..."
                    className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] py-2 pl-9 pr-3 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <select
                  value={appStatusFilter}
                  onChange={(e) => setAppStatusFilter(e.target.value)}
                  className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="all">All Invitation Statuses</option>
                  <option value="pending">Pending</option>
                  <option value="invited">Invited</option>
                  <option value="registered">Registered</option>
                  <option value="rejected">Rejected</option>
                </select>
              </div>

              {visibleCandidateApps.map((app) => {
                const assigned = selectedChallenges[app.id] || [];
                const inviteUrl =
                  app.invite_token && typeof window !== "undefined"
                    ? `${window.location.origin}/register?invite=${app.invite_token}`
                    : app.invite_token
                      ? `/register?invite=${app.invite_token}`
                      : null;

                return (
                  <div
                    key={app.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-[var(--text-primary)]">
                            {app.full_name}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                              app.status === "registered"
                                ? "bg-emerald-500/15 text-emerald-500"
                                : app.status === "invited"
                                  ? "bg-cyan-500/15 text-cyan-500"
                                  : app.status === "rejected"
                                    ? "bg-red-500/15 text-red-500"
                                    : "bg-amber-500/15 text-amber-500"
                            }`}
                          >
                            {app.status}
                          </span>
                          {app.invite_role === "evaluator" && (
                            <span className="rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase text-cyan-500">
                              Evaluator Invite
                            </span>
                          )}
                          <span className="text-xs text-[var(--text-muted)]">
                            {app.track} · {app.preferred_language}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono text-xs text-[var(--text-muted)]">
                          {app.email}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {inviteUrl && (
                          <button
                            type="button"
                            onClick={() => copyLink(app.id, inviteUrl)}
                            className="btn-tactile inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                          >
                            {copiedId === app.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {copiedId === app.id
                              ? "Copied Link"
                              : "Copy Access Link"}
                          </button>
                        )}
                        {app.invite_role !== "evaluator" && (
                          <button
                            type="button"
                            disabled={sendingId === app.id || actionId === app.id}
                            onClick={() => handleSendInvite(app.id)}
                            className="btn-tactile inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-95 disabled:opacity-60"
                          >
                            {sendingId === app.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            {app.invite_token
                              ? "Update & Resend Link"
                              : "Approve & Send Access Link"}
                          </button>
                        )}
                        {app.status !== "rejected" &&
                          app.status !== "registered" && (
                            <button
                              type="button"
                              disabled={actionId === app.id || sendingId === app.id}
                              onClick={() => handleRejectInvite(app.id)}
                              className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-500 hover:bg-amber-500/20 disabled:opacity-60"
                              title="Reject invitation and revoke link"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Reject
                            </button>
                          )}
                        <button
                          type="button"
                          disabled={actionId === app.id || sendingId === app.id}
                          onClick={() => handleDeleteInvite(app.id)}
                          className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-xs font-semibold text-red-500 hover:bg-red-500/20 disabled:opacity-60"
                          title="Delete permanently"
                        >
                          {actionId === app.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                          Delete
                        </button>
                      </div>
                    </div>

                    {app.invite_role !== "evaluator" && (
                      <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Assign Sealed Challenges ({assigned.length} of{" "}
                            {challenges.length} selected)
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => assignRandomChallenges(app.id)}
                              className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-500 hover:bg-cyan-500/20"
                            >
                              <Shuffle className="h-3 w-3" />
                              Pick {Math.min(2, challenges.length)} Random + Evaluator
                            </button>
                            {evaluators.length > 0 && (
                              <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                                <UserCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                                Evaluator:
                                <select
                                  value={selectedEvaluators[app.id] || ""}
                                  onChange={(e) =>
                                    setSelectedEvaluators((prev) => ({
                                      ...prev,
                                      [app.id]: e.target.value,
                                    }))
                                  }
                                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-2 py-1 text-xs font-medium text-[var(--text-primary)]"
                                >
                                  <option value="">Unassigned</option>
                                  {evaluators.map((ev) => (
                                    <option key={ev.id} value={ev.id}>
                                      {ev.full_name}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {challenges.map((ch) => {
                            const checked = assigned.includes(ch.id);
                            return (
                              <label
                                key={ch.id}
                                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                                  checked
                                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--surface-1)] text-[var(--text-secondary)]"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleChallenge(app.id, ch.id)}
                                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                                />
                                <span>{ch.title}</span>
                                <span className="text-[10px] opacity-70">
                                  ({ch.difficulty})
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* BUILT-IN EMAIL OUTBOX VIEWER                                          */}
      {/* ===================================================================== */}
      {showOutboxSection && (
        <div className="surface-card rounded-2xl p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
                <Mail className="h-4 w-4 text-cyan-500" />
                Email Notifications Outbox ({emails.length})
              </h2>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Every invite link, bulk campaign, submission confirmation, and
                score-release email is archived here.
              </p>
            </div>
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={outboxSearch}
                onChange={(e) => setOutboxSearch(e.target.value)}
                placeholder="Filter outbox by recipient or subject..."
                className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] py-1.5 pl-9 pr-3 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          {visibleEmails.length === 0 ? (
            <p className="mt-4 text-xs text-[var(--text-muted)]">
              No emails dispatched yet.
            </p>
          ) : (
            <div className="mt-4 space-y-2.5">
              {visibleEmails.map((em) => (
                <div
                  key={em.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-3.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          em.email_type === "score_released"
                            ? "bg-emerald-500/15 text-emerald-500"
                            : em.email_type === "invite"
                              ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                              : "bg-amber-500/15 text-amber-500"
                        }`}
                      >
                        {em.email_type.replace("_", " ")}
                      </span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        {em.subject}
                      </span>
                    </div>
                    <span className="font-mono text-[10px] text-[var(--text-muted)]">
                      To: {em.recipient_email} · {em.delivery_status}
                    </span>
                  </div>
                  <p className="mt-2 whitespace-pre-line text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {em.body}
                  </p>
                  {em.action_url && (
                    <div className="mt-2">
                      <button
                        type="button"
                        onClick={() => copyLink(em.id, em.action_url!)}
                        className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--accent)] hover:underline"
                      >
                        {copiedId === em.id ? (
                          <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedId === em.id ? "Copied URL" : em.action_url}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 1: BULK CANDIDATE INVITATION CONFIGURATION                      */}
      {/* ===================================================================== */}
      {showBulkCandModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="surface-card flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--accent-border)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
              <div>
                <h3 className="flex items-center gap-2 text-base font-extrabold text-[var(--text-primary)]">
                  <FileSpreadsheet className="h-4 w-4 text-[var(--accent)]" />
                  Configure Bulk Candidate Invitations
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Source: {bulkCandSourceLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBulkCandModal(false)}
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-6">
              {bulkCandResults ? (
                <div className="space-y-4">
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-400">
                    <strong className="text-sm">
                      Successfully dispatched {bulkCandResults.length} bulk
                      candidate invitation(s)!
                    </strong>
                    <p className="mt-1 text-[var(--text-secondary)]">
                      Each candidate received {problemsPerCandidate} randomly
                      selected coding challenge(s)
                      {evaluatorMode === "random" && evaluators.length > 0
                        ? ` and was randomly auto-assigned to an evaluator.`
                        : "."}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadInviteResultsCsv(
                          bulkCandResults,
                          "candidate_invite_links.csv"
                        )
                      }
                      className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download Personal Invite Links (.csv)
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Step A: Problems per Candidate & Evaluator Mode */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-4">
                      <label className="block text-xs font-bold text-[var(--text-primary)]">
                        Problems Assigned per Candidate
                      </label>
                      <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        Randomly selected per candidate from the pool below (min
                        2 recommended).
                      </p>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {Array.from(
                          { length: Math.max(1, bulkChallengePool.length) },
                          (_, i) => i + 1
                        ).map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setProblemsPerCandidate(n)}
                            className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors ${
                              problemsPerCandidate === n
                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "border-[var(--border-strong)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {n} {n === 1 ? "Problem" : "Problems"}
                            {n === 2 && bulkChallengePool.length >= 2
                              ? " (Min 2)"
                              : ""}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-4">
                      <label className="block text-xs font-bold text-[var(--text-primary)]">
                        Evaluator Assignment
                      </label>
                      <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        Auto-assigns evaluators randomly &amp; evenly across
                        candidates.
                      </p>
                      <select
                        value={evaluatorMode}
                        onChange={(e) =>
                          setEvaluatorMode(
                            e.target.value as "random" | "fixed" | "none"
                          )
                        }
                        className="mt-3 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-3 py-2 text-xs text-[var(--text-primary)]"
                      >
                        <option value="random" disabled={evaluators.length === 0}>
                          Randomly Auto-Assign ({evaluators.length} active
                          evaluator{evaluators.length === 1 ? "" : "s"})
                        </option>
                        {evaluators.length > 0 && (
                          <option value="fixed">
                            Assign One Specific Evaluator
                          </option>
                        )}
                        <option value="none">Leave Unassigned</option>
                      </select>
                      {evaluatorMode === "fixed" && evaluators.length > 0 && (
                        <select
                          value={fixedEvaluatorId}
                          onChange={(e) => setFixedEvaluatorId(e.target.value)}
                          className="mt-2 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                        >
                          {evaluators.map((ev) => (
                            <option key={ev.id} value={ev.id}>
                              {ev.full_name} ({ev.email})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>

                  {/* Step B: Eligible Challenge Pool */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-4">
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      Eligible Challenge Pool ({bulkChallengePool.length} of{" "}
                      {challenges.length} selected)
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {challenges.map((ch) => {
                        const active = bulkChallengePool.includes(ch.id);
                        return (
                          <label
                            key={ch.id}
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                              active
                                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--surface-1)] text-[var(--text-secondary)]"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={active}
                              onChange={() => togglePoolChallenge(ch.id)}
                              className="h-3.5 w-3.5 accent-[var(--accent)]"
                            />
                            <span>{ch.title}</span>
                            <span className="text-[10px] opacity-70">
                              ({ch.difficulty})
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* Step C: Parsed Candidates Preview */}
                  <div>
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <span className="font-bold text-[var(--text-primary)]">
                        Candidates to Invite (
                        {bulkCandRows.filter((r) => r.selected).length} of{" "}
                        {bulkCandRows.length} selected)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const allChecked = bulkCandRows.every((r) => r.selected);
                          setBulkCandRows((prev) =>
                            prev.map((r) => ({ ...r, selected: !allChecked }))
                          );
                        }}
                        className="font-semibold text-[var(--accent)] hover:underline"
                      >
                        Toggle All
                      </button>
                    </div>
                    <div className="max-h-56 overflow-y-auto rounded-xl border border-[var(--border-subtle)]">
                      <table className="w-full text-left text-xs">
                        <thead className="sticky top-0 bg-[var(--surface-2)] text-[10px] uppercase text-[var(--text-muted)]">
                          <tr>
                            <th className="w-8 px-3 py-2"></th>
                            <th className="px-3 py-2">Name</th>
                            <th className="px-3 py-2">Email</th>
                            <th className="px-3 py-2">Track</th>
                            <th className="px-3 py-2">Lang</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {bulkCandRows.map((row, idx) => (
                            <tr key={row.email}>
                              <td className="px-3 py-2">
                                <input
                                  type="checkbox"
                                  checked={row.selected}
                                  onChange={(e) =>
                                    setBulkCandRows((prev) =>
                                      prev.map((r, i) =>
                                        i === idx
                                          ? { ...r, selected: e.target.checked }
                                          : r
                                      )
                                    )
                                  }
                                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                                />
                              </td>
                              <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                                {row.full_name}
                              </td>
                              <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-muted)]">
                                {row.email}
                              </td>
                              <td className="px-3 py-2 text-[var(--text-secondary)]">
                                {row.track}
                              </td>
                              <td className="px-3 py-2 font-mono text-[11px]">
                                {row.preferred_language}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border-subtle)] px-6 py-4">
              <button
                type="button"
                disabled={sendingBulkCand}
                onClick={() => setShowBulkCandModal(false)}
                className="btn-tactile rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)]"
              >
                {bulkCandResults ? "Done" : "Cancel"}
              </button>
              {!bulkCandResults && (
                <button
                  type="button"
                  disabled={
                    sendingBulkCand ||
                    bulkCandRows.filter((r) => r.selected).length === 0
                  }
                  onClick={handleDispatchBulkCandidates}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-bold text-[var(--accent-fg)] hover:opacity-95 disabled:opacity-60"
                >
                  {sendingBulkCand ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  {sendingBulkCand
                    ? "Sending Invitations..."
                    : `Send ${
                        bulkCandRows.filter((r) => r.selected).length
                      } Bulk Invite(s) (${problemsPerCandidate} Random Problems)`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL 2: BULK EVALUATOR INVITATION PREVIEW                            */}
      {/* ===================================================================== */}
      {showBulkEvalModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="surface-card flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-cyan-500/40 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
              <div>
                <h3 className="flex items-center gap-2 text-base font-extrabold text-[var(--text-primary)]">
                  <UserCheck className="h-4 w-4 text-cyan-500" />
                  Bulk Upload &amp; Invite Evaluators
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Source: {bulkEvalSourceLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBulkEvalModal(false)}
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--surface-2)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-6">
              {bulkEvalResults ? (
                <div className="space-y-4">
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-400">
                    <strong>
                      Dispatched {bulkEvalResults.length} Evaluator invitation
                      email(s)!
                    </strong>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      downloadInviteResultsCsv(
                        bulkEvalResults,
                        "evaluator_invite_links.csv"
                      )
                    }
                    className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download Evaluator Links (.csv)
                  </button>
                </div>
              ) : (
                <div className="max-h-72 overflow-y-auto rounded-xl border border-[var(--border-subtle)]">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-[var(--surface-2)] text-[10px] uppercase text-[var(--text-muted)]">
                      <tr>
                        <th className="w-8 px-3 py-2"></th>
                        <th className="px-3 py-2">Evaluator Name</th>
                        <th className="px-3 py-2">Email</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {bulkEvalRows.map((row, idx) => (
                        <tr key={row.email}>
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={row.selected}
                              onChange={(e) =>
                                setBulkEvalRows((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? { ...r, selected: e.target.checked }
                                      : r
                                  )
                                )
                              }
                              className="h-3.5 w-3.5 accent-cyan-500"
                            />
                          </td>
                          <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                            {row.full_name}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-muted)]">
                            {row.email}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border-subtle)] px-6 py-4">
              <button
                type="button"
                disabled={sendingBulkEval}
                onClick={() => setShowBulkEvalModal(false)}
                className="btn-tactile rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)]"
              >
                {bulkEvalResults ? "Done" : "Cancel"}
              </button>
              {!bulkEvalResults && (
                <button
                  type="button"
                  disabled={
                    sendingBulkEval ||
                    bulkEvalRows.filter((r) => r.selected).length === 0
                  }
                  onClick={handleDispatchBulkEvaluators}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-60"
                >
                  {sendingBulkEval ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  {sendingBulkEval
                    ? "Sending..."
                    : `Send ${
                        bulkEvalRows.filter((r) => r.selected).length
                      } Evaluator Invite(s)`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
