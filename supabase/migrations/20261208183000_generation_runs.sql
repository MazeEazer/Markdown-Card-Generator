-- Additive step. Backfill with scripts/prepare-db-simplification.mts before switching clients.
CREATE TABLE public.generation_runs (
    run_id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    site_id uuid REFERENCES public.sites(id) ON DELETE SET NULL,
    kind text NOT NULL CHECK (kind IN ('generate', 'fix')),
    mode text NOT NULL CHECK (mode IN ('markdown', 'json')),
    model text NOT NULL,
    business text,
    prompt text NOT NULL,
    prompt_version text NOT NULL,
    prompt_base_version text,
    pipeline_version text,
    params jsonb NOT NULL,
    outcome text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- Only runs that reached the provider consume quota.
    charged_at timestamptz,
    attempts jsonb NOT NULL CHECK (jsonb_typeof(attempts) = 'array' AND attempts <> '[]'::jsonb)
);

CREATE INDEX generation_runs_quota_idx ON public.generation_runs (user_id, charged_at)
    WHERE kind = 'generate' AND charged_at IS NOT NULL;
CREATE INDEX generation_runs_versions_idx ON public.generation_runs (prompt_base_version, pipeline_version);

ALTER TABLE public.generation_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own generation runs" ON public.generation_runs
    FOR SELECT TO authenticated USING (user_id = auth.uid());

REVOKE ALL ON public.generation_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT SELECT ON public.generation_runs TO authenticated;
GRANT SELECT, INSERT ON public.generation_runs TO service_role;
