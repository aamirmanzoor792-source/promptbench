export const DEMO_CANDIDATE_EMAIL = "candidate@promptbench.ai";
export const DEMO_PREFILLED_CHALLENGE_SLUG = "sliding-window-api-rate-limiter";

export function isDemoCandidateEmail(email?: string | null): boolean {
  return (email ?? "").trim().toLowerCase() === DEMO_CANDIDATE_EMAIL;
}

export function isPrefilledDemoChallenge(slug?: string | null): boolean {
  return (slug ?? "").trim() === DEMO_PREFILLED_CHALLENGE_SLUG;
}
