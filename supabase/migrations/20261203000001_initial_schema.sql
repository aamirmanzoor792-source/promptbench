-- ==============================================================================
-- PromptBench — Initial Schema, Auth Trigger, RPCs & Row-Level Security
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ------------------------------------------------------------------------------
-- 1. Tables (in valid dependency order)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid NOT NULL PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  full_name text NOT NULL DEFAULT ''::text,
  role text NOT NULL DEFAULT 'candidate'::text
    CHECK (role = ANY (ARRAY['admin'::text, 'evaluator'::text, 'candidate'::text])),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.challenges (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  difficulty text NOT NULL DEFAULT 'Medium'::text
    CHECK (difficulty = ANY (ARRAY['Easy'::text, 'Medium'::text, 'Hard'::text])),
  description text NOT NULL,
  supported_languages jsonb NOT NULL DEFAULT '["python", "javascript"]'::jsonb,
  starter_code jsonb NOT NULL DEFAULT '{}'::jsonb,
  reference_solution jsonb NOT NULL DEFAULT '{}'::jsonb,
  bug_injection_spec jsonb NOT NULL DEFAULT '{}'::jsonb,
  time_limit_minutes integer NOT NULL DEFAULT 45,
  token_budget integer NOT NULL DEFAULT 6000,
  rubric_config jsonb NOT NULL DEFAULT '{"test_cases_max": 30, "prompt_quality_max": 40, "debug_test_cases_max": 20, "prompt_improvement_max": 10}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.test_cases (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  challenge_id uuid NOT NULL REFERENCES public.challenges(id) ON DELETE CASCADE,
  name text NOT NULL,
  input text NOT NULL,
  expected_output text NOT NULL,
  visibility text NOT NULL DEFAULT 'public'::text
    CHECK (visibility = ANY (ARRAY['public'::text, 'hidden'::text, 'debug'::text])),
  weight double precision NOT NULL DEFAULT 1.0,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.candidate_sessions (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  challenge_id uuid NOT NULL REFERENCES public.challenges(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_evaluator_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  candidate_name text NOT NULL,
  candidate_email text NOT NULL,
  is_synthetic boolean NOT NULL DEFAULT false,
  is_practice boolean NOT NULL DEFAULT false,
  language text NOT NULL DEFAULT 'python'::text
    CHECK (language = ANY (ARRAY['python'::text, 'javascript'::text])),
  phase text NOT NULL DEFAULT 'coding'::text
    CHECK (phase = ANY (ARRAY['coding'::text, 'debugging'::text, 'submitted'::text])),
  current_code text NOT NULL DEFAULT ''::text,
  phase1_passed_code text,
  injected_bug_code text,
  injected_bug_description text,
  tokens_used integer NOT NULL DEFAULT 0,
  tokens_saved integer NOT NULL DEFAULT 0,
  token_budget integer NOT NULL DEFAULT 6000,
  rolling_summary text,
  started_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL DEFAULT (now() + '00:45:00'::interval),
  submitted_at timestamp with time zone,
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.prompt_turns (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES public.candidate_sessions(id) ON DELETE CASCADE,
  turn_number integer NOT NULL,
  phase text NOT NULL
    CHECK (phase = ANY (ARRAY['coding'::text, 'debugging'::text, 'submitted'::text])),
  user_prompt text NOT NULL,
  ai_response text NOT NULL,
  extracted_code text,
  prompt_tokens integer NOT NULL DEFAULT 0,
  completion_tokens integer NOT NULL DEFAULT 0,
  cached_tokens integer NOT NULL DEFAULT 0,
  naive_tokens_estimate integer NOT NULL DEFAULT 0,
  tokens_saved integer NOT NULL DEFAULT 0,
  context_strategy text NOT NULL DEFAULT 'reusable_system+rolling_summary+code_dedup'::text,
  efficiency_hints jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.code_revisions (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES public.candidate_sessions(id) ON DELETE CASCADE,
  revision_number integer NOT NULL,
  source text NOT NULL
    CHECK (source = ANY (ARRAY['starter'::text, 'ai_apply'::text, 'manual_edit'::text, 'bug_injection'::text])),
  code text NOT NULL,
  note text,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.execution_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES public.candidate_sessions(id) ON DELETE CASCADE,
  phase text NOT NULL
    CHECK (phase = ANY (ARRAY['coding'::text, 'debugging'::text, 'submitted'::text])),
  executor_engine text NOT NULL DEFAULT 'judge0'::text,
  passed_count integer NOT NULL DEFAULT 0,
  total_count integer NOT NULL DEFAULT 0,
  results jsonb NOT NULL DEFAULT '[]'::jsonb,
  runtime_ms integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.integrity_events (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES public.candidate_sessions(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.scorecards (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  session_id uuid NOT NULL UNIQUE REFERENCES public.candidate_sessions(id) ON DELETE CASCADE,
  prompt_quality_score double precision NOT NULL DEFAULT 0,
  prompt_improvement_score double precision NOT NULL DEFAULT 0,
  test_cases_score double precision NOT NULL DEFAULT 0,
  debug_test_cases_score double precision NOT NULL DEFAULT 0,
  total_score double precision NOT NULL DEFAULT 0,
  rubric_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
  evaluator_notes text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  score_released boolean NOT NULL DEFAULT false,
  released_at timestamp with time zone,
  evaluator_reviewed_at timestamp with time zone,
  evaluator_decision text
    CHECK (evaluator_decision = ANY (ARRAY['passed'::text, 'rejected'::text]))
);

CREATE TABLE IF NOT EXISTS public.candidate_applications (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  full_name text NOT NULL,
  email text NOT NULL,
  track text NOT NULL DEFAULT 'Full-Stack Engineer'::text,
  preferred_language text NOT NULL DEFAULT 'python'::text
    CHECK (preferred_language = ANY (ARRAY['python'::text, 'javascript'::text])),
  github_url text,
  status text NOT NULL DEFAULT 'pending'::text
    CHECK (status = ANY (ARRAY['pending'::text, 'invited'::text, 'registered'::text, 'rejected'::text])),
  invite_token text UNIQUE,
  assigned_challenge_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  invited_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  assigned_evaluator_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  invite_role text NOT NULL DEFAULT 'candidate'::text
    CHECK (invite_role = ANY (ARRAY['candidate'::text, 'evaluator'::text]))
);

CREATE TABLE IF NOT EXISTS public.email_notifications (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  recipient_email text NOT NULL,
  recipient_name text NOT NULL DEFAULT ''::text,
  email_type text NOT NULL
    CHECK (email_type = ANY (ARRAY['invite'::text, 'submission_received'::text, 'score_released'::text])),
  subject text NOT NULL,
  body text NOT NULL,
  action_url text,
  delivery_status text NOT NULL DEFAULT 'logged_outbox'::text
    CHECK (delivery_status = ANY (ARRAY['sent_smtp'::text, 'sent_resend'::text, 'logged_outbox'::text])),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.password_reset_tokens (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  email text NOT NULL,
  token text NOT NULL UNIQUE,
  expires_at timestamp with time zone NOT NULL,
  used_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Indexes for foreign keys and frequent filters
CREATE INDEX IF NOT EXISTS idx_test_cases_challenge_id ON public.test_cases(challenge_id);
CREATE INDEX IF NOT EXISTS idx_candidate_sessions_challenge_id ON public.candidate_sessions(challenge_id);
CREATE INDEX IF NOT EXISTS idx_candidate_sessions_user_id ON public.candidate_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_candidate_sessions_evaluator_id ON public.candidate_sessions(assigned_evaluator_id);
CREATE INDEX IF NOT EXISTS idx_prompt_turns_session_id ON public.prompt_turns(session_id, turn_number);
CREATE INDEX IF NOT EXISTS idx_code_revisions_session_id ON public.code_revisions(session_id, revision_number);
CREATE INDEX IF NOT EXISTS idx_execution_runs_session_id ON public.execution_runs(session_id);
CREATE INDEX IF NOT EXISTS idx_integrity_events_session_id ON public.integrity_events(session_id);
CREATE INDEX IF NOT EXISTS idx_candidate_apps_email ON public.candidate_applications(lower(email));
CREATE INDEX IF NOT EXISTS idx_candidate_apps_user_id ON public.candidate_applications(user_id);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_email ON public.password_reset_tokens(lower(email));

-- ------------------------------------------------------------------------------
-- 2. Helper Functions, Auth Trigger & RPCs
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

-- Automatically populate public.profiles on auth.users creation
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_name text;
  v_inv_role text;
BEGIN
  v_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''),
    split_part(COALESCE(NEW.email, 'User'), '@', 1)
  );

  -- Only honor evaluator/admin role if backed by an invited application or explicit seed metadata
  SELECT invite_role INTO v_inv_role
  FROM public.candidate_applications
  WHERE lower(email) = lower(COALESCE(NEW.email, ''))
    AND status IN ('invited', 'registered')
  ORDER BY created_at DESC
  LIMIT 1;

  IF NEW.raw_user_meta_data->>'role' IN ('admin', 'evaluator', 'candidate') THEN
    v_role := NEW.raw_user_meta_data->>'role';
  ELSIF v_inv_role IN ('evaluator', 'candidate') THEN
    v_role := v_inv_role;
  ELSE
    v_role := 'candidate';
  END IF;

  INSERT INTO public.profiles (id, email, full_name, role)
  VALUES (NEW.id, lower(COALESCE(NEW.email, '')), v_name, v_role)
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        full_name = EXCLUDED.full_name;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- RPC 1: Fetch all test cases (public + hidden + debug) for server-side execution
CREATE OR REPLACE FUNCTION public.get_session_test_cases(p_session_id uuid)
RETURNS SETOF public.test_cases
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_challenge_id uuid;
  v_user_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT challenge_id, user_id
  INTO v_challenge_id, v_user_id
  FROM public.candidate_sessions
  WHERE id = p_session_id;

  IF v_challenge_id IS NULL THEN
    RETURN;
  END IF;

  IF v_user_id IS DISTINCT FROM auth.uid()
     AND COALESCE(public.current_user_role(), '') NOT IN ('admin', 'evaluator') THEN
    RAISE EXCEPTION 'Forbidden';
  END IF;

  RETURN QUERY
  SELECT tc.*
  FROM public.test_cases tc
  WHERE tc.challenge_id = v_challenge_id
  ORDER BY tc.sort_order ASC, tc.created_at ASC;
END;
$$;

-- RPC 2: Validate an invitation token on /register?invite=...
CREATE OR REPLACE FUNCTION public.get_invite_details_by_token(p_token text)
RETURNS TABLE (
  id uuid,
  full_name text,
  email text,
  track text,
  preferred_language text,
  status text,
  invite_role text,
  assigned_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    ca.id,
    ca.full_name,
    ca.email,
    ca.track,
    ca.preferred_language,
    ca.status,
    ca.invite_role,
    COALESCE(cardinality(ca.assigned_challenge_ids), 0)::integer AS assigned_count
  FROM public.candidate_applications ca
  WHERE ca.invite_token = p_token
    AND ca.status = 'invited'
  LIMIT 1;
$$;

-- RPC 3: Claim a single-use invitation after sign-up
CREATE OR REPLACE FUNCTION public.claim_candidate_invite(p_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_app public.candidate_applications%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN false;
  END IF;

  SELECT * INTO v_app
  FROM public.candidate_applications
  WHERE invite_token = p_token
    AND status = 'invited'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.candidate_applications
  SET status = 'registered',
      user_id = auth.uid(),
      invite_token = NULL
  WHERE id = v_app.id;

  UPDATE public.profiles
  SET role = CASE WHEN v_app.invite_role = 'evaluator' THEN 'evaluator' ELSE 'candidate' END
  WHERE id = auth.uid();

  RETURN true;
END;
$$;

-- RPC 4: Create a single-use password reset token (30 min expiry)
CREATE OR REPLACE FUNCTION public.create_password_reset_token(p_email text, p_token text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_norm_email text := lower(trim(COALESCE(p_email, '')));
  v_full_name text;
BEGIN
  SELECT COALESCE(NULLIF(p.full_name, ''), split_part(u.email, '@', 1))
  INTO v_full_name
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.id = u.id
  WHERE lower(u.email) = v_norm_email
  LIMIT 1;

  IF v_full_name IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.password_reset_tokens
  SET used_at = now()
  WHERE lower(email) = v_norm_email
    AND used_at IS NULL;

  INSERT INTO public.password_reset_tokens (email, token, expires_at)
  VALUES (v_norm_email, p_token, now() + interval '30 minutes');

  RETURN v_full_name;
END;
$$;

-- RPC 5: Consume a password reset token and update auth.users password
CREATE OR REPLACE FUNCTION public.consume_password_reset_token(p_token text, p_new_password text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_reset public.password_reset_tokens%ROWTYPE;
BEGIN
  IF p_token IS NULL OR length(COALESCE(p_new_password, '')) < 6 THEN
    RETURN false;
  END IF;

  SELECT * INTO v_reset
  FROM public.password_reset_tokens
  WHERE token = p_token
    AND used_at IS NULL
    AND expires_at > now()
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
      updated_at = now()
  WHERE lower(email) = lower(v_reset.email);

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.password_reset_tokens
  SET used_at = now()
  WHERE id = v_reset.id;

  RETURN true;
END;
$$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.profiles,
  public.challenges,
  public.test_cases,
  public.candidate_sessions,
  public.prompt_turns,
  public.code_revisions,
  public.execution_runs,
  public.integrity_events,
  public.scorecards,
  public.candidate_applications,
  public.email_notifications
TO authenticated, service_role;

GRANT INSERT ON TABLE
  public.candidate_applications,
  public.email_notifications
TO anon;

GRANT ALL ON TABLE public.password_reset_tokens TO service_role;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO anon, authenticated;
REVOKE ALL ON FUNCTION public.get_session_test_cases(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_session_test_cases(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_invite_details_by_token(text) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_candidate_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_candidate_invite(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_password_reset_token(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_password_reset_token(text, text) TO anon, authenticated;

-- ------------------------------------------------------------------------------
-- 3. Row-Level Security (RLS)
-- ------------------------------------------------------------------------------

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.test_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.candidate_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prompt_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.code_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.execution_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integrity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scorecards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.candidate_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_tokens ENABLE ROW LEVEL SECURITY;

-- profiles
CREATE POLICY profiles_select ON public.profiles
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = id OR public.current_user_role() IN ('admin', 'evaluator'));

CREATE POLICY profiles_insert ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = id OR public.current_user_role() = 'admin');

CREATE POLICY profiles_update ON public.profiles
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = id OR public.current_user_role() = 'admin')
  WITH CHECK ((SELECT auth.uid()) = id OR public.current_user_role() = 'admin');

-- challenges
CREATE POLICY challenges_select ON public.challenges
  FOR SELECT TO authenticated
  USING (true);

CREATE POLICY challenges_admin_write ON public.challenges
  FOR ALL TO authenticated
  USING (public.current_user_role() = 'admin')
  WITH CHECK (public.current_user_role() = 'admin');

-- test_cases (candidates only read 'public'; hidden/debug go via get_session_test_cases RPC)
CREATE POLICY test_cases_select ON public.test_cases
  FOR SELECT TO authenticated
  USING (visibility = 'public' OR public.current_user_role() IN ('admin', 'evaluator'));

CREATE POLICY test_cases_admin_write ON public.test_cases
  FOR ALL TO authenticated
  USING (public.current_user_role() = 'admin')
  WITH CHECK (public.current_user_role() = 'admin');

-- candidate_sessions
CREATE POLICY sessions_select ON public.candidate_sessions
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.current_user_role() IN ('admin', 'evaluator')
  );

CREATE POLICY sessions_insert ON public.candidate_sessions
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    OR public.current_user_role() = 'admin'
  );

CREATE POLICY sessions_update ON public.candidate_sessions
  FOR UPDATE TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.current_user_role() IN ('admin', 'evaluator')
  )
  WITH CHECK (
    user_id = (SELECT auth.uid())
    OR public.current_user_role() IN ('admin', 'evaluator')
  );

-- prompt_turns
CREATE POLICY prompt_turns_select ON public.prompt_turns
  FOR SELECT TO authenticated
  USING (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = prompt_turns.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY prompt_turns_insert ON public.prompt_turns
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_user_role() = 'admin'
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = prompt_turns.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

-- code_revisions
CREATE POLICY code_revisions_select ON public.code_revisions
  FOR SELECT TO authenticated
  USING (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = code_revisions.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY code_revisions_insert ON public.code_revisions
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_user_role() = 'admin'
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = code_revisions.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

-- execution_runs
CREATE POLICY execution_runs_select ON public.execution_runs
  FOR SELECT TO authenticated
  USING (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = execution_runs.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY execution_runs_insert ON public.execution_runs
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = execution_runs.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

-- integrity_events
CREATE POLICY integrity_events_select ON public.integrity_events
  FOR SELECT TO authenticated
  USING (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = integrity_events.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY integrity_events_insert ON public.integrity_events
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = integrity_events.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

-- scorecards
CREATE POLICY scorecards_select ON public.scorecards
  FOR SELECT TO authenticated
  USING (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = scorecards.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY scorecards_insert ON public.scorecards
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = scorecards.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY scorecards_update ON public.scorecards
  FOR UPDATE TO authenticated
  USING (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = scorecards.session_id AND cs.user_id = (SELECT auth.uid())
    )
  )
  WITH CHECK (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = scorecards.session_id AND cs.user_id = (SELECT auth.uid())
    )
  );

-- candidate_applications (public apply via anon INSERT; candidate reads own; admin manages all)
CREATE POLICY applications_insert_public ON public.candidate_applications
  FOR INSERT TO anon, authenticated
  WITH CHECK (status = 'pending' OR public.current_user_role() = 'admin');

CREATE POLICY applications_select ON public.candidate_applications
  FOR SELECT TO authenticated
  USING (
    public.current_user_role() = 'admin'
    OR user_id = (SELECT auth.uid())
    OR lower(email) = lower(COALESCE((SELECT auth.jwt())->>'email', ''))
  );

CREATE POLICY applications_admin_update ON public.candidate_applications
  FOR UPDATE TO authenticated
  USING (public.current_user_role() = 'admin')
  WITH CHECK (public.current_user_role() = 'admin');

CREATE POLICY applications_admin_delete ON public.candidate_applications
  FOR DELETE TO authenticated
  USING (public.current_user_role() = 'admin');

-- email_notifications (server routes log emails; admin views outbox)
CREATE POLICY email_notifications_insert ON public.email_notifications
  FOR INSERT TO anon, authenticated
  WITH CHECK (recipient_email LIKE '%@%');

CREATE POLICY email_notifications_select ON public.email_notifications
  FOR SELECT TO authenticated
  USING (
    public.current_user_role() = 'admin'
    OR lower(recipient_email) = lower(COALESCE((SELECT auth.jwt())->>'email', ''))
  );
-- Note: password_reset_tokens has RLS enabled with zero direct policies (accessed exclusively via SECURITY DEFINER RPCs)
