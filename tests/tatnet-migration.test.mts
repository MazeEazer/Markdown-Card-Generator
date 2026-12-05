import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const fixtureId = '00000000-0000-4000-8000-000000000001'
const host = 'synthetic.supa.tatnet.cloud'

function stage(markdown: string, expectedHost = host) {
  const mock = `globalThis.fetch = async (url, init) => {
    if (init.redirect !== 'error') throw Error('redirects must be rejected');
    const page = url.pathname.endsWith('/sites');
    const secondPage = url.searchParams.has('id');
    if (page) return Response.json(secondPage ? [] : [{id: ${JSON.stringify(fixtureId)}, markdown: ${JSON.stringify(markdown)}}]);
    const data = JSON.parse(init.body);
    console.log(url.pathname.endsWith('/mdcard_migration_runs') ? 'ready:' + data.site_count : 'staged:' + data[0].document.name);
    return new Response(null, {status: 201});
  };`
  return spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(mock)}`, 'scripts/stage-sites-tatnet.mts'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MDCARD_MIGRATION_SUPABASE_URL: `https://${host}`,
      MDCARD_MIGRATION_EXPECTED_HOST: expectedHost, MDCARD_MIGRATION_SERVICE_ROLE_KEY: 'synthetic-test-key' },
  })
}

test('стенд TatNet: отметка завершения появляется после записи всех документов', () => {
  const result = stage('---\nname: Тест\n---\n')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^staged:Тест\nready:1\nRun ID: [\da-f-]+; документов: 1/m)
})

test('стенд TatNet: ошибка исходника или хоста не создаёт завершённый запуск', () => {
  for (const result of [stage('невалидный документ'), stage('---\nname: Тест\n---\n', 'unexpected.supa.tatnet.cloud')]) {
    assert.equal(result.status, 1)
    assert.doesNotMatch(result.stdout, /ready:|staged:/)
  }
})
