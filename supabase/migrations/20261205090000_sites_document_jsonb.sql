-- Prepare the target column. The legacy client can keep working until cutover.
ALTER TABLE public.sites ADD COLUMN document jsonb;
