import {
  DEFAULT_DETECTOR_CONFIG,
  type DetectorConfig,
  type FrameAnalysisInput,
  type HeadPoseAngles,
  type ProctoringEventType,
  type ProctoringFlagEvent,
} from "./types";

/**
 * Extracts approximate yaw, pitch, and roll (in degrees) from a 4x4
 * facial transformation matrix returned by MediaPipe FaceLandmarker (solvePnP).
 */
export function extractHeadPoseFromMatrix(
  matrix: Float32Array | number[]
): HeadPoseAngles | null {
  if (matrix.length < 16) return null;

  const r00 = matrix[0];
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
 * Computes a neutral head-pose baseline from calibration frames to compensate
 * for top-mounted vs. bottom-bezel webcams and varied seating angles.
 */
export function computeNeutralPoseBaseline(
  samples: HeadPoseAngles[]
): HeadPoseAngles | null {
  if (samples.length === 0) return null;
  const sum = samples.reduce(
    (acc, s) => ({
      yawDeg: acc.yawDeg + s.yawDeg,
      pitchDeg: acc.pitchDeg + s.pitchDeg,
      rollDeg: acc.rollDeg + s.rollDeg,
    }),
    { yawDeg: 0, pitchDeg: 0, rollDeg: 0 }
  );
  return {
    yawDeg: Number((sum.yawDeg / samples.length).toFixed(1)),
    pitchDeg: Number((sum.pitchDeg / samples.length).toFixed(1)),
    rollDeg: Number((sum.rollDeg / samples.length).toFixed(1)),
  };
}

/**
 * Normalizes live head pose relative to the candidate's calibrated neutral baseline.
 */
export function applyPoseCalibration(
  pose: HeadPoseAngles,
  baseline: HeadPoseAngles | null
): HeadPoseAngles {
  if (!baseline) return pose;
  return {
    yawDeg: Number((pose.yawDeg - baseline.yawDeg).toFixed(1)),
    pitchDeg: Number((pose.pitchDeg - baseline.pitchDeg).toFixed(1)),
    rollDeg: Number((pose.rollDeg - baseline.rollDeg).toFixed(1)),
  };
}

/**
 * Stateful, debounced movement & object anomaly detector.
 * Tracks sustained anomalies over time and enforces per-event cooldowns to avoid false positives.
 */
export class MovementAnomalyDetector {
  private config: DetectorConfig;
  private readonly startedAtMs: number;
  private conditionStart = new Map<ProctoringEventType, number>();
  private lastEmitted = new Map<ProctoringEventType, number>();
  private clearedSinceLastEmit = new Set<ProctoringEventType>();
  private lastNosePoint: { x: number; y: number } | null = null;
  private consecutiveIdentityMismatches = 0;

  constructor(startedAtMs: number, config: Partial<DetectorConfig> = {}) {
    this.startedAtMs = startedAtMs;
    this.config = { ...DEFAULT_DETECTOR_CONFIG, ...config };
  }

  public setPoseBaseline(baseline: HeadPoseAngles | null) {
    this.config = { ...this.config, poseBaseline: baseline };
  }

  public evaluate(input: FrameAnalysisInput): ProctoringFlagEvent[] {
    const events: ProctoringFlagEvent[] = [];
    const {
      timestampMs,
      faceCount,
      headPose,
      nosePoint,
      frameBrightness,
      phoneConfidence = 0,
      identitySimilarity,
    } = input;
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
          metadata: {
            durationMs:
              timestampMs - (this.conditionStart.get("FACE_MISSING") ?? timestampMs),
          },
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

    // 4. Mobile phone detected via EfficientDet-Lite0 / ObjectDetector
    const hasPhone = phoneConfidence >= this.config.minPhoneConfidence;
    this.checkSustained(
      "MOBILE_PHONE_DETECTED",
      hasPhone,
      this.config.mobilePhoneDurationMs,
      timestampMs,
      () =>
        events.push({
          eventType: "MOBILE_PHONE_DETECTED",
          severity: "high",
          confidence: Number(phoneConfidence.toFixed(2)),
          sessionOffsetMs: offsetMs,
          metadata: { label: "cell phone", score: Number(phoneConfidence.toFixed(2)) },
        })
    );

    // 5. Looking away (calibrated 3D pose with asymmetric downward typing tolerance)
    const calibratedPose = headPose
      ? applyPoseCalibration(headPose, this.config.poseBaseline)
      : null;

    const isYawOrUpAway =
      faceCount === 1 &&
      calibratedPose !== null &&
      (Math.abs(calibratedPose.yawDeg) > this.config.maxYawDeg ||
        calibratedPose.pitchDeg > this.config.maxPitchUpDeg);

    const isLookingDownSustained =
      faceCount === 1 &&
      calibratedPose !== null &&
      calibratedPose.pitchDeg < -this.config.maxPitchDownDeg;

    this.checkSustained(
      "LOOKING_AWAY",
      isYawOrUpAway || isLookingDownSustained,
      isYawOrUpAway
        ? this.config.lookingAwayDurationMs
        : this.config.lookingDownDurationMs,
      timestampMs,
      () =>
        events.push({
          eventType: "LOOKING_AWAY",
          severity: "medium",
          confidence: 0.85,
          sessionOffsetMs: offsetMs,
          metadata: {
            yawDeg: calibratedPose?.yawDeg ?? 0,
            pitchDeg: calibratedPose?.pitchDeg ?? 0,
            rollDeg: calibratedPose?.rollDeg ?? 0,
            calibrated: Boolean(this.config.poseBaseline),
          },
        })
    );

    // 6. Periodic / post-recovery biometric identity mismatch (requires 2 consecutive low matches)
    if (typeof identitySimilarity === "number") {
      if (identitySimilarity < this.config.minIdentitySimilarity) {
        this.consecutiveIdentityMismatches += 1;
        if (
          this.consecutiveIdentityMismatches >= 2 &&
          this.canEmit("IDENTITY_MISMATCH", timestampMs)
        ) {
          this.lastEmitted.set("IDENTITY_MISMATCH", timestampMs);
          events.push({
            eventType: "IDENTITY_MISMATCH",
            severity: "high",
            confidence: Number((1 - identitySimilarity).toFixed(2)),
            sessionOffsetMs: offsetMs,
            metadata: {
              cosineSimilarity: Number(identitySimilarity.toFixed(3)),
              threshold: this.config.minIdentitySimilarity,
            },
          });
        }
      } else {
        this.consecutiveIdentityMismatches = 0;
      }
    }

    // 7. Sudden rapid movement (large nose-tip jump between consecutive samples)
    if (faceCount === 1 && nosePoint && this.lastNosePoint) {
      const dx = nosePoint.x - this.lastNosePoint.x;
      const dy = nosePoint.y - this.lastNosePoint.y;
      const dist = Math.hypot(dx, dy);

      if (
        dist >= this.config.rapidMovementDelta &&
        this.canEmit("RAPID_MOVEMENT", timestampMs)
      ) {
        this.lastEmitted.set("RAPID_MOVEMENT", timestampMs);
        events.push({
          eventType: "RAPID_MOVEMENT",
          severity: "low",
          confidence: Math.min(
            0.99,
            Number((dist / this.config.rapidMovementDelta) * 0.75)
          ),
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
      if (this.lastEmitted.has(type)) {
        this.clearedSinceLastEmit.add(type);
      }
      this.conditionStart.delete(type);
      return;
    }

    let start = this.conditionStart.get(type);
    if (start === undefined) {
      this.conditionStart.set(type, nowMs);
      start = nowMs;
      if (requiredDurationMs > 0) {
        return;
      }
    }

    if (nowMs - start >= requiredDurationMs && this.canEmit(type, nowMs)) {
      this.lastEmitted.set(type, nowMs);
      this.clearedSinceLastEmit.delete(type);
      onTrigger();
    }
  }

  private canEmit(type: ProctoringEventType, nowMs: number): boolean {
    const last = this.lastEmitted.get(type);
    if (last === undefined) return true;
    const effectiveCooldown = this.clearedSinceLastEmit.has(type)
      ? Math.min(this.config.cooldownMs, 1200)
      : this.config.cooldownMs;
    return nowMs - last >= effectiveCooldown;
  }
}
