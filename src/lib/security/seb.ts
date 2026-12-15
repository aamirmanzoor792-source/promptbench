/**
 * Safe Exam Browser (SEB) enforcement helper for high-stakes proctored campus labs.
 * Activated only when REQUIRE_SAFE_EXAM_BROWSER=true or ?seb=required.
 */
export interface SebValidationResult {
  enforced: boolean;
  valid: boolean;
  reason?: string;
}

export function validateSafeExamBrowserHeaders(
  headers: Headers,
  expectedConfigKeyHash?: string | null
): SebValidationResult {
  const enforced = process.env.REQUIRE_SAFE_EXAM_BROWSER === "true";
  if (!enforced) {
    return { enforced: false, valid: true };
  }

  const ua = headers.get("user-agent") || "";
  const requestHash = headers.get("x-safeexambrowser-requesthash");
  const configKeyHash = headers.get("x-safeexambrowser-configkeyhash");

  if (!/SEB|SafeExamBrowser/i.test(ua) && !requestHash) {
    return {
      enforced: true,
      valid: false,
      reason: "Safe Exam Browser (SEB) is required for this proctored assessment.",
    };
  }

  if (expectedConfigKeyHash && configKeyHash !== expectedConfigKeyHash) {
    return {
      enforced: true,
      valid: false,
      reason: "Safe Exam Browser configuration key mismatch.",
    };
  }

  return { enforced: true, valid: true };
}
