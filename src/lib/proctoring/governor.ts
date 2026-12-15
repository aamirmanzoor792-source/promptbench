/**
 * Adaptive Browser Inference Governor for low-end laptops (e.g., 4 GB RAM / integrated graphics).
 * Monitors rolling CV inference latency and automatically steps sampling interval
 * (600ms -> 1500ms -> 3000ms) and toggles heavy object detection so Monaco Editor stays 60 FPS.
 */
export type GovernorTier = "standard" | "balanced" | "eco";

export interface GovernorSnapshot {
  tier: GovernorTier;
  sampleIntervalMs: number;
  objectDetectorStride: number; // run phone detector every Nth face sample
  avgInferenceMs: number;
  offscreenSupported: boolean;
}

export class AdaptiveInferenceGovernor {
  private readonly baseIntervalMs: number;
  private recentDurationsMs: number[] = [];
  private tier: GovernorTier = "standard";

  constructor(baseIntervalMs = 600) {
    this.baseIntervalMs = baseIntervalMs;
  }

  public recordInference(durationMs: number): GovernorSnapshot {
    this.recentDurationsMs.push(durationMs);
    if (this.recentDurationsMs.length > 8) {
      this.recentDurationsMs.shift();
    }

    const avg =
      this.recentDurationsMs.reduce((s, d) => s + d, 0) /
      this.recentDurationsMs.length;

    if (this.recentDurationsMs.length >= 5) {
      if (avg > 55) {
        this.tier = "eco";
      } else if (avg > 35) {
        this.tier = "balanced";
      } else if (avg < 22) {
        this.tier = "standard";
      }
    }

    return this.getSnapshot();
  }

  public getSnapshot(): GovernorSnapshot {
    const avg =
      this.recentDurationsMs.length > 0
        ? this.recentDurationsMs.reduce((s, d) => s + d, 0) /
          this.recentDurationsMs.length
        : 0;

    const sampleIntervalMs =
      this.tier === "eco"
        ? 3000
        : this.tier === "balanced"
        ? 1500
        : this.baseIntervalMs;

    const objectDetectorStride =
      this.tier === "eco" ? 2 : this.tier === "balanced" ? 3 : 4;

    return {
      tier: this.tier,
      sampleIntervalMs,
      objectDetectorStride,
      avgInferenceMs: Number(avg.toFixed(1)),
      offscreenSupported: typeof OffscreenCanvas !== "undefined",
    };
  }
}
