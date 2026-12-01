# MD Card в Татнете

Российская версия работает на [md-card-ru.tatnet.app](https://md-card-ru.tatnet.app). Базовая стоимость на 1 декабря 2026 года — **499 ₽/мес.** за Apps Basic, включая доступ к TatNet Functions. Отдельная база Supabase Free и технические поддомены включены. Сверхлимитное потребление и GigaChat учитываются отдельно. [Тарифы Татнета](https://tatnet.ru/pricing)

## Архитектура

- `mdcard-core` обслуживает статический Vite-фронтенд и две Deno-функции. Браузер передаёт JWT сессии из TatNet Supabase. Supabase хранит профили, сайты и журнал генерации, доступ к строкам ограничивает RLS. [TatNet Functions](https://docs.tatnet.ru/docs/platform/serverless)
- `generate-site` проверяет JWT и сохраняет действующий лимит генераций. Серверный ключ нужен для подсчёта запусков и записи журнала.
- `publish-site` проверяет JWT и владельца сайта, отправляет `index.html` в TatNet Apps и сохраняет `public_url` после выхода сборки в `live`. В `mdcard-sites` каждый сайт получает свой HTTPS-origin. Повторная публикация использует то же приложение по имени на основе ID сайта. [TatNet Apps](https://docs.tatnet.ru/docs/platform/apps)

## Развёртывание

1. Для пустого экземпляра Supabase выполни [tatnet-studio.sql](../supabase/tatnet-studio.sql) в Studio. Укажи адрес фронтенда в Auth Site URL и разрешённых redirect URLs. Если включишь подтверждение почты, настрой SMTP и проверь доставку.
2. Выполни `bash scripts/tatnet-functions.sh /tmp/mdcard-functions` из корня проекта. Загрузи оба пакета в `mdcard-core` как Deno-функции с точкой входа `index.js`.
3. Обеим функциям задай `SUPABASE_URL` и `SUPABASE_ANON_KEY` (публичный ключ). Для `generate-site` задай секреты `SUPABASE_SERVICE_ROLE_KEY`, `GIGACHAT_AUTH_KEY` и при необходимости `GIGACHAT_CA_CERT_B64`. Для собственного центра сертификации можно использовать [готовый PEM-пакет](../certs/russian_trusted_ca_bundle.pem), передав его как Base64 в `GIGACHAT_CA_CERT_B64`. Дополнительные параметры — `GIGACHAT_SCOPE`, `GENERATION_DAILY_LIMIT` (по умолчанию 20) и `GENERATION_UNLIMITED_USERS`.
4. Для `publish-site` задай `TATNET_PROJECT_ID` проекта `mdcard-sites` и секрет `TATNET_API_KEY` с правами на список и создание Apps, загрузку деплоев, чтение сборок и доменов.
5. Собери `npm run build` с публичными `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_TATNET_GENERATE_URL` и `VITE_TATNET_PUBLISH_URL`. Загрузи содержимое `dist` с [tatnet.json](../tatnet.json) в статическое приложение TatNet Apps. Ключи сервера храни в секретах функций, локально используй игнорируемый `.env.tatnet.local`.

## Проверки и ограничения

- В исходной ветке `ru-backend` прошли сборка, 1 149 тестов Vitest и 32 теста Deno. Проверки с заглушками покрывали JWT, проверку владельца, ошибки сборки и повторную публикацию.
- На TatNet прошли ручная приёмка и синтетический сценарий через API. Проверены регистрация, вход, создание профиля, генерация, сохранение, две версии HTML по одному адресу и запись `public_url`. Отдельно проверены RLS и запись журнала серверным ключом. Доставка письма не проверялась, так как тестовая регистрация сразу выдавала сессию.
- Supabase Free даёт 100 МБ базы и 5 ГБ трафика в месяц. После семи дней простоя база может перейти на паузу. [Лимиты Supabase](https://docs.tatnet.ru/docs/platform/supabase)
- HTML ограничен 5 МиБ. Публикация ждёт готовности сборки около минуты. Если сборка продолжается после тайм-аута, повтор использует то же приложение. Генерация выделяет модели до 120 с, полный предел шлюза TatNet не измерен.
- Удаление сайта из конструктора не удаляет статическое приложение в TatNet. Для удаления App нужны отдельные права.
