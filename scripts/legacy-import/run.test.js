// 既有案件匯入指令稿：不連資料庫的部分（e-2c'；STG-05、TECH-03）。執行：node --test 'scripts/**/*.test.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authHeaders, formatIssues, parseArgs, readEnv, summaryLine } from './run.js'

test('參數：預設讀 _private 的追蹤表；--check 只檢查不寫入；也可以指定別的檔案', () => {
  const d = parseArgs([])
  assert.equal(d.check, false)
  assert.match(d.file, /_private[\\/]設定檔[\\/]案件追蹤表_0915-1013\.xlsx$/)
  assert.equal(parseArgs(['--check']).check, true)
  assert.equal(parseArgs(['範例.xlsx', '--check']).file.endsWith('範例.xlsx'), true)
  assert.throws(() => parseArgs(['--write-all']), /看不懂的參數/)
})

test('環境變數：網址與管理金鑰都要有；金鑰不會出現在錯誤訊息裡（TECH-03）', () => {
  assert.deepEqual(readEnv({ SUPABASE_URL: 'http://127.0.0.1:54321/', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_x' }), {
    url: 'http://127.0.0.1:54321',
    key: 'sb_secret_x',
  })
  assert.throws(() => readEnv({ SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_x' }), (e) => /SUPABASE_URL/.test(e.message) && !e.message.includes('sb_secret_x'))
  assert.throws(() => readEnv({ SUPABASE_URL: 'http://x' }), /SUPABASE_SERVICE_ROLE_KEY/)
})

test('請求標頭：新式金鑰只放 apikey；舊式（JWT）另外放 Authorization', () => {
  assert.deepEqual(authHeaders('sb_secret_x'), { apikey: 'sb_secret_x' })
  assert.deepEqual(authHeaders('eyJabc'), { apikey: 'eyJabc', Authorization: 'Bearer eyJabc' })
})

test('結果一句話：新增 N、略過 N（Mindy 展示用）', () => {
  assert.equal(summaryLine({ inserted: 15, skipped: 0 }), '新增 15、略過 0')
  assert.equal(summaryLine({ inserted: 0, skipped: 15 }), '新增 0、略過 15')
})

test('錯誤與警告：每列寫出列號、欄位、原因', () => {
  assert.deepEqual(formatIssues([{ sheet: '案件追蹤', row: 4, field: '階段', reason: '「洽談」不是系統的階段' }]), [
    '  案件追蹤 第 4 列［階段］「洽談」不是系統的階段',
  ])
  assert.deepEqual(formatIssues([{ sheet: '案件追蹤', row: null, field: null, reason: '找不到分頁' }]), ['  案件追蹤 找不到分頁'])
})
