"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  ScatterChart,
  Scatter,
  ZAxis,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import {
  FileSpreadsheet,
  Users,
  Award,
  Sparkles,
  Plus,
  Eye,
  CheckCircle2,
  Loader2,
  DollarSign,
  SlidersHorizontal,
  ShieldCheck,
  Activity,
  Save,
  ArrowLeft,
  UserCheck,
  ShieldAlert,
  Search,
  Trash2,
  Wand2,
  Trophy,
  Mail,
  Send,
  X,
  UserPlus,
} from "lucide-react";
import { estimateSessionCostUsd } from "@/lib/engines/ai-provider";
import { formatNumber } from "@/lib/utils";
import {
  ApplicantsInvitesPanel,
  type ApplicantRow,
  type EmailNotificationRow,
} from "./ApplicantsInvitesPanel";
import { ReleaseScoreButton } from "./ReleaseScoreButton";
import { ProctoringWarRoom } from "./ProctoringWarRoom";

interface AdminSessionRow {
  id: string;
  assigned_evaluator_id?: string | null;
  candidate_name: string;
  candidate_email: string;
  is_synthetic: boolean;
  language: string;
  phase: string;
  tokens_used: number;
  tokens_saved: number;
  token_budget: number;
  started_at: string;
  challenge: { title: string; difficulty: string } | null;
  scorecard:
    | Array<{
        prompt_quality_score: number;
        prompt_improvement_score: number;
        test_cases_score: number;
        debug_test_cases_score: number;
        total_score: number;
        score_released?: boolean;
        evaluator_decision?: "passed" | "rejected" | null;
        evaluator_notes?: string | null;
      }>
    | {
        prompt_quality_score: number;
        prompt_improvement_score: number;
        test_cases_score: number;
        debug_test_cases_score: number;
        total_score: number;
        score_released?: boolean;
        evaluator_decision?: "passed" | "rejected" | null;
        evaluator_notes?: string | null;
      }
    | null;
}

interface AdminChallengeRow {
  id: string;
  title: string;
  slug: string;
  difficulty: string;
  time_limit_minutes: number;
  token_budget: number;
  supported_languages: string[];
  is_active: boolean;
  test_cases?: Array<{ id: string; visibility: string }>;
}

interface CalibrationReport {
  status: "CALIBRATED" | "DRIFT_WARNING";
  monotonic_order_valid: boolean;
  all_anchors_in_range: boolean;
  checked_at: string;
  anchors: Array<{
    label: string;
    expected_range: [number, number];
    total_score: number;
    prompt_quality: number;
    prompt_improvement: number;
    test_cases: number;
    debug_tests: number;
    in_range: boolean;
  }>;
}

interface ConcurrencyReport {
  dispatched: number;
  completed: number;
  passed: number;
  total_wall_ms: number;
  max_queue_wait_ms: number;
  p95_latency_ms: number;
  queue_stats: {
    maxConcurrency: number;
    activeWorkers: number;
    pendingJobs: number;
    totalProcessed: number;
  };
  jobs: Array<{
    worker_index: number;
    job_id: string;
    engine: string;
    passed: boolean;
    queue_wait_ms: number;
    runtime_ms: number;
    attempts: number;
  }>;
}

export function AdminConsoleClient({
  viewerRole = "admin",
  sessions,
  challenges,
  evaluators = [],
  applications = [],
  emails = [],
}: {
  viewerRole?: "admin" | "evaluator";
  sessions: AdminSessionRow[];
  challenges: AdminChallengeRow[];
  evaluators?: Array<{ id: string; full_name: string; email: string }>;
  applications?: ApplicantRow[];
  emails?: EmailNotificationRow[];
}) {
  const isAdmin = viewerRole === "admin";
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<
    "scorecards" | "applicants" | "evaluators" | "challenges" | "ops" | "outbox"
  >("scorecards");
  const [searchQuery, setSearchQuery] = useState("");
  const [evaluatorFilter, setEvaluatorFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [topScorersLimit, setTopScorersLimit] = useState<5 | 10 | 20 | 50>(10);
  const [sourceFilter, setSourceFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState("all");
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const [showBulkEmailModal, setShowBulkEmailModal] = useState(false);
  const [bulkEmailTemplate, setBulkEmailTemplate] = useState<
    "top_scorers" | "passed" | "rejected" | "custom"
  >("top_scorers");
  const [bulkEmailSubject, setBulkEmailSubject] = useState("");
  const [bulkEmailBody, setBulkEmailBody] = useState("");
  const [sendingBulkEmail, setSendingBulkEmail] = useState(false);
  const [bulkEmailStatus, setBulkEmailStatus] = useState<string | null>(null);
  const [bulkEmailError, setBulkEmailError] = useState<string | null>(null);
  const [targetEvaluatorId, setTargetEvaluatorId] = useState<string>(
    evaluators[0]?.id || ""
  );
  const [assigning, setAssigning] = useState(false);
  const [assignMsg, setAssignMsg] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [budgetEdits, setBudgetEdits] = useState<
    Record<string, { budget: number; time: number }>
  >(() =>
    Object.fromEntries(
      challenges.map((c) => [
        c.id,
        { budget: c.token_budget, time: c.time_limit_minutes },
      ])
    )
  );
  const [savingBudgetId, setSavingBudgetId] = useState<string | null>(null);

  const [calibrating, setCalibrating] = useState(false);
  const [calibrationReport, setCalibrationReport] =
    useState<CalibrationReport | null>(null);
  const [testingConcurrency, setTestingConcurrency] = useState(false);
  const [concurrencyCount, setConcurrencyCount] = useState(6);
  const [concurrencyReport, setConcurrencyReport] =
    useState<ConcurrencyReport | null>(null);

  const [title, setTitle] = useState("");
  const [difficulty, setDifficulty] = useState<"Easy" | "Medium" | "Hard">(
    "Medium"
  );
  const [description, setDescription] = useState("");
  const [timeLimit, setTimeLimit] = useState(45);
  const [tokenBudget, setTokenBudget] = useState(6000);
  const [starterCode, setStarterCode] = useState<{
    python: string;
    javascript: string;
  }>({
    python:
      'import sys, json\n\ndef solve(data):\n    # TODO\n    return data\n\nif __name__ == "__main__":\n    print(json.dumps(solve(json.loads(sys.stdin.read()))))\n',
    javascript:
      'const fs = require("fs");\nfunction solve(data) {\n  // TODO\n  return data;\n}\nconsole.log(JSON.stringify(solve(JSON.parse(fs.readFileSync(0, "utf8")))));\n',
  });
  const [referenceSolution, setReferenceSolution] = useState<
    Record<string, string>
  >({});
  const [bugInjectionSpec, setBugInjectionSpec] = useState<
    Record<string, unknown>
  >({
    python: {
      language: "python",
      title: "Boundary Comparison Bug",
      description: "Mutated boundary operator in candidate solution.",
      hint: "Check boundary comparison operators.",
      mutations: [{ pattern: ">=", replacement: ">" }],
      fallback_bug_instruction: "Introduce a subtle off-by-one bug.",
    },
    javascript: {
      language: "javascript",
      title: "Boundary Comparison Bug",
      description: "Mutated boundary operator in candidate solution.",
      hint: "Check boundary comparison operators.",
      mutations: [{ pattern: ">=", replacement: ">" }],
      fallback_bug_instruction: "Introduce a subtle off-by-one bug.",
    },
  });
  const [testCases, setTestCases] = useState<
    Array<{
      id: string;
      name: string;
      input: string;
      expected_output: string;
      visibility: "public" | "hidden" | "debug";
      aiGenerated?: boolean;
    }>
  >([
    {
      id: "tc-pub-1",
      name: "Public Case 1",
      input: '{"input": [1, 2, 3]}',
      expected_output: "[1, 2, 3]",
      visibility: "public",
    },
    {
      id: "tc-hid-1",
      name: "Hidden Edge Case 1",
      input: '{"input": []}',
      expected_output: "[]",
      visibility: "hidden",
    },
    {
      id: "tc-dbg-1",
      name: "Debug Regression Case",
      input: '{"input": [0]}',
      expected_output: "[0]",
      visibility: "debug",
    },
  ]);

  const [aiChallengePrompt, setAiChallengePrompt] = useState("");
  const [generatingChallenge, setGeneratingChallenge] = useState(false);
  const [generatingHiddenTests, setGeneratingHiddenTests] = useState(false);
  const [aiStatusMsg, setAiStatusMsg] = useState<string | null>(null);

  const normalizedSessions = sessions.map((s) => {
    const sc = Array.isArray(s.scorecard) ? s.scorecard[0] : s.scorecard;
    const cost = estimateSessionCostUsd(s.tokens_used, s.tokens_saved);
    const totalScore = sc ? Number(sc.total_score) : 0;
    const efficiencyIndex =
      s.tokens_used > 0
        ? Number((totalScore / (s.tokens_used / 1000)).toFixed(1))
        : 0;
    return { ...s, sc, cost, efficiencyIndex };
  });

  const baseFilteredSessions = normalizedSessions.filter((s) => {
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = `${s.candidate_name} ${s.candidate_email} ${
        s.challenge?.title || ""
      }`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (evaluatorFilter === "unassigned" && s.assigned_evaluator_id) {
      return false;
    }
    if (
      evaluatorFilter !== "all" &&
      evaluatorFilter !== "unassigned" &&
      s.assigned_evaluator_id !== evaluatorFilter
    ) {
      return false;
    }
    if (statusFilter === "top_scorers" && !s.sc) {
      return false;
    }
    if (statusFilter === "passed" && s.sc?.evaluator_decision !== "passed") {
      return false;
    }
    if (statusFilter === "rejected" && s.sc?.evaluator_decision !== "rejected") {
      return false;
    }
    if (
      statusFilter === "awaiting_evaluator" &&
      (!s.sc || Boolean(s.sc.evaluator_decision))
    ) {
      return false;
    }
    if (statusFilter === "released" && !s.sc?.score_released) {
      return false;
    }
    if (statusFilter === "in_progress" && s.sc) {
      return false;
    }
    if (sourceFilter === "live" && s.is_synthetic) return false;
    if (sourceFilter === "benchmark" && !s.is_synthetic) return false;

    if (dateFilter !== "all") {
      const startedMs = new Date(s.started_at).getTime();
      const ageMs = Date.now() - startedMs;
      if (dateFilter === "today" && ageMs > 24 * 60 * 60 * 1000) return false;
      if (dateFilter === "7d" && ageMs > 7 * 24 * 60 * 60 * 1000) return false;
      if (dateFilter === "30d" && ageMs > 30 * 24 * 60 * 60 * 1000) return false;
    }

    return true;
  });

  const filteredSessions =
    statusFilter === "top_scorers"
      ? [...baseFilteredSessions]
          .sort((a, b) => {
            const scoreDiff =
              Number(b.sc?.total_score || 0) - Number(a.sc?.total_score || 0);
            if (scoreDiff !== 0) return scoreDiff;
            const debugDiff =
              Number(b.sc?.debug_test_cases_score || 0) -
              Number(a.sc?.debug_test_cases_score || 0);
            if (debugDiff !== 0) return debugDiff;
            return b.efficiencyIndex - a.efficiencyIndex;
          })
          .slice(0, topScorersLimit)
      : baseFilteredSessions;

  const mailTargetSessions =
    selectedSessionIds.length > 0
      ? normalizedSessions.filter((s) => selectedSessionIds.includes(s.id))
      : filteredSessions;

  const passedCount = normalizedSessions.filter(
    (s) => s.sc?.evaluator_decision === "passed"
  ).length;
  const rejectedCount = normalizedSessions.filter(
    (s) => s.sc?.evaluator_decision === "rejected"
  ).length;
  const awaitingCount = normalizedSessions.filter(
    (s) => Boolean(s.sc) && !s.sc?.evaluator_decision
  ).length;
  const releasedCount = normalizedSessions.filter(
    (s) => Boolean(s.sc?.score_released)
  ).length;
  const candidateAppsCount = applications.filter(
    (a) => (a.invite_role || "candidate") === "candidate"
  ).length;

  function getBulkEmailPreset(
    template: "top_scorers" | "passed" | "rejected" | "custom"
  ): { subject: string; body: string } {
    if (template === "top_scorers") {
      return {
        subject: "Congratulations! You are shortlisted as a Top Scorer on PromptBench",
        body:
          "Hi {{name}},\n\n" +
          "Congratulations! Based on your outstanding performance on {{challenge}} (Score: {{score}}), you have been shortlisted among our Top Scorers for the next interview round.\n\n" +
          "Our recruiting team will share your interview schedule shortly.\n\n" +
          "Best regards,\nRecruitment Team",
      };
    }
    if (template === "passed") {
      return {
        subject: "You passed the PromptBench technical assessment!",
        body:
          "Hi {{name}},\n\n" +
          "Great news — you have passed the {{challenge}} technical assessment (Score: {{score}}).\n\n" +
          "We are excited to move your application forward and will reach out soon with next steps.\n\n" +
          "Best regards,\nRecruitment Team",
      };
    }
    if (template === "rejected") {
      return {
        subject: "Update on your PromptBench technical assessment",
        body:
          "Hi {{name}},\n\n" +
          "Thank you for taking the time to complete the {{challenge}} technical assessment.\n\n" +
          "After careful review, we will not be moving forward with your application at this time. We appreciate your effort and encourage you to apply again in the future.\n\n" +
          "Best regards,\nRecruitment Team",
      };
    }
    return {
      subject: "Update regarding your PromptBench assessment",
      body:
        "Hi {{name}},\n\n" +
        "We are reaching out regarding your {{challenge}} assessment (Score: {{score}}).\n\n" +
        "Best regards,\nRecruitment Team",
    };
  }

  function applyBulkEmailTemplate(
    template: "top_scorers" | "passed" | "rejected" | "custom"
  ) {
    setBulkEmailTemplate(template);
    const preset = getBulkEmailPreset(template);
    setBulkEmailSubject(preset.subject);
    setBulkEmailBody(preset.body);
  }

  function openBulkEmailModal() {
    const initialTemplate: "top_scorers" | "passed" | "rejected" | "custom" =
      statusFilter === "top_scorers"
        ? "top_scorers"
        : statusFilter === "passed"
          ? "passed"
          : statusFilter === "rejected"
            ? "rejected"
            : "custom";
    applyBulkEmailTemplate(initialTemplate);
    setBulkEmailStatus(null);
    setBulkEmailError(null);
    setShowBulkEmailModal(true);
  }

  async function handleSendBulkEmail() {
    if (!bulkEmailSubject.trim() || !bulkEmailBody.trim()) {
      setBulkEmailError("Subject and message body are required.");
      return;
    }
    if (mailTargetSessions.length === 0) {
      setBulkEmailError("No recipients available for bulk email.");
      return;
    }
    setSendingBulkEmail(true);
    setBulkEmailError(null);
    setBulkEmailStatus(null);
    try {
      const res = await fetch("/api/admin/bulk-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: bulkEmailSubject.trim(),
          body: bulkEmailBody.trim(),
          recipients: mailTargetSessions.map((s) => ({
            email: s.candidate_email,
            name: s.candidate_name,
            score: s.sc ? Number(s.sc.total_score) : null,
            challenge: s.challenge?.title || "PromptBench Assessment",
            session_id: s.id,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBulkEmailError(data.error || "Failed to send bulk email.");
      } else {
        setBulkEmailStatus(
          `Bulk email processed for ${data.total} candidate${data.total === 1 ? "" : "s"} (${data.sent} delivered via SMTP, ${data.queued} queued in Outbox).`
        );
        router.refresh();
      }
    } catch {
      setBulkEmailError("Network error while sending bulk email.");
    } finally {
      setSendingBulkEmail(false);
    }
  }

  const scoredSessions = normalizedSessions.filter((s) => s.sc);
  const avgScore =
    scoredSessions.length > 0
      ? scoredSessions.reduce(
          (sum, s) => sum + Number(s.sc?.total_score || 0),
          0
        ) / scoredSessions.length
      : 0;
  const totalCostUsd = normalizedSessions.reduce(
    (sum, s) => sum + s.cost.costUsd,
    0
  );
  const totalSavedUsd = normalizedSessions.reduce(
    (sum, s) => sum + s.cost.savedUsd,
    0
  );
  const totalSavedTokens = normalizedSessions.reduce(
    (sum, s) => sum + s.tokens_saved,
    0
  );

  const barChartData = scoredSessions.slice(0, 8).map((s) => ({
    name: s.candidate_name.split(" ")[0],
    score: Number(s.sc?.total_score || 0),
    budgetPct:
      s.token_budget > 0
        ? Math.round((s.tokens_used / s.token_budget) * 100)
        : 0,
  }));

  const scatterData = scoredSessions.map((s) => ({
    name: s.candidate_name,
    tokens: s.tokens_used,
    score: Number(s.sc?.total_score || 0),
    efficiency: s.efficiencyIndex,
  }));

  async function handleSaveChallengeBudget(challengeId: string) {
    const edit = budgetEdits[challengeId];
    if (!edit) return;
    setSavingBudgetId(challengeId);
    try {
      await fetch(`/api/challenges/${challengeId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token_budget: edit.budget,
          time_limit_minutes: edit.time,
        }),
      });
      router.refresh();
    } finally {
      setSavingBudgetId(null);
    }
  }

  async function handleRunCalibration() {
    setCalibrating(true);
    try {
      const res = await fetch("/api/admin/calibrate", { method: "POST" });
      if (res.ok) {
        setCalibrationReport((await res.json()) as CalibrationReport);
      }
    } finally {
      setCalibrating(false);
    }
  }

  async function handleRunConcurrencyTest() {
    setTestingConcurrency(true);
    try {
      const res = await fetch("/api/admin/concurrency-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ concurrency: concurrencyCount }),
      });
      if (res.ok) {
        setConcurrencyReport((await res.json()) as ConcurrencyReport);
      }
    } finally {
      setTestingConcurrency(false);
    }
  }

  async function handleBatchAssign(unassign = false) {
    if (selectedSessionIds.length === 0) return;
    setAssigning(true);
    setAssignMsg(null);
    try {
      const res = await fetch("/api/admin/assign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_ids: selectedSessionIds,
          evaluator_id: unassign ? null : targetEvaluatorId || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAssignMsg(data.error || "Batch assignment failed");
      } else {
        setSelectedSessionIds([]);
        setAssignMsg(
          unassign
            ? `Unassigned ${data.updated_count} candidate(s).`
            : `Assigned ${data.updated_count} candidate(s) to evaluator.`
        );
        router.refresh();
      }
    } finally {
      setAssigning(false);
    }
  }

  const evaluatorMap = Object.fromEntries(
    evaluators.map((e) => [e.id, e.full_name || e.email])
  );

  async function handleGenerateChallengeWithAI() {
    if (!aiChallengePrompt.trim() || generatingChallenge) return;
    setCreateError(null);
    setAiStatusMsg(null);
    setGeneratingChallenge(true);
    try {
      const res = await fetch("/api/admin/challenges/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "full_challenge",
          prompt: aiChallengePrompt.trim(),
          difficulty,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.challenge) {
        setCreateError(data.error || "Failed to generate challenge with AI");
        return;
      }
      const ch = data.challenge;
      setTitle(ch.title || "");
      setDifficulty(ch.difficulty || "Medium");
      setDescription(ch.description || "");
      setTimeLimit(Number(ch.time_limit_minutes) || 45);
      setTokenBudget(Number(ch.token_budget) || 6000);
      if (ch.starter_code?.python || ch.starter_code?.javascript) {
        setStarterCode({
          python: ch.starter_code.python || starterCode.python,
          javascript: ch.starter_code.javascript || starterCode.javascript,
        });
      }
      if (ch.reference_solution) {
        setReferenceSolution(ch.reference_solution);
      }
      if (ch.bug_injection_spec && Object.keys(ch.bug_injection_spec).length > 0) {
        setBugInjectionSpec(ch.bug_injection_spec);
      }
      if (Array.isArray(ch.test_cases) && ch.test_cases.length > 0) {
        setTestCases(
          ch.test_cases.map(
            (
              tc: {
                name: string;
                input: string;
                expected_output: string;
                visibility: "public" | "hidden" | "debug";
              },
              idx: number
            ) => ({
              id: `ai-tc-${Date.now()}-${idx}`,
              name: tc.name,
              input: tc.input,
              expected_output: tc.expected_output,
              visibility: tc.visibility,
              aiGenerated: true,
            })
          )
        );
      }
      setAiStatusMsg(
        `AI generated challenge & ${
          ch.test_cases?.length ?? 0
        } test cases (${data.model || "Gemini"}). Please review and verify before saving.`
      );
    } catch {
      setCreateError("Network error while generating challenge with AI.");
    } finally {
      setGeneratingChallenge(false);
    }
  }

  async function handleGenerateHiddenTestsWithAI() {
    if (generatingHiddenTests) return;
    setCreateError(null);
    setAiStatusMsg(null);
    setGeneratingHiddenTests(true);
    try {
      const res = await fetch("/api/admin/challenges/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "hidden_tests",
          title,
          description,
          existing_tests: testCases.map((tc) => ({
            name: tc.name,
            input: tc.input,
            expected_output: tc.expected_output,
            visibility: tc.visibility,
          })),
          count: 4,
        }),
      });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.test_cases)) {
        setCreateError(
          data.error || "Failed to generate hidden test cases with AI"
        );
        return;
      }
      const generated = data.test_cases.map(
        (
          tc: { name: string; input: string; expected_output: string },
          idx: number
        ) => ({
          id: `ai-hid-${Date.now()}-${idx}`,
          name: tc.name,
          input: tc.input,
          expected_output: tc.expected_output,
          visibility: "hidden" as const,
          aiGenerated: true,
        })
      );
      setTestCases((prev) => [...prev, ...generated]);
      setAiStatusMsg(
        `Generated ${generated.length} hidden test cases (${
          data.model || "Gemini"
        }). Review & verify each input/expected output below.`
      );
    } catch {
      setCreateError("Network error while generating hidden test cases.");
    } finally {
      setGeneratingHiddenTests(false);
    }
  }

  function handleAddManualTestCase(
    visibility: "public" | "hidden" | "debug" = "hidden"
  ) {
    setTestCases((prev) => [
      ...prev,
      {
        id: `manual-tc-${Date.now()}`,
        name: `${
          visibility === "hidden"
            ? "Hidden Case"
            : visibility === "debug"
            ? "Debug Case"
            : "Public Case"
        } ${prev.filter((t) => t.visibility === visibility).length + 1}`,
        input: "{}",
        expected_output: "[]",
        visibility,
      },
    ]);
  }

  async function handleCreateChallenge(e: React.FormEvent) {
    e.preventDefault();
    setCreateError(null);
    const validTests = testCases
      .map((tc) => ({
        name: tc.name.trim() || "Test Case",
        input: tc.input.trim(),
        expected_output: tc.expected_output.trim(),
        visibility: tc.visibility,
      }))
      .filter((tc) => tc.input.length > 0 && tc.expected_output.length > 0);

    if (validTests.length === 0) {
      setCreateError("Add at least one valid test case before saving.");
      return;
    }

    setCreating(true);
    try {
      const res = await fetch("/api/challenges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          difficulty,
          description,
          supported_languages: ["python", "javascript"],
          time_limit_minutes: timeLimit,
          token_budget: tokenBudget,
          starter_code: starterCode,
          reference_solution: referenceSolution,
          bug_injection_spec: bugInjectionSpec,
          test_cases: validTests,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCreateError(data.error || "Failed to create challenge");
        setCreating(false);
        return;
      }
      setShowCreateForm(false);
      setTitle("");
      setDescription("");
      setAiChallengePrompt("");
      setAiStatusMsg(null);
      router.refresh();
    } catch {
      setCreateError("Network error creating challenge");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-7">
      <div className="mb-4">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Home
        </Link>
      </div>

      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text-primary)] sm:text-3xl">
              {isAdmin ? "Admin Console" : "Evaluator Review Queue"}
            </h1>
            {!isAdmin && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-[11px] font-semibold text-cyan-500">
                <ShieldAlert className="h-3.5 w-3.5" />
                Assigned Batch Only · Anti-Bias Scoped
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            {isAdmin
              ? "Assign candidate batches to evaluators, configure token budgets, analyze cost efficiency, and calibrate rubrics."
              : "Review your Admin-assigned candidate batch, inspect prompt/code timelines, add review notes, and export scorecards."}
          </p>
        </div>

        <a
          href={`/api/export/xlsx?filter=${encodeURIComponent(statusFilter)}&topN=${topScorersLimit}`}
          className="btn-tactile inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-500"
        >
          <FileSpreadsheet className="h-4 w-4" />
          {statusFilter === "top_scorers"
            ? `Export Top ${topScorersLimit} (.xlsx)`
            : statusFilter === "passed"
              ? "Export Passed (.xlsx)"
              : statusFilter === "rejected"
                ? "Export Failed (.xlsx)"
                : statusFilter === "awaiting_evaluator"
                  ? "Export Pending Review (.xlsx)"
                  : statusFilter === "released"
                    ? "Export Released (.xlsx)"
                    : "Export Scorecards (.xlsx)"}
        </a>
      </div>

      {/* Expanded KPI Cards */}
      <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            label: "Evaluated Candidates",
            value: String(normalizedSessions.length),
            sub: `${normalizedSessions.filter((s) => s.is_synthetic).length} benchmark · ${normalizedSessions.filter((s) => !s.is_synthetic).length} live`,
            icon: Users,
            iconBg: "bg-[var(--accent-soft)] border-[var(--accent-border)]",
            color: "text-[var(--accent)]",
          },
          {
            label: "Average Score",
            value: `${avgScore.toFixed(1)} / 100`,
            sub: "Prompt + Tests + Debug",
            icon: Award,
            iconBg: "bg-emerald-500/15 border-emerald-500/30",
            color: "text-emerald-500",
          },
          {
            label: "Total AI Cost (Est.)",
            value: `$${totalCostUsd.toFixed(4)}`,
            sub: `Saved $${totalSavedUsd.toFixed(4)} via optimizer`,
            icon: DollarSign,
            iconBg: "bg-amber-500/15 border-amber-500/30",
            color: "text-amber-500",
          },
          {
            label: "Total Tokens Saved",
            value: formatNumber(totalSavedTokens),
            sub: "Adaptive context reduction",
            icon: Sparkles,
            iconBg: "bg-cyan-500/15 border-cyan-500/30",
            color: "text-cyan-500",
          },
        ].map((kpi) => (
          <div key={kpi.label} className="surface-card rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {kpi.label}
              </span>
              <div
                className={`flex h-9 w-9 items-center justify-center rounded-xl border ${kpi.iconBg}`}
              >
                <kpi.icon className={`h-4 w-4 ${kpi.color}`} />
              </div>
            </div>
            <div className="tabular-nums mt-3 font-mono text-2xl font-extrabold tracking-tight text-[var(--text-primary)] sm:text-3xl">
              {kpi.value}
            </div>
            <div className="mt-1.5 text-xs text-[var(--text-muted)]">
              {kpi.sub}
            </div>
          </div>
        ))}
      </div>

      {/* Admin-Only Left Sidebar Layout; Evaluator keeps clean single-column queue */}
      <div
        className={
          isAdmin
            ? "mt-8 flex flex-col gap-6 lg:grid lg:grid-cols-[256px_minmax(0,1fr)] lg:items-start"
            : "mt-6"
        }
      >
        {isAdmin && (
          <aside className="surface-card rounded-2xl p-2.5 lg:sticky lg:top-20">
            <div className="mb-2 hidden px-3 pt-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] lg:block">
              Admin Navigation
            </div>
            <nav
              aria-label="Admin Console Navigation"
              className="flex gap-1.5 overflow-x-auto lg:flex-col lg:gap-1"
            >
              {[
                {
                  id: "scorecards" as const,
                  label: "Scorecards & Top Scorers",
                  count: normalizedSessions.length,
                  icon: Trophy,
                },
                {
                  id: "applicants" as const,
                  label: "Candidate Invites & CSV",
                  count: candidateAppsCount,
                  icon: UserPlus,
                },
                {
                  id: "evaluators" as const,
                  label: "Evaluators & Bulk Invite",
                  count: evaluators.length,
                  icon: UserCheck,
                },
                {
                  id: "challenges" as const,
                  label: "Challenges & Budgets",
                  count: challenges.length,
                  icon: SlidersHorizontal,
                },
                {
                  id: "ops" as const,
                  label: "War-Room & Queue Ops",
                  count: null as number | null,
                  icon: Activity,
                },
                {
                  id: "outbox" as const,
                  label: "Email Outbox",
                  count: emails.length,
                  icon: Mail,
                },
              ].map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`btn-tactile flex shrink-0 items-center justify-between gap-2.5 rounded-xl px-3 py-2.5 text-left text-xs font-semibold transition-colors lg:w-full ${
                      active
                        ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                        : "text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="flex items-center gap-2.5 whitespace-nowrap">
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    {item.count !== null && (
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${
                          active
                            ? "bg-white/20 text-[var(--accent-fg)]"
                            : "bg-[var(--surface-2)] text-[var(--text-muted)]"
                        }`}
                      >
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </aside>
        )}

        <div className="min-w-0">
      {/* TAB 1: SCORECARDS & COST ANALYTICS */}
      {activeTab === "scorecards" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Bar Chart */}
            <div className="surface-card min-w-0 rounded-2xl p-4 sm:p-5">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                Score (/100) vs. Token Budget Used (%)
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Compare assessment scores against budget burn rate per candidate.
              </p>
              <div className="mt-4 h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={barChartData}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke="var(--border-subtle)"
                    />
                    <XAxis
                      dataKey="name"
                      stroke="var(--text-muted)"
                      fontSize={11}
                    />
                    <YAxis
                      stroke="var(--text-muted)"
                      fontSize={11}
                      domain={[0, 100]}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "var(--surface-1)",
                        border: "1px solid var(--border-strong)",
                        color: "var(--text-primary)",
                        borderRadius: "10px",
                        fontSize: "12px",
                      }}
                    />
                    <Bar
                      dataKey="score"
                      name="Score (/100)"
                      fill="var(--accent)"
                      radius={[4, 4, 0, 0]}
                    />
                    <Bar
                      dataKey="budgetPct"
                      name="Budget Used (%)"
                      fill="#10b981"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Scatter Chart */}
            <div className="surface-card min-w-0 rounded-2xl p-4 sm:p-5">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                Correctness vs. AI Token Efficiency (Scatter)
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Top-left quadrant = highest score with lowest token footprint
                (most cost-efficient engineers).
              </p>
              <div className="mt-4 h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ScatterChart>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke="var(--border-subtle)"
                    />
                    <XAxis
                      type="number"
                      dataKey="tokens"
                      name="Tokens Used"
                      stroke="var(--text-muted)"
                      fontSize={11}
                    />
                    <YAxis
                      type="number"
                      dataKey="score"
                      name="Total Score"
                      domain={[40, 100]}
                      stroke="var(--text-muted)"
                      fontSize={11}
                    />
                    <ZAxis
                      type="number"
                      dataKey="efficiency"
                      range={[70, 260]}
                      name="Pts / 1K Tok"
                    />
                    <Tooltip
                      cursor={{ strokeDasharray: "3 3" }}
                      contentStyle={{
                        backgroundColor: "var(--surface-1)",
                        border: "1px solid var(--border-strong)",
                        color: "var(--text-primary)",
                        borderRadius: "10px",
                        fontSize: "12px",
                      }}
                    />
                    <Scatter
                      name="Candidates"
                      data={scatterData}
                      fill="#06b6d4"
                    />
                  </ScatterChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Admin-Only Anti-Bias Batch Assignment Toolbar */}
          {isAdmin && (
            <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
                  <UserCheck className="h-4 w-4 text-[var(--accent)]" />
                  Batch Assign to Evaluator
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedSessionIds(
                      normalizedSessions
                        .filter((s) => !s.assigned_evaluator_id)
                        .map((s) => s.id)
                    )
                  }
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Select Unassigned
                </button>
                {selectedSessionIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedSessionIds([])}
                    className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    Clear ({selectedSessionIds.length})
                  </button>
                )}
                {assignMsg && (
                  <span className="text-xs font-semibold text-emerald-500">
                    {assignMsg}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={targetEvaluatorId}
                  onChange={(e) => setTargetEvaluatorId(e.target.value)}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                >
                  {evaluators.length === 0 ? (
                    <option value="">No Evaluators registered</option>
                  ) : (
                    evaluators.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.full_name} ({ev.email})
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  disabled={
                    assigning ||
                    selectedSessionIds.length === 0 ||
                    !targetEvaluatorId
                  }
                  onClick={() => handleBatchAssign(false)}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-95 disabled:opacity-50"
                >
                  {assigning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <UserCheck className="h-3.5 w-3.5" />
                  )}
                  Assign Batch ({selectedSessionIds.length})
                </button>
                {selectedSessionIds.length > 0 && (
                  <button
                    type="button"
                    disabled={assigning}
                    onClick={() => handleBatchAssign(true)}
                    className="btn-tactile rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    Unassign
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Quick Cohort Filter Pills + Bulk Mail CTA */}
          <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
            <div className="flex flex-wrap items-center gap-2">
              {[
                {
                  id: "all",
                  label: "All",
                  count: normalizedSessions.length,
                  activeClass: "bg-[var(--accent)] text-[var(--accent-fg)]",
                },
                {
                  id: "top_scorers",
                  label: "Top Scorers",
                  count: Math.min(topScorersLimit, scoredSessions.length),
                  activeClass: "bg-amber-500 text-slate-950",
                },
                {
                  id: "passed",
                  label: "Passed",
                  count: passedCount,
                  activeClass: "bg-emerald-600 text-white",
                },
                {
                  id: "rejected",
                  label: "Failed",
                  count: rejectedCount,
                  activeClass: "bg-red-600 text-white",
                },
                {
                  id: "awaiting_evaluator",
                  label: "Pending Review",
                  count: awaitingCount,
                  activeClass: "bg-cyan-600 text-white",
                },
                {
                  id: "released",
                  label: "Released",
                  count: releasedCount,
                  activeClass: "bg-violet-600 text-white",
                },
              ].map((pill) => {
                const isActive = statusFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setStatusFilter(pill.id)}
                    className={`btn-tactile inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                      isActive
                        ? `${pill.activeClass} shadow-sm`
                        : "border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {pill.id === "top_scorers" && (
                      <Trophy className="h-3.5 w-3.5" />
                    )}
                    <span>{pill.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        isActive
                          ? "bg-black/15"
                          : "bg-[var(--surface-1)] text-[var(--text-muted)]"
                      }`}
                    >
                      {pill.count}
                    </span>
                  </button>
                );
              })}

              {statusFilter === "top_scorers" && (
                <select
                  aria-label="Top Scorers Limit"
                  value={topScorersLimit}
                  onChange={(e) =>
                    setTopScorersLimit(
                      Number(e.target.value) as 5 | 10 | 20 | 50
                    )
                  }
                  className="rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-500 focus:outline-none"
                >
                  <option value={5}>Top 5</option>
                  <option value={10}>Top 10</option>
                  <option value={20}>Top 20</option>
                  <option value={50}>Top 50</option>
                </select>
              )}
            </div>

            {isAdmin && (
              <button
                type="button"
                disabled={mailTargetSessions.length === 0}
                onClick={openBulkEmailModal}
                className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-fg)] shadow-sm hover:opacity-95 disabled:opacity-50"
              >
                <Mail className="h-3.5 w-3.5" />
                Send Bulk Mail ({mailTargetSessions.length})
              </button>
            )}
          </div>

          {/* Search & Multi-Filter Toolbar */}
          <div className="surface-card rounded-2xl p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <div className="relative sm:col-span-2">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search candidate, email, or challenge..."
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] py-2 pl-9 pr-3 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent)] focus:bg-[var(--surface-1)] focus:outline-none"
                />
              </div>

              {isAdmin && (
                <select
                  value={evaluatorFilter}
                  onChange={(e) => setEvaluatorFilter(e.target.value)}
                  className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="all">All Evaluators</option>
                  <option value="unassigned">Unassigned Only</option>
                  {evaluators.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.full_name}
                    </option>
                  ))}
                </select>
              )}

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="all">All Statuses</option>
                <option value="top_scorers">Top Scorers (Top {topScorersLimit})</option>
                <option value="awaiting_evaluator">Awaiting Evaluator</option>
                <option value="passed">Passed</option>
                <option value="rejected">Failed / Rejected</option>
                <option value="released">Report Released</option>
                <option value="in_progress">In Progress</option>
              </select>

              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="all">All Candidates</option>
                <option value="live">Live Candidates</option>
                <option value="benchmark">Benchmark Cohort</option>
              </select>

              <select
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="all">All Dates</option>
                <option value="today">Last 24 Hours</option>
                <option value="7d">Last 7 Days</option>
                <option value="30d">Last 30 Days</option>
              </select>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
              <span>
                Showing <strong className="text-[var(--text-primary)]">{filteredSessions.length}</strong> of{" "}
                {normalizedSessions.length} candidate assessments
              </span>
              {(searchQuery ||
                evaluatorFilter !== "all" ||
                statusFilter !== "all" ||
                sourceFilter !== "all" ||
                dateFilter !== "all") && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setEvaluatorFilter("all");
                    setStatusFilter("all");
                    setSourceFilter("all");
                    setDateFilter("all");
                  }}
                  className="font-semibold text-[var(--accent)] hover:underline"
                >
                  Reset Filters
                </button>
              )}
            </div>
          </div>

          {/* Candidate Scorecards Table */}
          <div className="surface-card overflow-x-auto rounded-2xl">
            <table className="w-full min-w-[1100px] text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--surface-2)] uppercase text-[var(--text-muted)]">
                <tr>
                  {isAdmin && (
                    <th className="w-10 px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label="Select all candidates"
                        checked={
                          filteredSessions.length > 0 &&
                          filteredSessions.every((s) =>
                            selectedSessionIds.includes(s.id)
                          )
                        }
                        onChange={(e) =>
                          setSelectedSessionIds(
                            e.target.checked
                              ? filteredSessions.map((s) => s.id)
                              : []
                          )
                        }
                        className="h-3.5 w-3.5 accent-[var(--accent)]"
                      />
                    </th>
                  )}
                  <th className="px-4 py-3">Candidate</th>
                  <th className="px-3 py-3">Date &amp; Time</th>
                  {isAdmin && <th className="px-3 py-3">Assigned Evaluator</th>}
                  <th className="px-3 py-3 text-center">Prompt (40)</th>
                  <th className="px-3 py-3 text-center">Improv (10)</th>
                  <th className="px-3 py-3 text-center">Tests (30)</th>
                  <th className="px-3 py-3 text-center">Debug (20)</th>
                  <th className="px-3 py-3 text-center">Total (100)</th>
                  <th className="px-4 py-3">Tokens (Used / Saved)</th>
                  <th className="px-3 py-3">Est. Cost &amp; Efficiency</th>
                  {isAdmin && <th className="px-3 py-3 text-center">Report Release</th>}
                  <th className="px-4 py-3 text-right">Review</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredSessions.map((s, idx) => {
                  const pct =
                    s.token_budget > 0
                      ? Math.round((s.tokens_used / s.token_budget) * 100)
                      : 0;
                  const isChecked = selectedSessionIds.includes(s.id);
                  const assignedName = s.assigned_evaluator_id
                    ? evaluatorMap[s.assigned_evaluator_id] || "Assigned"
                    : null;
                  const rankBadgeClass =
                    idx === 0
                      ? "bg-amber-500/20 text-amber-400 border-amber-500/40"
                      : idx === 1
                        ? "bg-slate-400/20 text-slate-300 border-slate-400/40"
                        : idx === 2
                          ? "bg-orange-500/20 text-orange-400 border-orange-500/40"
                          : "bg-[var(--surface-2)] text-[var(--text-muted)] border-[var(--border-subtle)]";
                  return (
                    <tr
                      key={s.id}
                      className="transition-colors hover:bg-[var(--surface-2)]/60"
                    >
                      {isAdmin && (
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) =>
                              setSelectedSessionIds((prev) =>
                                e.target.checked
                                  ? [...prev, s.id]
                                  : prev.filter((id) => id !== s.id)
                              )
                            }
                            className="h-3.5 w-3.5 accent-[var(--accent)]"
                          />
                        </td>
                      )}
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                          {statusFilter === "top_scorers" && (
                            <span
                              className={`inline-flex items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold ${rankBadgeClass}`}
                            >
                              #{idx + 1}
                            </span>
                          )}
                          <span>{s.candidate_name}</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                          <span>{s.challenge?.title || "—"}</span>
                          {s.is_synthetic && (
                            <span className="rounded border border-[var(--border-subtle)] bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                              benchmark
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-[11px] text-[var(--text-muted)]">
                        <div>
                          {new Date(s.started_at).toLocaleDateString("en-US", {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })}
                        </div>
                        <div className="text-[10px]">
                          {new Date(s.started_at).toLocaleTimeString("en-US", {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </div>
                      </td>
                      {isAdmin && (
                        <td className="px-3 py-3">
                          {assignedName ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-2 py-0.5 text-[11px] font-semibold text-cyan-500">
                              <UserCheck className="h-3 w-3" />
                              {assignedName}
                            </span>
                          ) : (
                            <span className="text-[11px] text-[var(--text-muted)]">
                              Unassigned
                            </span>
                          )}
                        </td>
                      )}
                      <td className="tabular-nums px-3 py-3 text-center font-mono text-[var(--text-secondary)]">
                        {s.sc ? Number(s.sc.prompt_quality_score).toFixed(1) : "—"}
                      </td>
                      <td className="tabular-nums px-3 py-3 text-center font-mono text-[var(--text-secondary)]">
                        {s.sc
                          ? Number(s.sc.prompt_improvement_score).toFixed(1)
                          : "—"}
                      </td>
                      <td className="tabular-nums px-3 py-3 text-center font-mono text-[var(--text-secondary)]">
                        {s.sc ? Number(s.sc.test_cases_score).toFixed(1) : "—"}
                      </td>
                      <td className="tabular-nums px-3 py-3 text-center font-mono text-[var(--text-secondary)]">
                        {s.sc
                          ? Number(s.sc.debug_test_cases_score).toFixed(1)
                          : "—"}
                      </td>
                      <td className="tabular-nums px-3 py-3 text-center font-mono text-sm font-bold">
                        {s.sc ? (
                          <span
                            className={`rounded-md px-2 py-0.5 ${
                              Number(s.sc.total_score) >= 85
                                ? "bg-emerald-500/15 text-emerald-500"
                                : Number(s.sc.total_score) >= 70
                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "bg-amber-500/15 text-amber-500"
                            }`}
                          >
                            {Number(s.sc.total_score).toFixed(1)}
                          </span>
                        ) : (
                          <span className="text-[var(--text-muted)]">
                            {s.phase}
                          </span>
                        )}
                      </td>
                      <td className="tabular-nums px-4 py-3 font-mono">
                        <div className="text-[var(--text-primary)]">
                          {formatNumber(s.tokens_used)}{" "}
                          <span
                            className={
                              pct >= 85
                                ? "text-red-500"
                                : pct >= 60
                                ? "text-amber-500"
                                : "text-emerald-500"
                            }
                          >
                            ({pct}%)
                          </span>
                        </div>
                        <div className="text-[11px] text-emerald-500">
                          +{formatNumber(s.tokens_saved)} saved
                        </div>
                      </td>
                      <td className="tabular-nums px-3 py-3 font-mono">
                        <div className="text-[var(--text-primary)]">
                          ${s.cost.costUsd.toFixed(5)}
                        </div>
                        <div className="text-[11px] text-cyan-500">
                          {s.efficiencyIndex} pts/1K tok
                        </div>
                      </td>
                      {isAdmin && (
                        <td className="px-3 py-3 text-center">
                          {s.sc ? (
                            <ReleaseScoreButton
                              sessionId={s.id}
                              initialReleased={Boolean(s.sc.score_released)}
                              evaluatorReady={Boolean(
                                s.sc.evaluator_decision &&
                                  s.sc.evaluator_notes?.trim()
                              )}
                              evaluatorDecision={s.sc.evaluator_decision ?? null}
                              compact
                            />
                          ) : (
                            <span className="text-[11px] text-[var(--text-muted)]">
                              In progress
                            </span>
                          )}
                        </td>
                      )}
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/admin/sessions/${s.id}`}
                          className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1 text-xs font-semibold text-[var(--accent)] hover:border-[var(--accent)]"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Inspect
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: CANDIDATE INVITES & CSV */}
      {activeTab === "applicants" && isAdmin && (
        <ApplicantsInvitesPanel
          applications={applications}
          challenges={challenges}
          evaluators={evaluators}
          emails={emails}
          viewMode="candidates"
        />
      )}

      {/* TAB: EVALUATORS & BULK INVITE */}
      {activeTab === "evaluators" && isAdmin && (
        <ApplicantsInvitesPanel
          applications={applications}
          challenges={challenges}
          evaluators={evaluators}
          emails={emails}
          viewMode="evaluators"
        />
      )}

      {/* TAB: EMAIL OUTBOX */}
      {activeTab === "outbox" && isAdmin && (
        <ApplicantsInvitesPanel
          applications={applications}
          challenges={challenges}
          evaluators={evaluators}
          emails={emails}
          viewMode="outbox"
        />
      )}

      {/* TAB 2: CHALLENGES & CONFIGURABLE TOKEN BUDGETS */}
      {activeTab === "challenges" && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[var(--text-primary)]">
                Challenges &amp; Token Budgets ({challenges.length})
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Create coding problems, tune token budgets, and manage hidden test suites.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-95"
            >
              <Plus className="h-3.5 w-3.5" />
              {showCreateForm ? "Close Form" : "New Challenge"}
            </button>
          </div>
          {showCreateForm && (
            <form
              onSubmit={handleCreateChallenge}
              className="surface-card rounded-2xl border-[var(--accent-border)] p-6"
            >
              <h3 className="text-base font-bold text-[var(--text-primary)]">
                Create New AI-Assisted Coding Challenge
              </h3>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Design manually below or use AI to draft the complete problem,
                starter code, and hidden test cases — you can edit and verify
                every field before saving.
              </p>

              {/* AI Challenge Generator Bar */}
              <div className="mt-4 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--accent)]">
                  <Wand2 className="h-3.5 w-3.5" />
                  AI Challenge Designer (Prompt → Full Challenge + Hidden Tests)
                </div>
                <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={aiChallengePrompt}
                    onChange={(e) => setAiChallengePrompt(e.target.value)}
                    placeholder="e.g., Design a Medium backend challenge about circuit-breaker failure thresholds & half-open recovery..."
                    className="flex-1 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-1)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)]"
                  />
                  <button
                    type="button"
                    disabled={generatingChallenge || !aiChallengePrompt.trim()}
                    onClick={handleGenerateChallengeWithAI}
                    className="btn-tactile inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-95 disabled:opacity-50"
                  >
                    {generatingChallenge ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {generatingChallenge
                      ? "Generating..."
                      : "Generate Challenge with AI"}
                  </button>
                </div>
              </div>

              {aiStatusMsg && (
                <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-500">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{aiStatusMsg}</span>
                </div>
              )}

              {createError && (
                <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-500">
                  {createError}
                </div>
              )}

              <div className="mt-4 grid gap-4 md:grid-cols-3">
                <div className="md:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-[var(--text-muted)]">
                    Challenge Title
                  </label>
                  <input
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g., Distributed Cache Eviction Engine"
                    className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-muted)]">
                    Difficulty
                  </label>
                  <select
                    value={difficulty}
                    onChange={(e) =>
                      setDifficulty(
                        e.target.value as "Easy" | "Medium" | "Hard"
                      )
                    }
                    className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-primary)]"
                  >
                    <option value="Easy">Easy</option>
                    <option value="Medium">Medium</option>
                    <option value="Hard">Hard</option>
                  </select>
                </div>
              </div>

              <div className="mt-4">
                <label className="mb-1 block text-xs font-medium text-[var(--text-muted)]">
                  Problem Statement (Markdown supported)
                </label>
                <textarea
                  required
                  rows={4}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe stdin JSON format, expected stdout JSON, and constraints..."
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 text-sm text-[var(--text-primary)]"
                />
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-muted)]">
                    Time Limit (minutes)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={180}
                    value={timeLimit}
                    onChange={(e) => setTimeLimit(Number(e.target.value))}
                    className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-muted)]">
                    Token Budget
                  </label>
                  <input
                    type="number"
                    min={1000}
                    max={50000}
                    step={500}
                    value={tokenBudget}
                    onChange={(e) => setTokenBudget(Number(e.target.value))}
                    className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-primary)]"
                  />
                </div>
              </div>

              {/* Test Cases Builder (Manual + AI Hidden Test Case Generator) */}
              <div className="mt-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)]/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-primary)]">
                      Test Cases ({testCases.length}) — Public, Hidden &amp; Debug
                    </h4>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      Add test cases manually or generate hidden edge cases with
                      AI to review and verify.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleAddManualTestCase("public")}
                      className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                    >
                      <Plus className="h-3 w-3" />
                      Add Public
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddManualTestCase("hidden")}
                      className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                    >
                      <Plus className="h-3 w-3" />
                      Add Hidden
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddManualTestCase("debug")}
                      className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                    >
                      <Plus className="h-3 w-3" />
                      Add Debug
                    </button>
                    <button
                      type="button"
                      disabled={generatingHiddenTests}
                      onClick={handleGenerateHiddenTestsWithAI}
                      className="btn-tactile inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent)] hover:opacity-90 disabled:opacity-50"
                    >
                      {generatingHiddenTests ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      {generatingHiddenTests
                        ? "Generating Hidden Cases..."
                        : "Generate Hidden Cases (AI)"}
                    </button>
                  </div>
                </div>

                <div className="mt-3 space-y-2.5">
                  {testCases.map((tc, idx) => (
                    <div
                      key={tc.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-1)] p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          value={tc.name}
                          onChange={(e) =>
                            setTestCases((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? { ...row, name: e.target.value }
                                  : row
                              )
                            )
                          }
                          placeholder="Test case name"
                          className="min-w-[160px] flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)]"
                        />
                        <select
                          value={tc.visibility}
                          onChange={(e) =>
                            setTestCases((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? {
                                      ...row,
                                      visibility: e.target.value as
                                        | "public"
                                        | "hidden"
                                        | "debug",
                                    }
                                  : row
                              )
                            )
                          }
                          className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)]"
                        >
                          <option value="public">Public</option>
                          <option value="hidden">Hidden</option>
                          <option value="debug">Debug</option>
                        </select>
                        {tc.aiGenerated && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-500">
                            AI Generated · Verify
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setTestCases((prev) =>
                              prev.filter((_, i) => i !== idx)
                            )
                          }
                          className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500"
                          title="Remove test case"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        <input
                          value={tc.input}
                          onChange={(e) =>
                            setTestCases((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? { ...row, input: e.target.value }
                                  : row
                              )
                            )
                          }
                          placeholder='Input JSON (e.g. {"nums":[1,2]})'
                          className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                        />
                        <input
                          value={tc.expected_output}
                          onChange={(e) =>
                            setTestCases((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? { ...row, expected_output: e.target.value }
                                  : row
                              )
                            )
                          }
                          placeholder="Expected Output JSON"
                          className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="btn-tactile rounded-xl border border-[var(--border-strong)] px-4 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-95 disabled:opacity-60"
                >
                  {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save Challenge
                </button>
              </div>
            </form>
          )}

          <div className="grid gap-4 md:grid-cols-3">
            {challenges.map((c) => {
              const edit = budgetEdits[c.id] || {
                budget: c.token_budget,
                time: c.time_limit_minutes,
              };
              return (
                <div key={c.id} className="surface-card rounded-2xl p-5">
                  <div className="flex items-center justify-between">
                    <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--accent)]">
                      {c.difficulty}
                    </span>
                    <span className="flex items-center gap-1 text-xs font-medium text-emerald-500">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Active · {c.test_cases?.length ?? 0} tests
                    </span>
                  </div>
                  <h3 className="mt-3 text-base font-bold text-[var(--text-primary)]">
                    {c.title}
                  </h3>

                  <div className="mt-4 space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      <SlidersHorizontal className="h-3 w-3 text-[var(--accent)]" />
                      Configure Limits
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] text-[var(--text-muted)]">
                          Token Budget
                        </label>
                        <input
                          type="number"
                          min={500}
                          step={500}
                          value={edit.budget}
                          onChange={(e) =>
                            setBudgetEdits((prev) => ({
                              ...prev,
                              [c.id]: {
                                ...edit,
                                budget: Number(e.target.value),
                              },
                            }))
                          }
                          className="tabular-nums mt-0.5 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[var(--text-muted)]">
                          Time (min)
                        </label>
                        <input
                          type="number"
                          min={5}
                          max={180}
                          value={edit.time}
                          onChange={(e) =>
                            setBudgetEdits((prev) => ({
                              ...prev,
                              [c.id]: {
                                ...edit,
                                time: Number(e.target.value),
                              },
                            }))
                          }
                          className="tabular-nums mt-0.5 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                        />
                      </div>
                    </div>
                    <button
                      onClick={() => handleSaveChallengeBudget(c.id)}
                      disabled={savingBudgetId === c.id}
                      className="btn-tactile inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] py-1.5 text-xs font-semibold text-[var(--accent)] hover:opacity-90 disabled:opacity-60"
                    >
                      {savingBudgetId === c.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      Save Budget Config
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: CALIBRATED RUBRIC CHECKS & QUEUE CONCURRENCY OPS */}
      {activeTab === "ops" && (
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          {/* Calibrated Rubric Check */}
          <div className="surface-card rounded-2xl p-6">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
                  <ShieldCheck className="h-4 w-4 text-emerald-500" />
                  Calibrated Rubric Verification
                </h2>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Evaluates 3 gold-standard benchmark anchors to verify monotonic
                  ranking and score-drift tolerance.
                </p>
              </div>
              <button
                onClick={handleRunCalibration}
                disabled={calibrating}
                className="btn-tactile inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-95 disabled:opacity-60"
              >
                {calibrating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                Run Calibration
              </button>
            </div>

            {calibrationReport && (
              <div className="mt-5 space-y-3">
                <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] px-3.5 py-2.5 text-xs">
                  <span className="text-[var(--text-muted)]">
                    Calibration Status
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 font-semibold ${
                      calibrationReport.status === "CALIBRATED"
                        ? "bg-emerald-500/15 text-emerald-500"
                        : "bg-amber-500/15 text-amber-500"
                    }`}
                  >
                    {calibrationReport.status}
                  </span>
                </div>

                {calibrationReport.anchors.map((a) => (
                  <div
                    key={a.label}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--text-primary)]">
                        {a.label}
                      </span>
                      <span
                        className={`tabular-nums font-mono font-bold ${
                          a.in_range ? "text-emerald-500" : "text-amber-500"
                        }`}
                      >
                        {a.total_score.toFixed(1)} / 100 (target{" "}
                        {a.expected_range[0]}–{a.expected_range[1]})
                      </span>
                    </div>
                    <div className="tabular-nums mt-1 font-mono text-[11px] text-[var(--text-muted)]">
                      PQ: {a.prompt_quality} · PI: {a.prompt_improvement} ·
                      Tests: {a.test_cases} · Debug: {a.debug_tests}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Queue-Based Execution & Concurrency Stress Test */}
          <div className="surface-card rounded-2xl p-6">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
                  <Activity className="h-4 w-4 text-cyan-500" />
                  Queue Execution &amp; Concurrency Test
                </h2>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Dispatches parallel sandbox jobs through the bounded FIFO
                  execution queue (max 3 workers + auto-retry).
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <select
                  value={concurrencyCount}
                  onChange={(e) => setConcurrencyCount(Number(e.target.value))}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-1.5 text-xs text-[var(--text-primary)]"
                >
                  <option value={4}>4 jobs</option>
                  <option value={6}>6 jobs</option>
                  <option value={10}>10 jobs</option>
                </select>
                <button
                  onClick={handleRunConcurrencyTest}
                  disabled={testingConcurrency}
                  className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
                >
                  {testingConcurrency ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Activity className="h-3.5 w-3.5" />
                  )}
                  Run Test
                </button>
              </div>
            </div>

            {concurrencyReport && (
              <div className="mt-5 space-y-3">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-2.5">
                    <div className="text-[10px] text-[var(--text-muted)]">
                      Completed
                    </div>
                    <div className="tabular-nums font-mono text-sm font-bold text-emerald-500">
                      {concurrencyReport.passed}/{concurrencyReport.dispatched}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-2.5">
                    <div className="text-[10px] text-[var(--text-muted)]">
                      Max Queue Wait
                    </div>
                    <div className="tabular-nums font-mono text-sm font-bold text-cyan-500">
                      {concurrencyReport.max_queue_wait_ms}ms
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-2.5">
                    <div className="text-[10px] text-[var(--text-muted)]">
                      P95 Latency
                    </div>
                    <div className="tabular-nums font-mono text-sm font-bold text-[var(--accent)]">
                      {concurrencyReport.p95_latency_ms}ms
                    </div>
                  </div>
                </div>

                <div className="max-h-48 space-y-1.5 overflow-y-auto">
                  {concurrencyReport.jobs.map((j) => (
                    <div
                      key={j.job_id}
                      className="tabular-nums flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-2)] px-3 py-1.5 font-mono text-[11px]"
                    >
                      <span className="text-[var(--text-primary)]">
                        #{j.worker_index} · {j.job_id}
                      </span>
                      <span className="text-[var(--text-muted)]">
                        wait:{j.queue_wait_ms}ms · run:{j.runtime_ms}ms
                      </span>
                      <span
                        className={
                          j.passed
                            ? "font-semibold text-emerald-500"
                            : "font-semibold text-red-500"
                        }
                      >
                        {j.passed ? "PASS" : "FAIL"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Real-Time 600-User Proctoring War-Room (SSE Risk Triage) */}
          <ProctoringWarRoom />
        </div>
      )}
        </div>
      </div>

      {/* BULK CANDIDATE EMAIL MODAL (Admin Only) */}
      {showBulkEmailModal && isAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div className="surface-card w-full max-w-2xl rounded-2xl border border-[var(--border-strong)] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-[var(--text-primary)]">
                  <Mail className="h-4 w-4 text-[var(--accent)]" />
                  Send Bulk Email to Candidates
                </h3>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Targeting{" "}
                  <strong className="text-[var(--text-primary)]">
                    {mailTargetSessions.length}
                  </strong>{" "}
                  {selectedSessionIds.length > 0
                    ? "checkbox-selected"
                    : statusFilter === "top_scorers"
                      ? `Top ${topScorersLimit} Scorers`
                      : statusFilter === "passed"
                        ? "Passed"
                        : statusFilter === "rejected"
                          ? "Failed"
                          : "currently filtered"}{" "}
                  candidate{mailTargetSessions.length === 1 ? "" : "s"}. Supports{" "}
                  <code className="rounded bg-[var(--surface-2)] px-1 py-0.5 text-[11px]">
                    {"{{name}}"}
                  </code>
                  ,{" "}
                  <code className="rounded bg-[var(--surface-2)] px-1 py-0.5 text-[11px]">
                    {"{{score}}"}
                  </code>
                  , and{" "}
                  <code className="rounded bg-[var(--surface-2)] px-1 py-0.5 text-[11px]">
                    {"{{challenge}}"}
                  </code>
                  .
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBulkEmailModal(false)}
                className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Template Selector */}
            <div className="mt-4 flex flex-wrap gap-2">
              {[
                { id: "top_scorers" as const, label: "Top Scorer Shortlist" },
                { id: "passed" as const, label: "Passed Notification" },
                { id: "rejected" as const, label: "Failed / Not Selected" },
                { id: "custom" as const, label: "Custom Update" },
              ].map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyBulkEmailTemplate(tpl.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    bulkEmailTemplate === tpl.id
                      ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                      : "border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tpl.label}
                </button>
              ))}
            </div>

            {/* Recipients Preview */}
            <div className="mt-4 max-h-24 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-2)] p-2.5">
              <div className="flex flex-wrap gap-1.5">
                {mailTargetSessions.slice(0, 25).map((s) => (
                  <span
                    key={s.id}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-1)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
                  >
                    <span className="font-medium text-[var(--text-primary)]">
                      {s.candidate_name}
                    </span>
                    <span className="text-[var(--text-muted)]">
                      ({s.candidate_email})
                    </span>
                  </span>
                ))}
                {mailTargetSessions.length > 25 && (
                  <span className="px-2 py-0.5 text-[11px] font-semibold text-[var(--text-muted)]">
                    +{mailTargetSessions.length - 25} more
                  </span>
                )}
              </div>
            </div>

            {/* Subject & Body */}
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
                  Email Subject
                </label>
                <input
                  type="text"
                  value={bulkEmailSubject}
                  onChange={(e) => setBulkEmailSubject(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]">
                  Message Body
                </label>
                <textarea
                  rows={6}
                  value={bulkEmailBody}
                  onChange={(e) => setBulkEmailBody(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            {bulkEmailError && (
              <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-400">
                {bulkEmailError}
              </div>
            )}
            {bulkEmailStatus && (
              <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-400">
                {bulkEmailStatus}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowBulkEmailModal(false)}
                className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-4 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Close
              </button>
              <button
                type="button"
                disabled={sendingBulkEmail || mailTargetSessions.length === 0}
                onClick={handleSendBulkEmail}
                className="btn-tactile inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-95 disabled:opacity-50"
              >
                {sendingBulkEmail ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send Bulk Mail ({mailTargetSessions.length})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
