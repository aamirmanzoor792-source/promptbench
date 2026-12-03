-- ==============================================================================
-- PromptBench — Seed Demo Users, 3 Coding Challenges, Test Cases & 5 Scorecards
-- ==============================================================================
DO $$
DECLARE
  v_admin_id uuid := '00000000-0000-0000-0000-000000000001';
  v_eval_id  uuid := '00000000-0000-0000-0000-000000000002';
  v_cand_id  uuid := '00000000-0000-0000-0000-000000000003';
  v_ch1_id   uuid := '10000000-0000-0000-0000-000000000001';
  v_ch2_id   uuid := '10000000-0000-0000-0000-000000000002';
  v_ch3_id   uuid := '10000000-0000-0000-0000-000000000003';
  v_s1_id    uuid := '20000000-0000-0000-0000-000000000001';
  v_s2_id    uuid := '20000000-0000-0000-0000-000000000002';
  v_s3_id    uuid := '20000000-0000-0000-0000-000000000003';
  v_s4_id    uuid := '20000000-0000-0000-0000-000000000004';
  v_s5_id    uuid := '20000000-0000-0000-0000-000000000005';
BEGIN
  INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
  )
  VALUES
    (
      '00000000-0000-0000-0000-000000000000', v_admin_id, 'authenticated', 'authenticated',
      'admin@promptbench.ai', extensions.crypt('Admin@12345', extensions.gen_salt('bf')),
      now(), '{"provider":"email","providers":["email"]}'::jsonb,
      '{"full_name":"Platform Admin","role":"admin"}'::jsonb,
      now(), now(), '', '', '', ''
    ),
    (
      '00000000-0000-0000-0000-000000000000', v_eval_id, 'authenticated', 'authenticated',
      'evaluator@promptbench.ai', extensions.crypt('Evaluator@12345', extensions.gen_salt('bf')),
      now(), '{"provider":"email","providers":["email"]}'::jsonb,
      '{"full_name":"Lead Evaluator","role":"evaluator"}'::jsonb,
      now(), now(), '', '', '', ''
    ),
    (
      '00000000-0000-0000-0000-000000000000', v_cand_id, 'authenticated', 'authenticated',
      'candidate@promptbench.ai', extensions.crypt('Candidate@12345', extensions.gen_salt('bf')),
      now(), '{"provider":"email","providers":["email"]}'::jsonb,
      '{"full_name":"Demo Candidate","role":"candidate"}'::jsonb,
      now(), now(), '', '', '', ''
    )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO auth.identities (
    id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
  )
  VALUES
    (
      gen_random_uuid(), v_admin_id,
      jsonb_build_object('sub', v_admin_id::text, 'email', 'admin@promptbench.ai', 'email_verified', true),
      'email', v_admin_id::text, now(), now(), now()
    ),
    (
      gen_random_uuid(), v_eval_id,
      jsonb_build_object('sub', v_eval_id::text, 'email', 'evaluator@promptbench.ai', 'email_verified', true),
      'email', v_eval_id::text, now(), now(), now()
    ),
    (
      gen_random_uuid(), v_cand_id,
      jsonb_build_object('sub', v_cand_id::text, 'email', 'candidate@promptbench.ai', 'email_verified', true),
      'email', v_cand_id::text, now(), now(), now()
    )
  ON CONFLICT (provider, provider_id) DO NOTHING;

  UPDATE public.profiles SET role = 'admin', full_name = 'Platform Admin' WHERE id = v_admin_id;
  UPDATE public.profiles SET role = 'evaluator', full_name = 'Lead Evaluator' WHERE id = v_eval_id;
  UPDATE public.profiles SET role = 'candidate', full_name = 'Demo Candidate' WHERE id = v_cand_id;
END;
$$;
