import { describe, it, expect } from "vitest";
import {
  applyPoseCalibration,
  computeNeutralPoseBaseline,
  MovementAnomalyDetector,
} from "@/lib/proctoring/detector";
import {
  computeEyeAspectRatio,
  cosineSimilarity,
  encryptEmbeddingAES256GCM,
  extractNormalizedFaceDescriptor,
  type Point3D,
} from "@/lib/proctoring/identity";
import { AdaptiveInferenceGovernor } from "@/lib/proctoring/governor";
import { createR2PresignedUrl } from "@/lib/storage/r2-presign";
import { validateSafeExamBrowserHeaders } from "@/lib/security/seb";

function makeMockLandmarks(earOpen = true): Point3D[] {
  const pts: Point3D[] = Array.from({ length: 478 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
  }));
  pts[1] = { x: 0.5, y: 0.52, z: -0.05 };
  pts[10] = { x: 0.5, y: 0.25, z: 0 };
  pts[152] = { x: 0.5, y: 0.82, z: 0 };
  pts[33] = { x: 0.36, y: 0.42, z: 0 };
  pts[263] = { x: 0.64, y: 0.42, z: 0 };
  pts[133] = { x: 0.44, y: 0.42, z: 0 };
  pts[362] = { x: 0.56, y: 0.42, z: 0 };
  pts[61] = { x: 0.43, y: 0.68, z: 0 };
  pts[291] = { x: 0.57, y: 0.68, z: 0 };
  pts[234] = { x: 0.30, y: 0.52, z: 0.04 };
  pts[454] = { x: 0.70, y: 0.52, z: 0.04 };

  // Eye contour points for EAR test
  const aperture = earOpen ? 0.025 : 0.004;
  pts[160] = { x: 0.39, y: 0.42 - aperture };
  pts[158] = { x: 0.42, y: 0.42 - aperture };
  pts[153] = { x: 0.42, y: 0.42 + aperture };
  pts[144] = { x: 0.39, y: 0.42 + aperture };

  pts[385] = { x: 0.58, y: 0.42 - aperture };
  pts[387] = { x: 0.61, y: 0.42 - aperture };
  pts[373] = { x: 0.61, y: 0.42 + aperture };
  pts[380] = { x: 0.58, y: 0.42 + aperture };
  return pts;
}

describe("Proctoring v2, Identity, Governor, R2 & Security Hardening", () => {
  it("calibrates neutral camera angle and prevents false LOOKING_AWAY when webcam is off-center", () => {
    const baseline = computeNeutralPoseBaseline([
      { yawDeg: 18, pitchDeg: -8, rollDeg: 1 },
      { yawDeg: 20, pitchDeg: -10, rollDeg: 1 },
    ]);
    expect(baseline).toEqual({ yawDeg: 19, pitchDeg: -9, rollDeg: 1 });

    const adjusted = applyPoseCalibration(
      { yawDeg: 22, pitchDeg: -11, rollDeg: 1 },
      baseline
    );
    expect(adjusted.yawDeg).toBe(3);

    const detector = new MovementAnomalyDetector(0, {
      lookingAwayDurationMs: 2000,
      poseBaseline: baseline,
    });
    // Raw yaw=22 would still be fine, raw yaw=35 with baseline=19 is only +16° delta -> NOT flagged
    expect(
      detector.evaluate({
        timestampMs: 1000,
        faceCount: 1,
        headPose: { yawDeg: 35, pitchDeg: -9, rollDeg: 0 },
        nosePoint: { x: 0.5, y: 0.5 },
        frameBrightness: 120,
      })
    ).toHaveLength(0);
    expect(
      detector.evaluate({
        timestampMs: 4000,
        faceCount: 1,
        headPose: { yawDeg: 35, pitchDeg: -9, rollDeg: 0 },
        nosePoint: { x: 0.5, y: 0.5 },
        frameBrightness: 120,
      })
    ).toHaveLength(0);
  });

  it("flags MOBILE_PHONE_DETECTED after sustained phone detection", () => {
    const detector = new MovementAnomalyDetector(0, {
      mobilePhoneDurationMs: 1200,
      minPhoneConfidence: 0.6,
    });

    expect(
      detector.evaluate({
        timestampMs: 1000,
        faceCount: 1,
        headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        nosePoint: { x: 0.5, y: 0.5 },
        frameBrightness: 120,
        phoneConfidence: 0.82,
      })
    ).toHaveLength(0);

    const flagged = detector.evaluate({
      timestampMs: 2400,
      faceCount: 1,
      headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
      nosePoint: { x: 0.5, y: 0.5 },
      frameBrightness: 120,
      phoneConfidence: 0.85,
    });
    expect(flagged.some((e) => e.eventType === "MOBILE_PHONE_DETECTED")).toBe(true);
    expect(flagged[0].severity).toBe("high");
  });

  it("flags MOBILE_PHONE_DETECTED spontaneously on first frame with default config", () => {
    const detector = new MovementAnomalyDetector(0);
    const flagged = detector.evaluate({
      timestampMs: 500,
      faceCount: 1,
      headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
      nosePoint: { x: 0.5, y: 0.5 },
      frameBrightness: 120,
      phoneConfidence: 0.32,
    });
    expect(flagged.some((e) => e.eventType === "MOBILE_PHONE_DETECTED")).toBe(true);
    expect(flagged.find((e) => e.eventType === "MOBILE_PHONE_DETECTED")?.severity).toBe("high");

    // Clear phone, then show again 1300ms later -> should re-emit without waiting full 3000ms cooldown
    expect(
      detector.evaluate({
        timestampMs: 900,
        faceCount: 1,
        headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
        nosePoint: { x: 0.5, y: 0.5 },
        frameBrightness: 120,
        phoneConfidence: 0,
      })
    ).toHaveLength(0);

    const reFlagged = detector.evaluate({
      timestampMs: 1800,
      faceCount: 1,
      headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
      nosePoint: { x: 0.5, y: 0.5 },
      frameBrightness: 120,
      phoneConfidence: 0.35,
    });
    expect(reFlagged.some((e) => e.eventType === "MOBILE_PHONE_DETECTED")).toBe(true);
  });

  it("computes EAR liveness, 128-D face similarity, and AES-256-GCM encrypted embeddings", async () => {
    const openLm = makeMockLandmarks(true);
    const closedLm = makeMockLandmarks(false);

    expect(computeEyeAspectRatio(openLm)).toBeGreaterThan(0.24);
    expect(computeEyeAspectRatio(closedLm)).toBeLessThan(0.15);

    const descA = extractNormalizedFaceDescriptor(openLm);
    const descB = extractNormalizedFaceDescriptor(openLm);
    expect(descA).toHaveLength(128);
    expect(cosineSimilarity(descA!, descB!)).toBeGreaterThan(0.99);

    const encrypted = await encryptEmbeddingAES256GCM(descA!, "session-secret");
    expect(encrypted.ivB64.length).toBeGreaterThan(10);
    expect(encrypted.ciphertextB64.length).toBeGreaterThan(50);
  });

  it("adapts browser sampling cadence on slow laptops via AdaptiveInferenceGovernor", () => {
    const gov = new AdaptiveInferenceGovernor(600);
    for (let i = 0; i < 6; i++) {
      gov.recordInference(62);
    }
    const snap = gov.getSnapshot();
    expect(snap.tier).toBe("eco");
    expect(snap.sampleIntervalMs).toBe(3000);
  });

  it("generates SigV4 Cloudflare R2 pre-signed PUT URLs and validates SEB headers", () => {
    const url = createR2PresignedUrl({
      config: {
        endpoint: "https://acct123.r2.cloudflarestorage.com",
        bucket: "promptbench-proctoring",
        accessKeyId: "AKIAEXAMPLE",
        secretAccessKey: "secret-key-example",
        region: "auto",
      },
      method: "PUT",
      objectKey: "sess-1/snap.jpg",
      expiresInSeconds: 60,
    });
    expect(url).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256");
    expect(url).toContain("X-Amz-Signature=");
    expect(url).toContain("/promptbench-proctoring/sess-1/snap.jpg");

    const hdrs = new Headers({ "user-agent": "Mozilla/5.0 Chrome" });
    expect(validateSafeExamBrowserHeaders(hdrs).valid).toBe(true);
  });
});
