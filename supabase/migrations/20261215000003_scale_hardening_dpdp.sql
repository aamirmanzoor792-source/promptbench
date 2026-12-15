-- ==============================================================================
-- PromptBench — 600-Student Scale Hardening, O(1) Risk Counters & DPDP 2023/2025
-- ==============================================================================

-- 1. Pre-aggregated O(1) violation counters, composite risk score, DPDP consent & encrypted biometric digest
ALTER TABLE public.candidate_sessions
  ADD COLUMN IF NOT EXISTS dpdp_consent_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS face_embedding_enc text,
  ADD COLUMN IF NOT EXISTS high_violations_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS medium_violations_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS low_violations_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tab_switch_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS risk_score integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_candidate_sessions_risk_queue
  ON public.candidate_sessions(challenge_id, risk_score DESC, updated_at DESC)
  WHERE is_practice = false;

CREATE INDEX IF NOT EXISTS idx_integrity_events_contest_query
  ON public.integrity_events(session_id, severity, event_type, created_at DESC);

-- 2. Trigger function maintaining O(1) summary counters & Composite Risk Score on integrity_events INSERT
CREATE OR REPLACE FUNCTION public.update_session_violation_counters()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_high integer := 0;
  v_med integer := 0;
  v_low integer := 0;
  v_tab integer := 0;
BEGIN
  IF NEW.severity = 'high' THEN
    v_high := 1;
  ELSIF NEW.severity = 'medium' THEN
    v_med := 1;
  ELSE
    v_low := 1;
  END IF;

  IF NEW.event_type IN ('tab_switched', 'tab_blur') THEN
    v_tab := 1;
  END IF;

  UPDATE public.candidate_sessions
  SET
    high_violations_count = high_violations_count + v_high,
    medium_violations_count = medium_violations_count + v_med,
    low_violations_count = low_violations_count + v_low,
    tab_switch_count = tab_switch_count + v_tab,
    risk_score = LEAST(
      100,
      (high_violations_count + v_high) * 25
      + (medium_violations_count + v_med) * 8
      + (low_violations_count + v_low) * 2
      + (tab_switch_count + v_tab) * 5
    ),
    updated_at = now()
  WHERE id = NEW.session_id;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_update_session_violation_counters ON public.integrity_events;
CREATE TRIGGER trg_update_session_violation_counters
  AFTER INSERT ON public.integrity_events
  FOR EACH ROW EXECUTE FUNCTION public.update_session_violation_counters();

-- 3. Immutable Privacy & Access Audit Trail (DPDP Act 2023 / Rules 2025)
CREATE TABLE IF NOT EXISTS public.privacy_audit_logs (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  target_user_id uuid,
  session_id uuid REFERENCES public.candidate_sessions(id) ON DELETE SET NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_privacy_audit_logs_created_at
  ON public.privacy_audit_logs(created_at DESC);

ALTER TABLE public.privacy_audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY privacy_audit_logs_admin_select ON public.privacy_audit_logs
  FOR SELECT TO authenticated
  USING (public.current_user_role() = 'admin');

CREATE POLICY privacy_audit_logs_insert ON public.privacy_audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role() IN ('admin', 'evaluator'));

-- 4. Automated Retention Purge RPC (invoked by pg_cron daily or scheduled API)
CREATE OR REPLACE FUNCTION public.purge_expired_proctoring_data(p_retention_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cutoff timestamp with time zone := now() - make_interval(days => p_retention_days);
  v_cleared_embeddings integer := 0;
  v_cleared_snapshots integer := 0;
  v_deleted_recordings integer := 0;
BEGIN
  -- Purge biometric templates immediately once session is submitted (>24h)
  UPDATE public.candidate_sessions
  SET face_embedding_enc = NULL
  WHERE face_embedding_enc IS NOT NULL
    AND phase = 'submitted'
    AND submitted_at < now() - interval '24 hours';
  GET DIAGNOSTICS v_cleared_embeddings = ROW_COUNT;

  -- Null out expired snapshot keys after retention window
  UPDATE public.integrity_events
  SET snapshot_path = NULL
  WHERE snapshot_path IS NOT NULL
    AND created_at < v_cutoff;
  GET DIAGNOSTICS v_cleared_snapshots = ROW_COUNT;

  -- Delete expired recording chunk metadata after retention window
  DELETE FROM public.proctoring_recordings
  WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_deleted_recordings = ROW_COUNT;

  RETURN jsonb_build_object(
    'cutoff', v_cutoff,
    'cleared_embeddings', v_cleared_embeddings,
    'cleared_snapshot_refs', v_cleared_snapshots,
    'deleted_recording_rows', v_deleted_recordings
  );
END;
$$;
