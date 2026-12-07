-- Existing JSONB and old Markdown are retained for reading older sites.
ALTER TABLE public.sites
  ADD COLUMN IF NOT EXISTS dsl text,
  ADD COLUMN IF NOT EXISTS markdown text;

ALTER TABLE public.sites
  ALTER COLUMN document DROP NOT NULL,
  ALTER COLUMN markdown DROP NOT NULL;
