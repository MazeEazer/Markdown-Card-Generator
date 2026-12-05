-- Run after 20261205090000_sites_document_jsonb.sql with application writes paused.
-- psql -X -v ON_ERROR_STOP=1 -f scripts/cutover-sites.sql
-- The validated CSV must be named sites-document.csv in the caller's directory.
BEGIN;
LOCK TABLE public.sites IN ACCESS EXCLUSIVE MODE;
CREATE TEMP TABLE imported_sites (id uuid PRIMARY KEY, source_hash text NOT NULL, document jsonb NOT NULL);
\copy imported_sites FROM 'sites-document.csv' CSV
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.sites s FULL JOIN imported_sites i USING (id)
    WHERE s.id IS NULL OR i.id IS NULL OR md5(s.markdown) IS DISTINCT FROM i.source_hash
  ) THEN
    RAISE EXCEPTION 'Source rows changed or the import is incomplete. Export a fresh snapshot.';
  END IF;
END $$;
UPDATE public.sites s SET document = i.document FROM imported_sites i WHERE s.id = i.id;
ALTER TABLE public.sites ALTER COLUMN document SET NOT NULL, ALTER COLUMN markdown DROP NOT NULL;
COMMIT;
