import { describe, it, expect } from "vitest";
import { injectControlledBug } from "@/lib/engines/bug-injector";
import {
  DEMO_CANDIDATE_EMAIL,
  isDemoCandidateEmail,
  isPrefilledDemoChallenge,
} from "@/lib/demo-candidate";
import type { BugInjectionRule, TestCase } from "@/types/assessment";

const debugTest: TestCase = {
  id: "tc-debug-1",
  challenge_id: "ch-1",
  name: "Exact Threshold Boundary",
  input: '{"val": 5, "threshold": 5}',
  expected_output: "true",
  visibility: "debug",
  weight: 2,
  sort_order: 1,
};

const rule: BugInjectionRule = {
  language: "javascript",
  title: "Strict Boundary Off-by-One",
  description: "Mutates >= to > so exact threshold equality fails.",
  hint: "Check boundary comparison operators.",
  mutations: [{ pattern: ">=", replacement: ">", flags: "g" }],
  fallback_bug_instruction: "Change >= to > in threshold check.",
};

describe("Controlled Bug Injection Engine", () => {
  it("injects a surgical deterministic bug directly into the candidate's submitted code", async () => {
    const candidateWorkingCode = `
const fs = require("fs");
function myCustomCandidateCheck(data) {
  return data.val >= data.threshold;
}
const input = JSON.parse(fs.readFileSync(0, "utf8"));
console.log(JSON.stringify(myCustomCandidateCheck(input)));
    `.trim();

    const result = await injectControlledBug({
      workingCode: candidateWorkingCode,
      language: "javascript",
      rule,
      testCases: [debugTest],
    });

    // Must preserve the candidate's exact custom function name & structure
    expect(result.mutatedCode).toContain("myCustomCandidateCheck");
    expect(result.mutatedCode).not.toBe(candidateWorkingCode);
    expect(result.mutatedCode).toContain("data.val > data.threshold");
    expect(result.method).toBe("deterministic_rule");
    expect(result.verifiedFailingTest).toBe("Exact Threshold Boundary");
  });

  it("rotates through distinct verified bugs across consecutive demo attempts", async () => {
    const rateLimiterJs = `
const fs = require("fs");
function evaluateRequests(limit, windowSec, requests) {
  const windows = new Map();
  const res = [];
  for (const req of requests) {
    if (!windows.has(req.client)) windows.set(req.client, []);
    const q = windows.get(req.client);
    while (q.length > 0 && q[0] <= req.t - windowSec) q.shift();
    if (q.length < limit) {
      q.push(req.t);
      res.push(true);
    } else {
      res.push(false);
    }
  }
  return res;
}
const payload = JSON.parse(fs.readFileSync(0, "utf8"));
console.log(JSON.stringify(evaluateRequests(payload.limit, payload.window_sec, payload.requests)));
    `.trim();

    const rateLimiterTests: TestCase[] = [
      {
        id: "t1",
        challenge_id: "ch-rl",
        name: "Basic burst throttle",
        input: '{"limit":2,"window_sec":10,"requests":[{"client":"a","t":1},{"client":"a","t":4},{"client":"a","t":8}]}',
        expected_output: "[true,true,false]",
        visibility: "public",
        weight: 1,
        sort_order: 1,
      },
      {
        id: "t2",
        challenge_id: "ch-rl",
        name: "Independent per-client buckets",
        input: '{"limit":1,"window_sec":5,"requests":[{"client":"a","t":1},{"client":"b","t":2},{"client":"a","t":3}]}',
        expected_output: "[true,true,false]",
        visibility: "public",
        weight: 1,
        sort_order: 2,
      },
      {
        id: "t3",
        challenge_id: "ch-rl",
        name: "Exact window_sec boundary eviction",
        input: '{"limit":1,"window_sec":10,"requests":[{"client":"a","t":5},{"client":"a","t":15}]}',
        expected_output: "[true,true]",
        visibility: "debug",
        weight: 2,
        sort_order: 3,
      },
      {
        id: "t4",
        challenge_id: "ch-rl",
        name: "Bulk burst expiry after idle gap",
        input: '{"limit":2,"window_sec":10,"requests":[{"client":"a","t":0},{"client":"a","t":1},{"client":"a","t":20},{"client":"a","t":21}]}',
        expected_output: "[true,true,true,true]",
        visibility: "debug",
        weight: 2,
        sort_order: 4,
      },
    ];

    const multiRule: BugInjectionRule = {
      language: "javascript",
      title: "Window Boundary Off-by-One Eviction Bug",
      description: "Boundary eviction bug",
      hint: "Check boundary operator",
      fallback_bug_instruction: "Break window eviction",
      mutations: [
        {
          pattern: "<=",
          replacement: "<",
          flags: "",
          title: "Window Boundary Off-by-One Eviction Bug",
          description: "Boundary eviction bug",
          hint: "Check <= vs <",
        },
        {
          pattern: "q\\.length\\s*<\\s*limit",
          replacement: "q.length <= limit",
          flags: "",
          title: "Quota Capacity Off-by-One Bug",
          description: "Allows limit + 1 requests",
          hint: "Check q.length < limit",
        },
        {
          pattern: "q\\.length\\s*<\\s*limit",
          replacement: "q.length + 1 < limit",
          flags: "",
          title: "Quota Capacity Under-Allocation Bug",
          description: "Throttles one request too early",
          hint: "Check q.length < limit",
        },
        {
          pattern: "req\\.t\\s*-\\s*windowSec",
          replacement: "req.t - windowSec - 1",
          flags: "",
          title: "Sliding Window Cutoff Drift Bug",
          description: "Subtracts extra second",
          hint: "Check window cutoff arithmetic",
        },
        {
          pattern: "req\\.client",
          replacement: '"__global__"',
          flags: "g",
          title: "Cross-Client Shared Rate Bucket Bug",
          description: "Shares one bucket across all clients",
          hint: "Check map key",
        },
      ],
    };

    const seenTitles: string[] = [];
    const seenCode = new Set<string>();

    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await injectControlledBug({
        workingCode: rateLimiterJs,
        language: "javascript",
        rule: multiRule,
        testCases: rateLimiterTests,
        variantSeed: attempt,
        avoidBugTitles: seenTitles.slice(-4),
      });

      expect(res.method).toBe("deterministic_rule");
      expect(res.verifiedFailingTest).toBeTruthy();
      expect(seenTitles).not.toContain(res.bugTitle);
      expect(seenCode.has(res.mutatedCode)).toBe(false);

      seenTitles.push(res.bugTitle);
      seenCode.add(res.mutatedCode);
    }

    expect(new Set(seenTitles).size).toBe(5);
  });

  it("scopes demo candidate privileges strictly to candidate@promptbench.ai", () => {
    expect(isDemoCandidateEmail(DEMO_CANDIDATE_EMAIL)).toBe(true);
    expect(isDemoCandidateEmail("  CANDIDATE@PROMPTBENCH.AI ")).toBe(true);
    expect(isDemoCandidateEmail("real.user@example.com")).toBe(false);
    expect(isDemoCandidateEmail("admin@promptbench.ai")).toBe(false);
    expect(isDemoCandidateEmail(null)).toBe(false);
    expect(isPrefilledDemoChallenge("sliding-window-api-rate-limiter")).toBe(true);
    expect(isPrefilledDemoChallenge("log-anomaly-spike-aggregator")).toBe(false);
  });
});
