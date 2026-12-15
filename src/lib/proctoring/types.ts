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
  faceMissingDurationMs: 4000,
  multipleFacesDurationMs: 2000,
  lookingAwayDurationMs: 3000,
  lookingDownDurationMs: 4500,
  cameraBlockedDurationMs: 3000,
  mobilePhoneDurationMs: 1500,
  maxYawDeg: 30,
  maxPitchUpDeg: 25,
  maxPitchDownDeg: 28,
  minPhoneConfidence: 0.6,
  minIdentitySimilarity: 0.68,
  rapidMovementDelta: 0.18,
  darkFrameThreshold: 18,
  cooldownMs: 12000,
  poseBaseline: null,
};
