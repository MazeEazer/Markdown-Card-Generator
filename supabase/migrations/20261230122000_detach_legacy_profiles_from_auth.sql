-- TatNet may retain an Auth trigger owned by the platform after legacy cleanup.
-- Replace its app-owned function only when the old profile table is already gone.
DO $$
BEGIN
    IF to_regclass('mdcard_legacy.profiles') IS NULL AND EXISTS (
        SELECT 1
        FROM pg_trigger AS trigger
        JOIN pg_proc AS handler ON handler.oid = trigger.tgfoid
        WHERE trigger.tgrelid = 'auth.users'::regclass
          AND trigger.tgname = 'on_auth_user_created'
          AND handler.oid = to_regprocedure('public.handle_new_user()')
          AND position('mdcard_legacy.profiles' IN handler.prosrc) > 0
    ) THEN
        CREATE OR REPLACE FUNCTION public.handle_new_user()
        RETURNS trigger
        LANGUAGE plpgsql
        SECURITY INVOKER
        SET search_path = ''
        AS $handler$ BEGIN RETURN NEW; END; $handler$;
    END IF;
END;
$$;
