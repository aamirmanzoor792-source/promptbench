import { executeTestCases, type ExecutionBatchResult } from "./executor";
import type { SupportedLanguage, TestCase } from "@/types/assessment";

export interface QueuedExecutionResult extends ExecutionBatchResult {
  jobId: string;
  queueWaitMs: number;
  attempts: number;
  queueDepthAtEnqueue: number;
  activeWorkers: number;
  queueDriver: "redis_distributed" | "local_bounded_fifo";
}

interface QueueJob {
  id: string;
  enqueuedAt: number;
  queueDepthAtEnqueue: number;
  code: string;
  language: SupportedLanguage;
  testCases: TestCase[];
  resolve: (value: QueuedExecutionResult) => void;
  reject: (reason?: unknown) => void;
}

/**
 * Optional Upstash Redis REST coordinator for distributed multi-node concurrency tracking
 * (e.g., 4-6 Next.js nodes dispatching to 24 Judge0 Isolate workers).
 */
async function acquireDistributedSlot(
  jobId: string,
  maxGlobalSlots: number
): Promise<{ driver: "redis_distributed" | "local_bounded_fifo"; release: () => Promise<void> }> {
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!redisUrl || !redisToken) {
    return { driver: "local_bounded_fifo", release: async () => {} };
  }

  const base = redisUrl.replace(/\/$/, "");
  const headers = { Authorization: `Bearer ${redisToken}` };
  const key = "promptbench:exec:active_workers";

  try {
    // Poll briefly if global cluster concurrency exceeds maxGlobalSlots
    for (let waitAttempt = 0; waitAttempt < 12; waitAttempt++) {
      const res = await fetch(`${base}/incr/${encodeURIComponent(key)}`, {
        method: "POST",
        headers,
      });
      if (!res.ok) break;
      const data = (await res.json()) as { result?: number };
      const current = Number(data.result || 1);
      if (current === 1) {
        void fetch(`${base}/expire/${encodeURIComponent(key)}/60`, {
          method: "POST",
          headers,
        }).catch(() => {});
      }
      if (current <= maxGlobalSlots) {
        void fetch(
          `${base}/lpush/promptbench:exec:audit/${encodeURIComponent(
            JSON.stringify({ jobId, ts: Date.now() })
          )}`,
          { method: "POST", headers }
        ).catch(() => {});
        return {
          driver: "redis_distributed",
          release: async () => {
            await fetch(`${base}/decr/${encodeURIComponent(key)}`, {
              method: "POST",
              headers,
            }).catch(() => {});
          },
        };
      }
      // Over cluster slot cap: decrement and back off 250ms
      await fetch(`${base}/decr/${encodeURIComponent(key)}`, {
        method: "POST",
        headers,
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 250));
    }
  } catch {
    // Fall back gracefully to local bounded FIFO queue
  }

  return { driver: "local_bounded_fifo", release: async () => {} };
}

class BoundedExecutionQueue {
  private readonly maxConcurrency: number;
  private activeCount = 0;
  private totalProcessed = 0;
  private queue: QueueJob[] = [];

  constructor(maxConcurrency?: number) {
    const envCap = Number(process.env.EXECUTION_MAX_CONCURRENCY || 0);
    const hasRedis = Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim());
    this.maxConcurrency =
      maxConcurrency || (envCap > 0 ? envCap : hasRedis ? 24 : 3);
  }

  public getStats() {
    return {
      maxConcurrency: this.maxConcurrency,
      activeWorkers: this.activeCount,
      pendingJobs: this.queue.length,
      totalProcessed: this.totalProcessed,
      distributedRedisConfigured: Boolean(
        process.env.UPSTASH_REDIS_REST_URL?.trim()
      ),
    };
  }

  public enqueue(params: {
    code: string;
    language: SupportedLanguage;
    testCases: TestCase[];
  }): Promise<QueuedExecutionResult> {
    const jobId = `job_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 7)}`;

    return new Promise<QueuedExecutionResult>((resolve, reject) => {
      this.queue.push({
        id: jobId,
        enqueuedAt: Date.now(),
        queueDepthAtEnqueue: this.queue.length + this.activeCount,
        code: params.code,
        language: params.language,
        testCases: params.testCases,
        resolve,
        reject,
      });
      this.drain();
    });
  }

  private drain() {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.activeCount++;
      this.runJob(job).finally(() => {
        this.activeCount--;
        this.totalProcessed++;
        this.drain();
      });
    }
  }

  private async runJob(job: QueueJob) {
    const queueWaitMs = Date.now() - job.enqueuedAt;
    let attempts = 0;
    let lastError: unknown = null;

    const slot = await acquireDistributedSlot(job.id, this.maxConcurrency);
    try {
      // Automatic recovery: up to 2 attempts with short backoff on transient execution failure
      for (let i = 0; i < 2; i++) {
        attempts++;
        try {
          const result = await executeTestCases(
            job.code,
            job.language,
            job.testCases
          );
          job.resolve({
            ...result,
            jobId: job.id,
            queueWaitMs,
            attempts,
            queueDepthAtEnqueue: job.queueDepthAtEnqueue,
            activeWorkers: this.activeCount,
            queueDriver: slot.driver,
          });
          return;
        } catch (err) {
          lastError = err;
          if (i === 0) {
            await new Promise((r) => setTimeout(r, 300));
          }
        }
      }
    } finally {
      await slot.release();
    }

    job.reject(lastError);
  }
}

// Singleton queue across server module invocations
const globalForQueue = globalThis as unknown as {
  __promptBenchExecQueue?: BoundedExecutionQueue;
};

export const executionQueue =
  globalForQueue.__promptBenchExecQueue ??
  (globalForQueue.__promptBenchExecQueue = new BoundedExecutionQueue());
