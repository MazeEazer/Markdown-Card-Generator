-- Manual only, after rollout acceptance and a successful recovery from the production backup.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- Set in this transaction to the identifier of the production backup actually restored in isolation:
-- SET LOCAL mdcard.verified_backup = '<snapshot identifier>';
LOCK TABLE public.sites, public.generation_logs, public.generation_runs,
    public.editor_events, public.profiles IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF coalesce(nullif(btrim(current_setting('mdcard.verified_backup', true)), ''), '<snapshot identifier>') = '<snapshot identifier>' THEN
        RAISE EXCEPTION 'A verified, restorable backup is required';
    END IF;
    IF EXISTS (SELECT 1 FROM public.sites WHERE dsl IS NULL OR btrim(dsl) = '') THEN
        RAISE EXCEPTION 'Sites are missing DSL';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.generation_logs l
        LEFT JOIN public.generation_runs r USING (run_id)
        WHERE r.run_id IS NULL OR
            NOT r.attempts @> jsonb_build_array(to_jsonb(l) - ARRAY[
                'run_id', 'user_id', 'site_id', 'kind', 'mode', 'model', 'business', 'prompt',
                'prompt_version', 'prompt_base_version', 'pipeline_version', 'params', 'outcome'
            ]) OR
            NOT (to_jsonb(r) - ARRAY['created_at', 'charged_at', 'attempts']) <@ to_jsonb(l)
    ) THEN
        RAISE EXCEPTION 'Archived generation logs differ from the transferred runs';
    END IF;
END $$;

ALTER TABLE public.sites
    DROP CONSTRAINT sites_user_id_fkey,
    ADD CONSTRAINT sites_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
    DROP COLUMN document,
    DROP COLUMN markdown,
    DROP COLUMN slug,
    DROP COLUMN is_public;

DROP TABLE public.generation_logs, public.editor_events;
DROP TRIGGER on_auth_user_created ON auth.users;
DROP FUNCTION public.handle_new_user();
DROP TABLE public.profiles;
COMMIT;
