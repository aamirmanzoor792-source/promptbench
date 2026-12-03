import {
  DEFAULT_DETECTOR_CONFIG,
  type DetectorConfig,
  type FrameAnalysisInput,
  type HeadPoseAngles,
  type ProctoringEventType,
  type ProctoringFlagEvent,
} from "./types";

/**
 * Extracts approximate yaw, pitch, and roll (in degrees) from a 4x4 column-major
 * facial transformation matrix returned by MediaPipe FaceLandmarker.
 */
export function extractHeadPoseFromMatrix(matrix: Float32Array | number[]): HeadPoseAngles | null {
  if (matrix.length < 16) return null;

  // MediaPipe returns a 4x4 row-major matrix in JS (`Matrix.data`).
  const r00 = matrix[0];
  const r01 = matrix[1];
  const r02 = matrix[2];
  const r10 = matrix[4];
  const r11 = matrix[5];
  const r12 = matrix[6];
  const r20 = matrix[8];
  const r21 = matrix[9];
  const r22 = matrix[10];

  const sy = Math.sqrt(r00 * r00 + r10 * r10);
  const singular = sy < 1e-6;

  let pitchRad: number;
  let yawRad: number;
  let rollRad: number;

  if (!singular) {
    pitchRad = Math.atan2(r21, r22);
    yawRad = Math.atan2(-r20, sy);
    rollRad = Math.atan2(r10, r00);
  } else {
    pitchRad = Math.atan2(-r12, r11);
    yawRad = Math.atan2(-r20, sy);
    rollRad = 0;
  }

  const radToDeg = 180 / Math.PI;
  return {
    yawDeg: Number((yawRad * radToDeg).toFixed(1)),
    pitchDeg: Number((pitchRad * radToDeg).toFixed(1)),
    rollDeg: Number((rollRad * radToDeg).toFixed(1)),
  };
}

/**
 * Stateful, debounced movement anomaly detector.
 * Tracks sustained anomalies over time and enforces per-event cooldowns to avoid spam.
 */
export class MovementAnomalyDetector {
  private readonly config: DetectorConfig;
  private readonly startedAtMs: number;
  private conditionStart = new Map<ProctoringEventType, number>();
  private lastEmitted = new Map<ProctoringEventType, number>();
  private lastNosePoint: { x: number; y: number } | null = null;

  constructor(startedAtMs: number, config: Partial<DetectorConfig> = {}) {
    this.startedAtMs = startedAtMs;
    this.config = { ...DEFAULT_DETECTOR_CONFIG, ...config };
  }

  public evaluate(input: FrameAnalysisInput): ProctoringFlagEvent[] {
    const events: ProctoringFlagEvent[] = [];
    const { timestampMs, faceCount, headPose, nosePoint, frameBrightness } = input;
    const offsetMs = Math.max(0, Math.round(timestampMs - this.startedAtMs));

    // 1. Camera blocked / covered
    const isBlocked = frameBrightness < this.config.darkFrameThreshold;
    this.checkSustained(
      "CAMERA_BLOCKED",
      isBlocked,
      this.config.cameraBlockedDurationMs,
      timestampMs,
      () =>
        events.push({
          eventType: "CAMERA_BLOCKED",
          severity: "high",
          confidence: 0.95,
          sessionOffsetMs: offsetMs,
          metadata: { brightness: Number(frameBrightness.toFixed(1)) },
        })
    );

    // 2. No face detected (skip if camera is already flagged as blocked)
    const isFaceMissing = !isBlocked && faceCount === 0;
    this.checkSustained(
      "FACE_MISSING",
      isFaceMissing,
      this.config.faceMissingDurationMs,
      timestampMs,
      () =>
        events.push({
          eventType: "FACE_MISSING",
          severity: "high",
          confidence: 0.9,
          sessionOffsetMs: offsetMs,
          metadata: { durationMs: timestampMs - (this.conditionStart.get("FACE_MISSING") ?? timestampMs) },
        })
    );

    // 3. Multiple faces in frame
    const hasMultipleFaces = faceCount > 1;
    this.checkSustained(
      "MULTIPLE_FACES",
      hasMultipleFaces,
      this.config.multipleFacesDurationMs,
      timestampMs,
      () =>
        events.push({
          eventType: "MULTIPLE_FACES",
          severity: "high",
          confidence: 0.92,
          sessionOffsetMs: offsetMs,
          metadata: { faceCount },
        })
    );

    // 4. Looking away (sustained head yaw/pitch beyond threshold)
    const isLookingAway =
      faceCount === 1 &&
      headPose !== null &&
      (Math.abs(headPose.yawDeg) > this.config.maxYawDeg ||
        Math.abs(headPose.pitchDeg) > this.config.maxPitchDeg);

    this.checkSustained(
      "LOOKING_AWAY",
      isLookingAway,
      this.config.lookingAwayDurationMs,
      timestampMs,
      () =>
        events.push({
          eventType: "LOOKING_AWAY",
          severity: "medium",
          confidence: 0.85,
          sessionOffsetMs: offsetMs,
          metadata: {
            yawDeg: headPose?.yawDeg ?? 0,
            pitchDeg: headPose?.pitchDeg ?? 0,
            rollDeg: headPose?.rollDeg ?? 0,
          },
        })
    );

    // 5. Sudden rapid movement (large nose-tip jump between consecutive samples)
    if (faceCount === 1 && nosePoint && this.lastNosePoint) {
      const dx = nosePoint.x - this.lastNosePoint.x;
      const dy = nosePoint.y - this.lastNosePoint.y;
      const dist = Math.hypot(dx, dy);

      if (dist >= this.config.rapidMovementDelta && this.canEmit("RAPID_MOVEMENT", timestampMs)) {
        this.lastEmitted.set("RAPID_MOVEMENT", timestampMs);
        events.push({
          eventType: "RAPID_MOVEMENT",
          severity: "low",
          confidence: Math.min(0.99, Number((dist / this.config.rapidMovementDelta) * 0.75)),
          sessionOffsetMs: offsetMs,
          metadata: { displacement: Number(dist.toFixed(3)) },
        });
      }
    }

    this.lastNosePoint = faceCount === 1 ? nosePoint : null;
    return events;
  }

  private checkSustained(
    type: ProctoringEventType,
    active: boolean,
    requiredDurationMs: number,
    nowMs: number,
    onTrigger: () => void
  ) {
    if (!active) {
      this.conditionStart.delete(type);
      return;
    }

    const start = this.conditionStart.get(type);
    if (start === undefined) {
      this.conditionStart.set(type, nowMs);
      return;
    }

    if (nowMs - start >= requiredDurationMs && this.canEmit(type, nowMs)) {
      this.lastEmitted.set(type, nowMs);
      onTrigger();
    }
  }

  private canEmit(type: ProctoringEventType, nowMs: number): boolean {
    const last = this.lastEmitted.get(type);
    if (last === undefined) return true;
    return nowMs - last >= this.config.cooldownMs;
  }
}
