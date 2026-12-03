-- ==============================================================================
-- PromptBench — Live Camera Proctoring & Unusual Movement Logging
-- ==============================================================================

-- 1. Extend integrity_events with structured proctoring fields (backward-compatible)
ALTER TABLE public.integrity_events
  ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'low'
    CHECK (severity IN ('low', 'medium', 'high')),
  ADD COLUMN IF NOT EXISTS confidence double precision,
  ADD COLUMN IF NOT EXISTS session_offset_ms integer,
  ADD COLUMN IF NOT EXISTS snapshot_path text;

CREATE INDEX IF NOT EXISTS idx_integrity_events_session_severity
  ON public.integrity_events(session_id, severity, created_at DESC);

-- 2. Track chunked camera recordings per candidate session
CREATE TABLE IF NOT EXISTS public.proctoring_recordings (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES public.candidate_sessions(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL,
  storage_path text NOT NULL,
  mime_type text NOT NULL DEFAULT 'video/webm',
  duration_ms integer NOT NULL DEFAULT 0,
  size_bytes integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE (session_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_proctoring_recordings_session_id
  ON public.proctoring_recordings(session_id, chunk_index);

ALTER TABLE public.proctoring_recordings ENABLE ROW LEVEL SECURITY;

CREATE POLICY proctoring_recordings_select ON public.proctoring_recordings
  FOR SELECT TO authenticated
  USING (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = proctoring_recordings.session_id
        AND cs.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY proctoring_recordings_insert ON public.proctoring_recordings
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_user_role() IN ('admin', 'evaluator')
    OR EXISTS (
      SELECT 1 FROM public.candidate_sessions cs
      WHERE cs.id = proctoring_recordings.session_id
        AND cs.user_id = (SELECT auth.uid())
    )
  );

-- 3. Private storage buckets for recordings and evidence snapshots
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('proctoring-recordings', 'proctoring-recordings', false, 52428800, ARRAY['video/webm', 'video/mp4']),
  ('proctoring-snapshots', 'proctoring-snapshots', false, 5242880, ARRAY['image/jpeg', 'image/webp', 'image/png'])
ON CONFLICT (id) DO NOTHING;

-- Storage RLS: candidates can upload to their own session prefix; admins/evaluators can read all
CREATE POLICY proctoring_storage_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id IN ('proctoring-recordings', 'proctoring-snapshots')
    AND (
      public.current_user_role() IN ('admin', 'evaluator')
      OR EXISTS (
        SELECT 1 FROM public.candidate_sessions cs
        WHERE cs.id::text = (storage.foldername(name))[1]
          AND cs.user_id = (SELECT auth.uid())
      )
    )
  );

CREATE POLICY proctoring_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id IN ('proctoring-recordings', 'proctoring-snapshots')
    AND (
      public.current_user_role() IN ('admin', 'evaluator')
      OR EXISTS (
        SELECT 1 FROM public.candidate_sessions cs
        WHERE cs.id::text = (storage.foldername(name))[1]
          AND cs.user_id = (SELECT auth.uid())
      )
    )
  );
