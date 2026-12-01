#!/usr/bin/env bash
set -euo pipefail

output="${1:?Укажите новый каталог для пакетов Functions}"
mkdir "$output"
for name in generate-site publish-site; do
  mkdir "$output/$name"
  npx deno@2.9.6 bundle --platform deno --check --minify \
    --config supabase/functions/generate-site/deno.json \
    "supabase/functions/$name/index.ts" -o "$output/$name/index.js"
done
