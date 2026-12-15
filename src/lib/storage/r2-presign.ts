import crypto from "node:crypto";

/**
 * Pure Node.js AWS-SigV4 Pre-Signed URL generator for S3-compatible Non-AWS Object Storage
 * (Cloudflare R2, Backblaze B2, DigitalOcean Spaces, MinIO).
 * Zero external AWS SDK dependency.
 */
export interface R2PresignConfig {
  endpoint: string; // e.g., https://<accountid>.r2.cloudflarestorage.com
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string; // "auto" for Cloudflare R2
}

export function getR2Config(): R2PresignConfig | null {
  const endpoint = process.env.R2_ENDPOINT?.trim();
  const bucket = process.env.R2_BUCKET?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  return {
    endpoint: endpoint.replace(/\/$/, ""),
    bucket,
    accessKeyId,
    secretAccessKey,
    region: process.env.R2_REGION?.trim() || "auto",
  };
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: string): string {
  return crypto.createHash("sha256").update(data, "utf8").digest("hex");
}

function encodeRfc3986Path(pathStr: string): string {
  return pathStr
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

export function createR2PresignedUrl(params: {
  config: R2PresignConfig;
  method: "PUT" | "GET";
  objectKey: string;
  expiresInSeconds?: number;
  contentType?: string;
}): string {
  const {
    config,
    method,
    objectKey,
    expiresInSeconds = method === "PUT" ? 60 : 3600,
  } = params;

  const parsed = new URL(config.endpoint);
  const host = parsed.host;
  const region = config.region || "auto";
  const service = "s3";

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const cleanKey = objectKey.replace(/^\/+/, "");
  const canonicalUri = encodeRfc3986Path(`/${config.bucket}/${cleanKey}`);

  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresInSeconds),
    "X-Amz-SignedHeaders": "host",
  };

  const canonicalQueryString = Object.keys(queryParams)
    .sort()
    .map(
      (k) =>
        `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k])}`
    )
    .join("&");

  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  return `${config.endpoint}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}
