import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { generateTextWithFallback } from "@/lib/engines/gemini";

export const maxDuration = 60;

interface GeneratedTestCase {
  name: string;
  input: string;
  expected_output: string;
  visibility: "public" | "hidden" | "debug";
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

function normalizeTestCase(
  tc: Partial<GeneratedTestCase>,
  fallbackVisibility: "public" | "hidden" | "debug",
  idx: number
): GeneratedTestCase {
  const vis =
    tc.visibility === "public" ||
    tc.visibility === "hidden" ||
    tc.visibility === "debug"
      ? tc.visibility
      : fallbackVisibility;

  const toJsonString = (v: unknown): string => {
    if (typeof v === "string") return v.trim();
    if (v === undefined || v === null) return "";
    return JSON.stringify(v);
  };

  return {
    name:
      (typeof tc.name === "string" && tc.name.trim()) ||
      `${vis.charAt(0).toUpperCase() + vis.slice(1)} Case ${idx + 1}`,
    input: toJsonString(tc.input),
    expected_output: toJsonString(tc.expected_output),
    visibility: vis,
  };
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
      { error: "Admin access required" },
      { status: 403 }
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    mode?: "full_challenge" | "hidden_tests";
    prompt?: string;
    title?: string;
    description?: string;
    difficulty?: "Easy" | "Medium" | "Hard";
    existing_tests?: Array<{
      name?: string;
      input?: string;
      expected_output?: string;
      visibility?: string;
    }>;
    count?: number;
  };

  const mode = body.mode === "hidden_tests" ? "hidden_tests" : "full_challenge";

  try {
    if (mode === "hidden_tests") {
      const title = (body.title ?? "").trim();
      const description = (body.description ?? "").trim();
      if (!title && !description) {
        return NextResponse.json(
          {
            error:
              "Enter a challenge title or problem statement before generating hidden test cases.",
          },
          { status: 400 }
        );
      }

      const count = Math.min(6, Math.max(2, Number(body.count) || 4));
      const existingContext = Array.isArray(body.existing_tests)
        ? JSON.stringify(body.existing_tests.slice(0, 10))
        : "[]";

      const prompt = [
        `You are designing HIDDEN edge-case test cases for a coding assessment challenge.`,
        `Challenge Title: ${title || "Untitled Challenge"}`,
        `Problem Statement:\n${description}`,
        `Existing Test Cases (do NOT duplicate these):\n${existingContext}`,
        ``,
        `Generate ${count} challenging, deterministic HIDDEN test cases covering diverse edge cases.`,
        `BALANCE REQUIREMENT: Include a strong mix — at least 60% MUST produce non-null, non-empty expected outputs (e.g., deep nesting, falsy values like 0/false/"", boundary hits, ties, duplicates, multi-item cases), and at most 1–2 may produce null/empty outputs. Never repeat multiple similar null-output cases.`,
        `CRITICAL: Every test case's "input" and "expected_output" MUST be valid compact JSON strings matching the stdin/stdout format described in the problem statement, and mathematically verified 100% accurate.`,
        `Return ONLY a JSON object with this exact shape:`,
        `{"test_cases":[{"name":"short descriptive name","input":"{...json...}","expected_output":"...json...","visibility":"hidden"}]}`,
      ].join("\n");

      const { text, model } = await generateTextWithFallback({
        prompt,
        temperature: 0.2,
        responseMimeType: "application/json",
      });

      const parsed = JSON.parse(stripJsonFences(text)) as {
        test_cases?: Partial<GeneratedTestCase>[];
      };
      const rawList = Array.isArray(parsed.test_cases) ? parsed.test_cases : [];
      const testCases = rawList
        .map((tc, i) => normalizeTestCase(tc, "hidden", i))
        .filter((tc) => tc.input.length > 0 && tc.expected_output.length > 0);

      if (testCases.length === 0) {
        return NextResponse.json(
          { error: "AI returned no valid hidden test cases. Please retry." },
          { status: 502 }
        );
      }

      return NextResponse.json({ test_cases: testCases, model });
    }

    // Mode: full_challenge
    const userPrompt = (body.prompt ?? "").trim();
    if (userPrompt.length < 5) {
      return NextResponse.json(
        {
          error:
            "Enter a brief prompt describing the coding challenge you want AI to design.",
        },
        { status: 400 }
      );
    }

    const preferredDiff = body.difficulty || "Medium";
    const fullPrompt = [
      `You are an expert Staff Engineer designing a practical, self-contained coding assessment challenge for PromptBench.`,
      `Admin Request: "${userPrompt}"`,
      `Preferred Difficulty: ${preferredDiff}`,
      ``,
      `Design a complete challenge where candidate code reads a single JSON object from stdin and prints a single JSON value to stdout.`,
      `Return ONLY a valid JSON object matching this exact schema:`,
      `{`,
      `  "title": "Concise Challenge Title",`,
      `  "difficulty": "Easy" | "Medium" | "Hard",`,
      `  "description": "Clear Markdown problem statement specifying Input (JSON on stdin), Rules, Edge Cases, and Output (JSON on stdout).",`,
      `  "time_limit_minutes": 45,`,
      `  "token_budget": 6000,`,
      `  "starter_code": {`,
      `    "python": "complete Python 3 stdin/stdout starter template with TODO",`,
      `    "javascript": "complete Node.js fs.readFileSync(0, 'utf8') stdin/stdout starter template with TODO"`,
      `  },`,
      `  "reference_solution": {`,
      `    "python": "working Python 3 reference solution",`,
      `    "javascript": "working Node.js reference solution"`,
      `  },`,
      `  "bug_injection_spec": {`,
      `    "python": {`,
      `      "language": "python",`,
      `      "title": "Short Bug Title",`,
      `      "description": "What fails after bug injection",`,
      `      "hint": "Actionable debugging hint",`,
      `      "mutations": [{"pattern": "<=", "replacement": "<", "flags": ""}],`,
      `      "fallback_bug_instruction": "Single-line boundary bug instruction"`,
      `    },`,
      `    "javascript": {`,
      `      "language": "javascript",`,
      `      "title": "Short Bug Title",`,
      `      "description": "What fails after bug injection",`,
      `      "hint": "Actionable debugging hint",`,
      `      "mutations": [{"pattern": "<=", "replacement": "<", "flags": ""}],`,
      `      "fallback_bug_instruction": "Single-line boundary bug instruction"`,
      `    }`,
      `  },`,
      `  "test_cases": [`,
      `    {"name": "Public case 1", "input": "{...}", "expected_output": "...", "visibility": "public"},`,
      `    {"name": "Public case 2", "input": "{...}", "expected_output": "...", "visibility": "public"},`,
      `    {"name": "Hidden edge case 1", "input": "{...}", "expected_output": "...", "visibility": "hidden"},`,
      `    {"name": "Hidden edge case 2", "input": "{...}", "expected_output": "...", "visibility": "hidden"},`,
      `    {"name": "Hidden edge case 3", "input": "{...}", "expected_output": "...", "visibility": "hidden"},`,
      `    {"name": "Debug boundary regression", "input": "{...}", "expected_output": "...", "visibility": "debug"}`,
      `  ]`,
      `}`,
      `BALANCE REQUIREMENT FOR TEST CASES: At least 60% of hidden/debug test cases MUST produce non-null, non-empty expected outputs (e.g., falsy values like 0/false/"", exact boundary hits, deep nesting, ties, duplicates) rather than clustering multiple null/empty cases.`,
      `CRITICAL: Double-check every test case's expected_output against your reference_solution so 100% of public, hidden, and debug test cases are exact.`,
    ].join("\n");

    const { text, model } = await generateTextWithFallback({
      prompt: fullPrompt,
      temperature: 0.3,
      responseMimeType: "application/json",
    });

    const parsed = JSON.parse(stripJsonFences(text)) as {
      title?: string;
      difficulty?: "Easy" | "Medium" | "Hard";
      description?: string;
      time_limit_minutes?: number;
      token_budget?: number;
      starter_code?: { python?: string; javascript?: string };
      reference_solution?: { python?: string; javascript?: string };
      bug_injection_spec?: Record<string, unknown>;
      test_cases?: Partial<GeneratedTestCase>[];
    };

    const testCases = Array.isArray(parsed.test_cases)
      ? parsed.test_cases
          .map((tc, i) => normalizeTestCase(tc, "hidden", i))
          .filter((tc) => tc.input.length > 0 && tc.expected_output.length > 0)
      : [];

    return NextResponse.json({
      challenge: {
        title: (parsed.title || "").trim() || "AI Generated Coding Challenge",
        difficulty:
          parsed.difficulty === "Easy" ||
          parsed.difficulty === "Medium" ||
          parsed.difficulty === "Hard"
            ? parsed.difficulty
            : preferredDiff,
        description: (parsed.description || "").trim(),
        time_limit_minutes: Number(parsed.time_limit_minutes) || 45,
        token_budget: Number(parsed.token_budget) || 6000,
        starter_code: parsed.starter_code || {},
        reference_solution: parsed.reference_solution || {},
        bug_injection_spec: parsed.bug_injection_spec || {},
        test_cases: testCases,
      },
      model,
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to generate with AI";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
