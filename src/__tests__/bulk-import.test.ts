import { describe, it, expect } from "vitest";
import {
  parseDelimitedRecords,
  normalizeCandidateRows,
  normalizeEvaluatorRows,
  buildRandomBulkAssignments,
} from "@/lib/admin/bulk-import";

describe("parseDelimitedRecords", () => {
  it("parses CSV with UTF-8 BOM and quoted commas", () => {
    const csv =
      '\uFEFFFull Name,Email Address,Track,Preferred Language\n"Sharma, Priya",priya@example.com,"Backend, Distributed",Python\n"Rao, Arjun",arjun@example.com,Frontend,JavaScript';
    const records = parseDelimitedRecords(csv);
    expect(records).toHaveLength(2);
    expect(records[0]["Full Name"]).toBe("Sharma, Priya");
    expect(records[0]["Track"]).toBe("Backend, Distributed");
    expect(records[1]["Email Address"]).toBe("arjun@example.com");
  });

  it("auto-detects TSV and semicolon-delimited exports", () => {
    const tsv = "name\temail\tlanguage\nAlice\talice@example.com\tjs";
    const tsvRecords = parseDelimitedRecords(tsv);
    expect(tsvRecords).toHaveLength(1);
    expect(tsvRecords[0].email).toBe("alice@example.com");

    const semi = "name;email;language\nBob;bob@example.com;py";
    const semiRecords = parseDelimitedRecords(semi);
    expect(semiRecords).toHaveLength(1);
    expect(semiRecords[0].name).toBe("Bob");
  });
});

describe("normalizeCandidateRows", () => {
  it("maps Google Forms headers, combines First+Last Name, normalizes JS/Python, and deduplicates emails", () => {
    const records = [
      {
        "First Name": "Aisha",
        "Last Name": "Khan",
        "Email Address": "AISHA@example.com",
        "Role / Track": "Full-Stack",
        "Preferred Language": "Node.js",
        "GitHub Profile": "https://github.com/aisha",
      },
      {
        "First Name": "Aisha",
        "Last Name": "Duplicate",
        "Email Address": "aisha@example.com",
        "Preferred Language": "Python",
      },
      {
        "Full Name": "Invalid Row",
        "Email Address": "not-an-email",
      },
      {
        "Email Address": "dev.singh@example.com",
        "Preferred Language": "Python 3",
      },
    ];

    const { rows, skippedCount } = normalizeCandidateRows(records);
    expect(skippedCount).toBe(2);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      full_name: "Aisha Khan",
      email: "aisha@example.com",
      track: "Full-Stack",
      preferred_language: "javascript",
      github_url: "https://github.com/aisha",
    });
    expect(rows[1].email).toBe("dev.singh@example.com");
    expect(rows[1].preferred_language).toBe("python");
    expect(rows[1].full_name).toBe("Dev Singh");
  });
});

describe("normalizeEvaluatorRows", () => {
  it("normalizes evaluator records and skips duplicates and invalid emails", () => {
    const records = [
      { "Evaluator Name": "Dr. Meera Iyer", "Work Email": "meera@company.com" },
      { "Evaluator Name": "Meera Dup", "Work Email": "MEERA@company.com" },
      { "Evaluator Name": "Bad Row", "Work Email": "bad-email" },
      { "First Name": "Rohan", "Last Name": "Mehta", Email: "rohan@company.com" },
    ];

    const { rows, skippedCount } = normalizeEvaluatorRows(records);
    expect(skippedCount).toBe(2);
    expect(rows).toEqual([
      { full_name: "Dr. Meera Iyer", email: "meera@company.com" },
      { full_name: "Rohan Mehta", email: "rohan@company.com" },
    ]);
  });
});

describe("buildRandomBulkAssignments", () => {
  it("assigns at least k distinct random challenges and balances evaluators across candidates", () => {
    let seed = 42;
    const deterministicRng = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };

    const assignments = buildRandomBulkAssignments({
      count: 6,
      challengePoolIds: ["ch-1", "ch-2", "ch-3", "ch-4"],
      problemsPerCandidate: 2,
      evaluatorPoolIds: ["ev-1", "ev-2", "ev-3"],
      rng: deterministicRng,
    });

    expect(assignments).toHaveLength(6);

    const evalCounts: Record<string, number> = {};
    for (const a of assignments) {
      expect(a.challengeIds).toHaveLength(2);
      expect(new Set(a.challengeIds).size).toBe(2);
      expect(a.evaluatorId).toBeTruthy();
      evalCounts[a.evaluatorId!] = (evalCounts[a.evaluatorId!] || 0) + 1;
    }

    // Balanced random deck: 6 candidates across 3 evaluators => exactly 2 each
    expect(evalCounts["ev-1"]).toBe(2);
    expect(evalCounts["ev-2"]).toBe(2);
    expect(evalCounts["ev-3"]).toBe(2);
  });

  it("clamps problemsPerCandidate to available pool size and handles empty evaluator pool", () => {
    const assignments = buildRandomBulkAssignments({
      count: 3,
      challengePoolIds: ["ch-1"],
      problemsPerCandidate: 3,
      evaluatorPoolIds: [],
    });

    expect(assignments).toHaveLength(3);
    for (const a of assignments) {
      expect(a.challengeIds).toEqual(["ch-1"]);
      expect(a.evaluatorId).toBeNull();
    }
  });
});
