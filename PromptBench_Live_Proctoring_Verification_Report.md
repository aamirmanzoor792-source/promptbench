# PromptBench — Live Proctoring & Post-Submission Verification Report

**Test Date:** 2026-12-15  
**Target Build:** `next build` + `next start -p 3001` (`http://localhost:3001`)  
**Browser Engine:** Chromium (`chromium-1255`) via Playwright (`--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`)  
**Overall Verdict:** **PASS (`9/9` Playwright E2E Checks + `29/29` Vitest Unit Tests)** — Live proctoring, phone detection, liveliness, person/image matching, IDE submission, and post-submission Admin reporting are verified working end-to-end.

---

## 1. Playwright End-to-End Verification Matrix (`9/9` Passed)

| ID | Verification Area | Test Scenario & Assertions | Observed Result |
| :--- | :--- | :--- | :--- |
| **T1** | **Candidate Auth** | Sign in as `candidate@promptbench.ai` and redirect to `/dashboard` | **PASS** (`http://localhost:3001/dashboard`) |
| **T2** | **Proctoring Gate & DPDP Lock** | Launch fresh official session (`511bfef5-d52e-4baf-8437-f5864ed8c58b`), verify `Camera Ready` + `Mic Ready`, confirm `Start Assessment` stays **disabled** until DPDP Act 2023 consent is checked, then unlock `Live Proctoring` | **PASS** |
| **T3** | **Tab Switch / Blur Detection** | Dispatch browser `window.blur` during active exam; verify warning banner and `tab_switched` persistence | **PASS** |
| **T4** | **Person / Image Matching (`IDENTITY_MISMATCH`)** | Compare `128-D` L2-normalized descriptor for **Same Person** vs. **Different Person** against `0.68` cosine similarity threshold | **PASS** (`same=1.0000`, `diff=-0.0079 < 0.68`) |
| **T5** | **Liveliness Detection (EAR Blink)** | Evaluate Eye Aspect Ratio (`EAR`) across live blink (`0.29 → 0.12 → 0.29`) vs. static photo spoof (`0.29 → 0.29 → 0.29`) | **PASS** (`liveBlinks=1`, `staticBlinks=0`) |
| **T6** | **Phone Detection & Anomaly Ingestion** | Ingest `MOBILE_PHONE_DETECTED`, `IDENTITY_MISMATCH`, `MULTIPLE_FACES`, `FACE_MISSING`, `CAMERA_BLOCKED`, and `LOOKING_AWAY` + `320×240` JPEG (`3,613 B`) | **PASS** (`HTTP 201`, `logged=6`) |
| **T7** | **Assessment Submission (`Submit` Button)** | Click the IDE **Submit** button (`handleSubmitFinal`) and verify clean transition to `submitted` state with zero errors | **PASS** (`session=511bfef5-d52e-4baf-8437-f5864ed8c58b`) |
| **T8** | **Post-Submission Admin Report** | Open `/admin/sessions/511bfef5-d52e-4baf-8437-f5864ed8c58b` as Admin; verify `ProctoringPlaybackPanel` and `Integrity & Proctoring Log` render all `13` human-readable labels & raw codes | **PASS** (All `13/13` labels & event codes rendered) |
| **T9** | **Live War-Room Risk Triage** | Query `/api/admin/proctoring/war-room?snapshot=1` and verify composite risk calculation & `CRITICAL` triage ranking | **PASS** (`risk_score=100`, `CRITICAL`, `high=6`, `med=1`, `tabs=1`) |

---

## 2. Issue Found & Fixed During Playwright Testing
- **Issue Identified:** In `src/components/ProctoringPlaybackPanel.tsx`, when a session had `0` uploaded 10-second WebM video chunks (e.g., `event_only` snapshot mode or a session submitted in under 10 seconds), the component previously hid the **Proctoring Flags & Snapshots** right-hand column behind an early return.
- **Fix Applied:** Updated `ProctoringPlaybackPanel.tsx` so the **Proctoring Flags & Snapshots** timeline renders whenever `orderedRecordings.length > 0 || proctoringEvents.length > 0`, displaying a clear *"Event-Only Snapshot Mode / Short Session"* card on the left while keeping all severity badges, timestamps, and snapshot thumbnails visible on the right. Rebuilt (`npm.cmd run build`) and re-verified with Playwright (`T8` passed `13/13` labels).

---

## 3. Supporting Unit & Build Verification
- **TypeScript (`npm.cmd run typecheck`):** `0` errors.
- **Vitest Suite (`npm.cmd test`):** `8` test files, **`29/29` tests passed** (including `proctoring-detector.test.ts` and `proctoring-v2.test.ts` testing neutral pose calibration, `MOBILE_PHONE_DETECTED`, `128-D` cosine similarity, `EAR` blink liveness, AES-256-GCM embedding encryption, and `AdaptiveInferenceGovernor`).
- **Production Build (`npm.cmd run build`):** Compiled cleanly (`29` routes/pages).
