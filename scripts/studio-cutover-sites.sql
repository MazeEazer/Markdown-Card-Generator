-- Replace __RUN_ID__ with the completed run ID. Run the entire script in SQL Editor.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT set_config('mdcard.migration_run_id', '__RUN_ID__', true);
LOCK TABLE public.sites, public.mdcard_migration_sites, public.mdcard_migration_runs IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  selected_run uuid := current_setting('mdcard.migration_run_id')::uuid;
  expected_count integer;
BEGIN
  SELECT site_count INTO expected_count FROM public.mdcard_migration_runs WHERE run_id = selected_run;
  IF NOT FOUND OR expected_count <> (SELECT count(*) FROM public.mdcard_migration_sites WHERE run_id = selected_run) THEN
    RAISE EXCEPTION 'Staging run is missing or incomplete.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.sites AS s
    FULL JOIN (SELECT * FROM public.mdcard_migration_sites WHERE run_id = selected_run) AS staged USING (id)
    WHERE s.id IS NULL OR staged.id IS NULL OR s.document IS NOT NULL
       OR md5(s.markdown) IS DISTINCT FROM staged.source_hash
  ) THEN
    RAISE EXCEPTION 'Source rows changed, staging differs, or cutover was already performed.';
  END IF;

  UPDATE public.sites AS s
  SET document = staged.document
  FROM public.mdcard_migration_sites AS staged
  WHERE staged.run_id = selected_run AND s.id = staged.id;
END $$;

ALTER TABLE public.sites ALTER COLUMN document SET NOT NULL, ALTER COLUMN markdown DROP NOT NULL;
DROP TABLE public.mdcard_migration_sites, public.mdcard_migration_runs;
NOTIFY pgrst, 'reload schema';
COMMIT;
