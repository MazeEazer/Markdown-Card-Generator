-- Used by prepare-db-simplification.mts. Run the generated SQL in one session with writes paused.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.sites, public.generation_logs, public.generation_runs IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE mdcard_site_stage (
    id uuid PRIMARY KEY,
    old_dsl text,
    old_document jsonb,
    old_markdown text,
    dsl text NOT NULL CHECK (btrim(dsl) <> '')
) ON COMMIT DROP;
-- SITE_STAGE_INPUT

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.generation_runs) THEN
        RAISE EXCEPTION 'generation_runs must be empty before backfill';
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.sites s FULL JOIN mdcard_site_stage x USING (id)
        WHERE s.id IS NULL OR x.id IS NULL
           OR (s.dsl, s.document, s.markdown) IS DISTINCT FROM (x.old_dsl, x.old_document, x.old_markdown)
    ) THEN
        RAISE EXCEPTION 'Site export is incomplete or sources have changed';
    END IF;
END $$;

CREATE TEMP TABLE mdcard_site_baseline ON COMMIT DROP AS
    SELECT id, to_jsonb(s) - 'dsl' AS payload FROM public.sites s;
UPDATE public.sites s SET dsl = x.dsl
    FROM mdcard_site_stage x WHERE s.id = x.id AND s.dsl IS DISTINCT FROM x.dsl;

-- If allegedly shared fields differ, GROUP BY yields multiple rows per run_id
-- and the primary key rejects the complete transaction.
INSERT INTO public.generation_runs (
    run_id, user_id, site_id, kind, mode, model, business, prompt,
    prompt_version, prompt_base_version, pipeline_version, params, outcome, created_at, charged_at, attempts
)
SELECT run_id, user_id, site_id, kind, mode, model, business, prompt,
    prompt_version, prompt_base_version, pipeline_version, params, outcome, min(created_at),
    max(created_at) FILTER (WHERE reached_model),
    jsonb_agg(to_jsonb(l) - ARRAY[
        'run_id', 'user_id', 'site_id', 'kind', 'mode', 'model', 'business', 'prompt',
        'prompt_version', 'prompt_base_version', 'pipeline_version', 'params', 'outcome'
    ] ORDER BY attempt, (stage = 'autofix'))
FROM public.generation_logs l
GROUP BY run_id, user_id, site_id, kind, mode, model, business, prompt,
    prompt_version, prompt_base_version, pipeline_version, params, outcome;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.sites s
        JOIN mdcard_site_baseline b USING (id)
        JOIN mdcard_site_stage x USING (id)
        WHERE (to_jsonb(s) - 'dsl') IS DISTINCT FROM b.payload OR s.dsl IS DISTINCT FROM x.dsl
    ) OR (SELECT count(*) FROM public.sites) <> (SELECT count(*) FROM mdcard_site_baseline) THEN
        RAISE EXCEPTION 'Site content or metadata changed unexpectedly';
    END IF;
    IF (SELECT count(*) FROM public.generation_runs) <> (SELECT count(DISTINCT run_id) FROM public.generation_logs)
       OR (SELECT coalesce(sum(jsonb_array_length(attempts)), 0) FROM public.generation_runs)
          <> (SELECT count(*) FROM public.generation_logs) THEN
        RAISE EXCEPTION 'Generation log backfill is incomplete';
    END IF;
END $$;

-- Fence off old clients after the backfill while retaining the legacy data for rollback.
ALTER TABLE public.sites ALTER COLUMN dsl SET NOT NULL;
REVOKE INSERT, UPDATE ON public.sites FROM PUBLIC, anon, authenticated;
GRANT INSERT (id, user_id, name, dsl, theme) ON public.sites TO authenticated;
GRANT UPDATE (name, dsl, theme, public_url, updated_at) ON public.sites TO authenticated;
REVOKE INSERT ON public.generation_logs FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
