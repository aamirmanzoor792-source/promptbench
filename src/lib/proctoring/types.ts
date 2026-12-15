export type ProctoringEventType =
  | "FACE_MISSING"
  | "MULTIPLE_FACES"
  | "LOOKING_AWAY"
  | "RAPID_MOVEMENT"
  | "MOBILE_PHONE_DETECTED"
  | "IDENTITY_MISMATCH"
  | "CAMERA_BLOCKED"
  | "CAMERA_DISCONNECTED"
  | "CAMERA_PERMISSION_DENIED"
  | "MIC_DISCONNECTED"
  | "MIC_PERMISSION_DENIED"
  | "LOUD_AUDIO_DETECTED";

export type ProctoringSeverity = "low" | "medium" | "high";

export interface ProctoringFlagEvent {
  eventType: ProctoringEventType;
  severity: ProctoringSeverity;
  confidence: number;
  sessionOffsetMs: number;
  snapshotPath?: string;
  metadata: Record<string, unknown>;
}

export interface ProctoringLogItem extends ProctoringFlagEvent {
  id: string;
  createdAt: string;
}

export interface HeadPoseAngles {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

export interface FrameAnalysisInput {
  timestampMs: number;
  faceCount: number;
  headPose: HeadPoseAngles | null;
  nosePoint: { x: number; y: number } | null;
  frameBrightness: number; // 0..255 average luminance
  phoneConfidence?: number; // 0..1 from ObjectDetector ("cell phone")
  identitySimilarity?: number | null; // 0..1 cosine similarity vs baseline
}

export interface DetectorConfig {
  faceMissingDurationMs: number;
  multipleFacesDurationMs: number;
  lookingAwayDurationMs: number;
  lookingDownDurationMs: number;
  cameraBlockedDurationMs: number;
  mobilePhoneDurationMs: number;
  maxYawDeg: number;
  maxPitchUpDeg: number;
  maxPitchDownDeg: number;
  minPhoneConfidence: number;
  minIdentitySimilarity: number;
  rapidMovementDelta: number; // normalized [0..1] nose displacement between samples
  darkFrameThreshold: number; // 0..255
  cooldownMs: number;
  poseBaseline: HeadPoseAngles | null;
}

export const DEFAULT_DETECTOR_CONFIG: DetectorConfig = {
  faceMissingDurationMs: 350,
  multipleFacesDurationMs: 0,
  lookingAwayDurationMs: 400,
  lookingDownDurationMs: 700,
  cameraBlockedDurationMs: 200,
  mobilePhoneDurationMs: 0,
  maxYawDeg: 24,
  maxPitchUpDeg: 20,
  maxPitchDownDeg: 23,
  minPhoneConfidence: 0.28,
  minIdentitySimilarity: 0.68,
  rapidMovementDelta: 0.14,
  darkFrameThreshold: 20,
  cooldownMs: 3000,
  poseBaseline: null,
};
