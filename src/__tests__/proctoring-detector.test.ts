import { describe, expect, it } from "vitest";
import { MovementAnomalyDetector } from "@/lib/proctoring/detector";

describe("MovementAnomalyDetector", () => {
  it("flags FACE_MISSING after sustained absence and respects cooldown", () => {
    const detector = new MovementAnomalyDetector(0, {
      faceMissingDurationMs: 3000,
      cooldownMs: 10000,
    });

    expect(
      detector.evaluate({
        timestampMs: 1000,
        faceCount: 0,
        headPose: null,
        nosePoint: null,
        frameBrightness: 120,
      })
    ).toHaveLength(0);

    const flagged = detector.evaluate({
      timestampMs: 4100,
      faceCount: 0,
      headPose: null,
      nosePoint: null,
      frameBrightness: 120,
    });
    expect(flagged).toHaveLength(1);
    expect(flagged[0].eventType).toBe("FACE_MISSING");
    expect(flagged[0].severity).toBe("high");

    // Within cooldown: should not emit again
    expect(
      detector.evaluate({
        timestampMs: 8000,
        faceCount: 0,
        headPose: null,
        nosePoint: null,
        frameBrightness: 120,
      })
    ).toHaveLength(0);
  });

  it("flags MULTIPLE_FACES and LOOKING_AWAY", () => {
    const detector = new MovementAnomalyDetector(0, {
      multipleFacesDurationMs: 1000,
      lookingAwayDurationMs: 2000,
    });

    detector.evaluate({
      timestampMs: 1000,
      faceCount: 2,
      headPose: null,
      nosePoint: null,
      frameBrightness: 120,
    });
    const multi = detector.evaluate({
      timestampMs: 2100,
      faceCount: 2,
      headPose: null,
      nosePoint: null,
      frameBrightness: 120,
    });
    expect(multi.some((e) => e.eventType === "MULTIPLE_FACES")).toBe(true);

    detector.evaluate({
      timestampMs: 3000,
      faceCount: 1,
      headPose: { yawDeg: 42, pitchDeg: 5, rollDeg: 0 },
      nosePoint: { x: 0.5, y: 0.5 },
      frameBrightness: 120,
    });
    const away = detector.evaluate({
      timestampMs: 5200,
      faceCount: 1,
      headPose: { yawDeg: 45, pitchDeg: 5, rollDeg: 0 },
      nosePoint: { x: 0.5, y: 0.5 },
      frameBrightness: 120,
    });
    expect(away.some((e) => e.eventType === "LOOKING_AWAY")).toBe(true);
  });

  it("flags RAPID_MOVEMENT on sudden nose-tip jump", () => {
    const detector = new MovementAnomalyDetector(0, {
      rapidMovementDelta: 0.15,
    });

    detector.evaluate({
      timestampMs: 1000,
      faceCount: 1,
      headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
      nosePoint: { x: 0.4, y: 0.5 },
      frameBrightness: 120,
    });

    const rapid = detector.evaluate({
      timestampMs: 1350,
      faceCount: 1,
      headPose: { yawDeg: 0, pitchDeg: 0, rollDeg: 0 },
      nosePoint: { x: 0.65, y: 0.5 },
      frameBrightness: 120,
    });
    expect(rapid).toHaveLength(1);
    expect(rapid[0].eventType).toBe("RAPID_MOVEMENT");
  });
});
