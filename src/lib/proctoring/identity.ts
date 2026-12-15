export interface Point3D {
  x: number;
  y: number;
  z?: number;
}

// Canonical MediaPipe FaceMesh eye contour indices
const LEFT_EYE = [33, 160, 158, 133, 153, 144];
const RIGHT_EYE = [362, 385, 387, 263, 373, 380];

// Stable structural landmark pairs for translation/scale-invariant 3D face descriptor
const GEOMETRIC_ANCHORS: Array<[number, number]> = [
  [33, 263], // outer eye corners (inter-ocular width normalizer)
  [133, 362], // inner eye corners
  [1, 152], // nose tip to chin
  [10, 1], // forehead top to nose tip
  [61, 291], // mouth corners
  [1, 61], // nose to left mouth
  [1, 291], // nose to right mouth
  [234, 454], // bizygomatic cheek width
  [127, 356], // temple width
  [70, 300], // brow span
  [105, 334], // mid-brow span
  [168, 1], // nose bridge length
  [168, 197], // upper nasal bridge
  [94, 1], // subnasale to nose tip
  [159, 145], // left eye aperture
  [386, 374], // right eye aperture
];

function dist3D(a: Point3D, b: Point3D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function dist2D(a: Point3D, b: Point3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function eyeAspectRatio(landmarks: Point3D[], indices: number[]): number {
  const [p1, p2, p3, p4, p5, p6] = indices.map((idx) => landmarks[idx]);
  if (!p1 || !p2 || !p3 || !p4 || !p5 || !p6) return 0.3;
  const vert1 = dist2D(p2, p6);
  const vert2 = dist2D(p3, p5);
  const horiz = dist2D(p1, p4);
  return horiz > 1e-6 ? (vert1 + vert2) / (2 * horiz) : 0.3;
}

/**
 * Computes average Eye Aspect Ratio (EAR) for passive blink liveness detection.
 * Typical open eye EAR ~ 0.24-0.36; blink < 0.20.
 */
export function computeEyeAspectRatio(landmarks: Point3D[]): number {
  if (landmarks.length < 400) return 0.3;
  const left = eyeAspectRatio(landmarks, LEFT_EYE);
  const right = eyeAspectRatio(landmarks, RIGHT_EYE);
  return Number(((left + right) / 2).toFixed(3));
}

/**
 * L2-normalizes any numeric embedding vector (128-D / 512-D).
 */
export function l2Normalize(vec: number[]): number[] {
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  if (norm < 1e-8) return vec.map(() => 0);
  return vec.map((v) => v / norm);
}

/**
 * Computes cosine similarity [-1, 1] between two L2-normalized embedding vectors.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 1e-8 ? Number((dot / denom).toFixed(4)) : 0;
}

/**
 * Extracts a scale- and translation-invariant 128-D face descriptor from 478 3D landmarks
 * (or merges with an ImageEmbedder vector when provided) for client-side periodic ID checks.
 */
export function extractNormalizedFaceDescriptor(
  landmarks: Point3D[],
  imageEmbedding?: Float32Array | number[] | null
): number[] | null {
  if (landmarks.length < 460) return null;
  const leftOuter = landmarks[33];
  const rightOuter = landmarks[263];
  const nose = landmarks[1];
  if (!leftOuter || !rightOuter || !nose) return null;

  const scale = dist3D(leftOuter, rightOuter);
  if (scale < 1e-4) return null;

  const features: number[] = [];
  for (const [i, j] of GEOMETRIC_ANCHORS) {
    const a = landmarks[i];
    const b = landmarks[j];
    if (a && b) {
      features.push(dist3D(a, b) / scale);
    } else {
      features.push(0);
    }
  }

  // Relative 3D offsets from nose tip for key contour points
  const contourPts = [10, 152, 234, 454, 33, 263, 61, 291, 168, 70, 300, 199];
  for (const idx of contourPts) {
    const pt = landmarks[idx];
    if (pt) {
      features.push((pt.x - nose.x) / scale);
      features.push((pt.y - nose.y) / scale);
      features.push(((pt.z ?? 0) - (nose.z ?? 0)) / scale);
    }
  }

  if (imageEmbedding && imageEmbedding.length > 0) {
    const imgArr = Array.from(imageEmbedding).slice(0, 76);
    features.push(...imgArr);
  }

  // Pad/truncate to deterministic 128-D vector
  while (features.length < 128) features.push(0);
  return l2Normalize(features.slice(0, 128));
}

/**
 * Encrypts a numeric face embedding vector client-side or server-side using Web Crypto AES-256-GCM
 * before persistence so raw unencrypted biometric templates are never stored.
 */
export async function encryptEmbeddingAES256GCM(
  embedding: number[],
  secretKeyMaterial: string
): Promise<{ ciphertextB64: string; ivB64: string }> {
  const enc = new TextEncoder();
  const keyHash = await crypto.subtle.digest("SHA-256", enc.encode(secretKeyMaterial));
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyHash,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = enc.encode(JSON.stringify(embedding));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    payload
  );

  const toB64 = (bytes: Uint8Array) =>
    typeof Buffer !== "undefined"
      ? Buffer.from(bytes).toString("base64")
      : btoa(String.fromCharCode(...bytes));

  return {
    ciphertextB64: toB64(new Uint8Array(cipherBuf)),
    ivB64: toB64(iv),
  };
}
