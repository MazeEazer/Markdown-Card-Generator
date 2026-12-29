-- Fresh MD Card installation. For existing instances, see docs/DATA_MIGRATION.md.
BEGIN;

CREATE TABLE public.sites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name text NOT NULL,
    dsl text NOT NULL,
    theme text DEFAULT 'auto',
    public_url text,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now()
);

CREATE INDEX idx_sites_user ON public.sites (user_id);
ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own sites" ON public.sites
    FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "Users can insert own sites" ON public.sites
    FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "Users can update own sites" ON public.sites
    FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "Users can delete own sites" ON public.sites
    FOR DELETE TO authenticated USING (user_id = auth.uid());

REVOKE ALL ON public.sites FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.sites TO authenticated;
GRANT INSERT (id, user_id, name, dsl, theme) ON public.sites TO authenticated;
GRANT UPDATE (name, dsl, theme, public_url, updated_at) ON public.sites TO authenticated;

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

COMMIT;
