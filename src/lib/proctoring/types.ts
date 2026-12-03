export type ProctoringEventType =
  | "FACE_MISSING"
  | "MULTIPLE_FACES"
  | "LOOKING_AWAY"
  | "RAPID_MOVEMENT"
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
}

export interface DetectorConfig {
  faceMissingDurationMs: number;
  multipleFacesDurationMs: number;
  lookingAwayDurationMs: number;
  cameraBlockedDurationMs: number;
  maxYawDeg: number;
  maxPitchDeg: number;
  rapidMovementDelta: number; // normalized [0..1] nose displacement between samples
  darkFrameThreshold: number; // 0..255
  cooldownMs: number;
}

export const DEFAULT_DETECTOR_CONFIG: DetectorConfig = {
  faceMissingDurationMs: 4000,
  multipleFacesDurationMs: 2000,
  lookingAwayDurationMs: 3000,
  cameraBlockedDurationMs: 3000,
  maxYawDeg: 30,
  maxPitchDeg: 25,
  rapidMovementDelta: 0.18,
  darkFrameThreshold: 18,
  cooldownMs: 12000,
};
