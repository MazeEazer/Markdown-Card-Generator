ALTER TABLE public.generation_logs
    DROP CONSTRAINT generation_logs_stage_check,
    DROP CONSTRAINT generation_logs_check,
    ADD CONSTRAINT generation_logs_stage_check CHECK (stage IN ('model', 'autofix', 'fallback')),
    ADD CONSTRAINT generation_logs_check CHECK (
        stage = 'model' OR (stage = 'autofix' AND reached_model) OR (stage = 'fallback' AND NOT reached_model)
    );
