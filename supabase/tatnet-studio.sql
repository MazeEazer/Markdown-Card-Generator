-- Один запуск в SQL Editor пустого экземпляра mdcard-test.
-- Схема из supabase/migrations, без служебных ACL дампа и старого бакета публикаций.
BEGIN;

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', '')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    email text,
    full_name text,
    avatar_url text,
    created_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.sites (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    markdown text NOT NULL,
    theme text DEFAULT 'auto'::text,
    is_public boolean DEFAULT false,
    slug text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    public_url text
);

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_slug_key UNIQUE (slug);

CREATE INDEX idx_sites_slug ON public.sites USING btree (slug);

CREATE INDEX idx_sites_user ON public.sites USING btree (user_id);

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.sites
    ADD CONSTRAINT sites_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

CREATE POLICY "Full access for own profile" ON public.profiles USING ((auth.uid() = id)) WITH CHECK ((auth.uid() = id));

CREATE POLICY "Users can delete own sites" ON public.sites FOR DELETE TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY "Users can insert own sites" ON public.sites FOR INSERT TO authenticated WITH CHECK ((auth.uid() = user_id));

CREATE POLICY "Users can update own sites" ON public.sites FOR UPDATE TO authenticated USING ((auth.uid() = user_id));

CREATE POLICY "Users can view own sites" ON public.sites FOR SELECT TO authenticated USING ((auth.uid() = user_id));

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;

ALTER FUNCTION public.handle_new_user() SET search_path = '';
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- События редактора для эксперимента (этап 7): показана/принята подсказка, ошибка появилась/исправлена.
-- Пишет браузер вошедшего пользователя; логирование включается флагом (VITE_EDITOR_EVENTS или localStorage).

CREATE TABLE public.editor_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Владелец события: заполняется сам из JWT, подменить нельзя (см. правило на вставку)
    user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
    -- Сайт, который редактировали; при удалении сайта события остаются для статистики
    site_id uuid REFERENCES public.sites(id) ON DELETE SET NULL,
    -- Один открытый редактор (от открытия сайта до ухода) — чтобы считать события по сеансам
    session_id uuid NOT NULL,
    event text NOT NULL CHECK (event IN (
        'completion_shown',
        'completion_accepted',
        'hover_shown',
        'diagnostic_appeared',
        'diagnostic_resolved',
        'fix_applied',
        'block_inserted'
    )),
    -- Код правила валидатора, имя блока или подсказки — по чему группировать
    code text,
    -- Подробности: важность, источник исправления, число вариантов и т. п.
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    -- Время на стороне браузера: события отправляются пачками, порядок важнее времени вставки
    occurred_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_editor_events_user_time ON public.editor_events USING btree (user_id, occurred_at);
CREATE INDEX idx_editor_events_session ON public.editor_events USING btree (session_id);

ALTER TABLE public.editor_events ENABLE ROW LEVEL SECURITY;

-- Вставлять — только свои события и только к своему сайту (или без сайта)
CREATE POLICY "Users can insert own editor events" ON public.editor_events
    FOR INSERT TO authenticated
    WITH CHECK (
        user_id = auth.uid()
        AND (site_id IS NULL OR EXISTS (
            SELECT 1 FROM public.sites WHERE sites.id = site_id AND sites.user_id = auth.uid()
        ))
    );

-- Читать — только свои. Изменять и удалять нельзя никому, кроме service role (анализ данных — через SQL Editor)
CREATE POLICY "Users can view own editor events" ON public.editor_events
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

-- Журнал AI-генерации (этап 5) — измерительные данные эксперимента 1 (этап 7).
-- Одна строка — один этап одного обращения к нейросети:
--   stage = 'model'   — ответ нейросети как есть и замечания к нему (до автоисправлений);
--   stage = 'autofix' — документ после автоисправлений валидатора (только если ответ стал документом).
-- Пишет только Edge Function с service role: пользователь не может ни подделать, ни удалить записи.

CREATE TABLE public.generation_logs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Один запуск генерации: все обращения к нейросети и их этапы
    run_id uuid NOT NULL,
    -- Владелец; пишет функция с service role, поэтому без DEFAULT auth.uid() — задаётся явно из JWT
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    -- Сайт, к которому относится запуск (для fix — обязательно, для generate — если уже создан)
    site_id uuid REFERENCES public.sites(id) ON DELETE SET NULL,
    -- generate — сайт по описанию; fix — «Объяснить и исправить» (шаг 7, позже)
    kind text NOT NULL CHECK (kind IN ('generate', 'fix')),
    mode text NOT NULL CHECK (mode IN ('markdown', 'json')),
    model text NOT NULL,
    business text,
    -- Описание пользователя (исходный запрос запуска)
    prompt text NOT NULL,
    -- Версия системного промпта: первые 12 знаков SHA-256 его текста в этом режиме (меняется вместе со схемой)
    prompt_version text NOT NULL,
    attempt integer NOT NULL CHECK (attempt >= 1),
    stage text NOT NULL CHECK (stage IN ('model', 'autofix')),
    -- Сообщение пользователя этой попытки: описание или просьба исправить (системный промпт — из кода)
    request text NOT NULL,
    -- false — запрос до нейросети не дошёл (занято, 429): такой запуск не расходует лимит
    reached_model boolean NOT NULL,
    -- model — ответ нейросети; autofix — документ после автоисправлений; NULL — ответа нет
    output text,
    -- Замечания валидатора (или ошибки разбора JSON: коды json-syntax, json-schema)
    diagnostics jsonb NOT NULL DEFAULT '[]'::jsonb,
    errors_count integer NOT NULL DEFAULT 0,
    -- Все предупреждения (severity = warning), включая «нехватку данных»
    warnings_count integer NOT NULL DEFAULT 0,
    -- Замечания «нехватки данных» любой важности (src/dsl/codes.ts, MISSING_DATA_CODES)
    missing_data_count integer NOT NULL DEFAULT 0,
    -- Коды применённых автоисправлений (только stage = autofix)
    fixed_codes text[] NOT NULL DEFAULT '{}',
    -- Ответ GigaChat: stop, length, blacklist…
    finish_reason text,
    -- Почему нет ответа: ошибка сети, таймаут, занято
    error text,
    -- Что реально ушло в нейросеть: temperature, maxTokens
    params jsonb NOT NULL,
    tokens_in integer,
    tokens_out integer,
    latency_ms integer,
    -- Чем закончился запуск (valid, no-progress, deadline, blacklist…) — одинаково во всех строках запуска
    outcome text NOT NULL,
    -- Итог запуска — ровно одна строка на запуск (правило — logRows в src/dsl/generate.ts, закреплено тестом):
    -- autofix-строка лучшей попытки; если документа не дала ни одна — model-строка последней попытки.
    -- Так неудачные запуски (blacklist, битый JSON, length) остаются в выборке эксперимента
    is_final boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),

    UNIQUE (run_id, attempt, stage),
    CHECK (stage = 'model' OR reached_model)
);

-- Лимит в сутки и выборки по пользователю
CREATE INDEX idx_generation_logs_user_time ON public.generation_logs USING btree (user_id, created_at);
CREATE INDEX idx_generation_logs_run ON public.generation_logs USING btree (run_id);
CREATE UNIQUE INDEX idx_generation_logs_one_final ON public.generation_logs USING btree (run_id) WHERE is_final;

ALTER TABLE public.generation_logs ENABLE ROW LEVEL SECURITY;

-- Читать — только свои строки. Правил на вставку, изменение и удаление нет: при включённом RLS это запрет
-- для anon и authenticated; service role (Edge Function) обходит RLS
CREATE POLICY "Users can view own generation logs" ON public.generation_logs
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

-- Вторая линия защиты: даже если кто-то по ошибке добавит разрешающую политику
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.generation_logs FROM anon, authenticated;

-- Версии для анализа эксперимента 1: по журналу отбираются запуски с одинаковыми правилами.
--   prompt_version      (уже есть) — хеш промпта, ушедшего нейросети; с нишей он у каждой ниши свой.
--   prompt_base_version — хеш промпта того же режима без ниши: общий для всех запусков режима.
--   pipeline_version    — хеш отпечатка обработки ответа без нейросети (автоисправления, проверка по описанию,
--                         удаление пустых блоков, очистка JSON): pipelineFingerprint в src/dsl/generate.ts.
-- Считает Edge Function generate-site (первые 12 знаков SHA-256), ручных номеров нет.

ALTER TABLE public.generation_logs
    ADD COLUMN prompt_base_version text,
    ADD COLUMN pipeline_version text;

COMMENT ON COLUMN public.generation_logs.prompt_base_version IS 'SHA-256 (12 знаков) системного промпта этого режима без ниши';
COMMENT ON COLUMN public.generation_logs.pipeline_version IS 'SHA-256 (12 знаков) отпечатка обработки ответа (pipelineFingerprint)';

-- Старые запуски без ниши: промпт и был базовым. С нишей и версию обработки для них уже не восстановить — NULL
UPDATE public.generation_logs SET prompt_base_version = prompt_version WHERE business IS NULL;

-- Выборки эксперимента: «все запуски одной версии промпта и обработки»
CREATE INDEX idx_generation_logs_versions ON public.generation_logs USING btree (prompt_base_version, pipeline_version);

-- Эксперимент 1 (этап 7): что на самом деле ответило и сколько стоило.
--   response_model          — имя модели из ответа GigaChat (поле model): проверка, что ответила запрошенная модель,
--                             а не другая (у GigaChat-3-Ultra в пробном прогоне ответы за ~3 с).
--   precached_prompt_tokens — входные токены, взятые из кэша промпта (usage.precached_prompt_tokens): в tokens_in
--                             они не входят, поэтому без них стоимость моделей несравнима (у Lightning tokens_in ~120).
-- Заполняются только в строках stage = 'model'; у старых запусков — NULL. Политики RLS прежние (таблица та же).

ALTER TABLE public.generation_logs
    ADD COLUMN response_model text,
    ADD COLUMN precached_prompt_tokens integer;

COMMENT ON COLUMN public.generation_logs.response_model IS 'Имя модели из ответа GigaChat (только stage = model)';
COMMENT ON COLUMN public.generation_logs.precached_prompt_tokens IS 'Входные токены из кэша промпта, не входят в tokens_in (только stage = model)';

GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sites TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT SELECT, INSERT ON public.editor_events TO authenticated;
GRANT SELECT ON public.generation_logs TO authenticated;
GRANT SELECT, INSERT ON public.generation_logs TO service_role;
GRANT USAGE ON SEQUENCE public.editor_events_id_seq TO authenticated;
GRANT USAGE ON SEQUENCE public.generation_logs_id_seq TO service_role;

COMMIT;
