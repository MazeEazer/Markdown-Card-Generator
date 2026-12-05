-- Run in SQL Editor on the authorized staging/restored database.
-- The same script can be run in production only after a separately approved backup and cutover.
BEGIN;
ALTER TABLE public.sites ADD COLUMN IF NOT EXISTS document jsonb;

CREATE TABLE IF NOT EXISTS public.mdcard_migration_runs (
  run_id uuid PRIMARY KEY,
  site_count integer NOT NULL CHECK (site_count >= 0)
);

CREATE TABLE IF NOT EXISTS public.mdcard_migration_sites (
  run_id uuid NOT NULL,
  id uuid NOT NULL,
  source_hash text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{32}$'),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  PRIMARY KEY (run_id, id)
);

ALTER TABLE public.mdcard_migration_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mdcard_migration_sites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mdcard_migration_runs, public.mdcard_migration_sites FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT ON public.mdcard_migration_runs, public.mdcard_migration_sites TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
