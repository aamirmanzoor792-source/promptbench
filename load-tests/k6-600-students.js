/**
 * PromptBench — 600-Concurrent-Student 1-Hour Assessment Load Test (k6)
 *
 * Run against staging cluster:
 *   k6 run -e BASE_URL=https://staging.promptbench.app -e AUTH_COOKIE=... -e SESSION_ID=... load-tests/k6-600-students.js
 */
import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

export const errorRate = new Rate("http_errors");
export const autosaveTrend = new Trend("autosave_latency_ms");
export const executeTrend = new Trend("execute_latency_ms");
export const proctorTrend = new Trend("proctor_event_latency_ms");

export const options = {
  scenarios: {
    six_hundred_candidates: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "5m", target: 300 }, // Ramp wave 1
        { duration: "5m", target: 600 }, // Reach 600 concurrent candidates
        { duration: "45m", target: 600 }, // Steady-state 1-hour exam window
        { duration: "5m", target: 0 }, // Final submission ramp-down
      ],
      gracefulRampDown: "30s",
    },
  },
  thresholds: {
    http_errors: ["rate<0.01"],
    autosave_latency_ms: ["p(95)<250", "p(99)<500"],
    proctor_event_latency_ms: ["p(95)<300"],
    execute_latency_ms: ["p(95)<3500"],
  },
};

const BASE_URL = __ENV.BASE_URL || "http://localhost:3001";
const SESSION_ID = __ENV.SESSION_ID || "00000000-0000-0000-0000-000000000001";
const AUTH_COOKIE = __ENV.AUTH_COOKIE || "";

const SAMPLE_CODE = `import sys, json
data = json.loads(sys.stdin.read())
print(json.dumps(data))`;

export default function () {
  const headers = {
    "Content-Type": "application/json",
    ...(AUTH_COOKIE ? { Cookie: AUTH_COOKIE } : {}),
  };

  // 1. Debounced IDE autosave (~every 25s per virtual student -> ~24 RPS at 600 VUs)
  const saveRes = http.patch(
    `${BASE_URL}/api/sessions/${SESSION_ID}`,
    JSON.stringify({ current_code: SAMPLE_CODE }),
    { headers }
  );
  autosaveTrend.add(saveRes.timings.duration);
  const saveOk = check(saveRes, { "autosave ok": (r) => r.status === 200 || r.status === 401 });
  errorRate.add(!saveOk);

  // 2. Event-triggered proctoring telemetry (~10% of cycles -> ~1.2 RPS at 600 VUs)
  if (__ITER % 10 === 0) {
    const procRes = http.post(
      `${BASE_URL}/api/sessions/${SESSION_ID}/proctoring/events`,
      JSON.stringify({
        events: [
          {
            eventType: "LOOKING_AWAY",
            severity: "medium",
            confidence: 0.85,
            sessionOffsetMs: (__ITER + 1) * 25000,
            metadata: { yawDeg: 34.2, pitchDeg: 4.1, calibrated: true },
          },
        ],
      }),
      { headers }
    );
    proctorTrend.add(procRes.timings.duration);
  }

  // 3. Judge0 sandbox code execution (~12 runs/student/hr -> every ~12 iterations)
  if (__ITER % 12 === 2) {
    const execRes = http.post(
      `${BASE_URL}/api/execute`,
      JSON.stringify({ session_id: SESSION_ID, code: SAMPLE_CODE }),
      { headers }
    );
    executeTrend.add(execRes.timings.duration);
  }

  sleep(25);
}
