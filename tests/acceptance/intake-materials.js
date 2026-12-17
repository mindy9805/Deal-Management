// 步驟 2 里程碑 2-b 驗收：26 份真素材、真的外部 AI，從上傳到歸戶走完，和預期結果逐份比對（設計 AC-1、AC-6）。
// 規則：INT-01～INT-06、INT-11、PERM-02、NFR-01。素材與預期結果只在組員電腦、不進 repo（TECH-03），這裡不寫任何素材內容。
// 改提示詞或換模型之後要重跑。對不上時不改預期結果，先看 AI 抄了什麼（下面會印出來）。
//
// 只在本機跑，會問 AI 約 22 次。步驟：
//   1. supabase db reset，再匯入 _private/seed/roster.sql（三家與 15 人）
//   2. 用 scripts/legacy-import/run.js 對本機匯入 15 筆既有案件
//   3. supabase functions serve（另開一個終端機）
//   4. node --test tests/acceptance/intake-materials.js
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const at = (path) => fileURLToPath(new URL(`../../_private/${path}`, import.meta.url))
const EXPECTED = at('測試素材/步驟2/預期結果.json')
const ROOT = at('素材/訪談素材_0915-1013')
const skip = [EXPECTED, ROOT].every(existsSync) ? false : '沒有 _private/ 的素材（只在組員電腦）'
const want = skip ? null : JSON.parse(readFileSync(EXPECTED, 'utf8'))
const local = skip ? {} : JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString())

let token
async function http(path, { key = local.PUBLISHABLE_KEY, auth = token, method = 'POST', body, headers = {} } = {}) {
  const raw = body instanceof Uint8Array
  const res = await fetch(`${local.API_URL}${path}`, {
    method,
    headers: { apikey: key, ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  })
  const data = await res.json().catch(() => null)
  assert.ok(res.ok, `${path} ${res.status} ${JSON.stringify(data)}`)
  return data
}
const admin = (path, options = {}) => http(`/rest/v1/${path}`, { key: local.SECRET_KEY, auth: null, method: 'GET', ...options })
const wait = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000))

before(async () => {
  if (skip) return
  const link = await http('/auth/v1/admin/generate_link', { key: local.SECRET_KEY, auth: null, body: { type: 'magiclink', email: 'demo@example.test' } })
  token = (await http('/auth/v1/verify', { auth: null, body: { type: link.verification_type, token_hash: link.hashed_token } })).access_token
  const aliases = Object.entries(want.別名).flatMap(([client_code, list]) => list.map(([canonical_name, alias]) => ({ client_code, canonical_name, alias })))
  const have = (await admin('company_aliases?select=client_code,alias')).map((a) => a.client_code + a.alias)
  const add = aliases.filter((a) => !have.includes(a.client_code + a.alias))
  if (add.length) await http('/rest/v1/company_aliases', { key: local.SECRET_KEY, auth: null, body: add, headers: { Prefer: 'return=representation' } })
})

for (const code of ['LY', 'NX', 'MQ']) {
  test(`${code}：真的 AI 認人之後，案件、略過、待指定都和預期相同（AC-1、AC-6）`, { skip }, async (t) => {
    const [seller] = await admin(`people?select=id&client_code=eq.${code}&system_role=eq.sales&order=name&limit=1`)
    await http('/rest/v1/rpc/switch_identity', { body: { p_person_id: seller.id } })
    const fn = (action, body, headers = {}) => http('/functions/v1/material-import', { body, headers: { 'x-action': action, 'x-client-code': code, ...headers } })
    const folder = join(ROOT, want.公司[code].name)
    const files = readdirSync(folder).filter((f) => /\.(txt|eml)$/.test(f))
    const { batch_id } = await fn('start', { total: files.length })
    for (const f of files) {
      await fn('upload', new Uint8Array(readFileSync(join(folder, f))), { 'x-batch-id': batch_id, 'x-file-name': encodeURIComponent(f.normalize('NFC')), 'Content-Type': 'application/octet-stream' })
    }
    for (let i = 0, r = { remaining: 1 }; r.remaining; i++) {
      assert.ok(i < 30, '一直做不完')
      r = await fn('run', i ? {} : { batch_id })
      if (r.stop) t.diagnostic(`暫停：${JSON.stringify(r)}`)
      if (r.stop) await wait(Math.min(r.wait_seconds ?? 10, 65))
    }

    const rows = await http('/rest/v1/materials?select=*&order=file_name', { method: 'GET' })
    const cases = await http('/rest/v1/cases?select=*&order=case_no', { method: 'GET' })
    const name = new Map(rows.map((r) => [r.id, r.file_name]))
    const no = new Map(cases.map((c) => [c.id, c.case_no]))
    for (const r of rows) t.diagnostic(`${r.file_name}｜${r.status}｜${r.skip_reason ?? r.assign_status}｜${no.get(r.case_id) ?? '—'}｜AI：${JSON.stringify(r.identity)}`)

    const mine = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => rows.some((r) => r.file_name === k) || k.startsWith(code)))
    assert.equal(rows.length, files.length)
    assert.deepEqual(
      Object.fromEntries(cases.filter((c) => !c.is_imported).map((c) => [c.case_no, [c.customer_name, ...rows.filter((r) => r.status === 'done' && r.case_id === c.id).map((r) => r.file_name).sort()]])),
      Object.fromEntries(Object.entries(mine(want.cases)).map(([k, [customer, ...list]]) => [k, [customer, ...list.sort()]])),
    )
    assert.deepEqual(Object.fromEntries(rows.filter((r) => r.status === 'skipped').map((r) => [r.file_name, r.duplicate_of ? `duplicate:${name.get(r.duplicate_of)}` : r.skip_reason])), mine(want.略過))
    assert.deepEqual(Object.fromEntries(rows.filter((r) => r.assign_status === 'pending').map((r) => [r.file_name, [r.assign_reason.code, ...r.assign_reason.candidates.map((c) => no.get(c.case_id))]])), mine(want.待指定))
    assert.deepEqual(cases.filter((c) => !c.is_imported && /待確認/.test(c.note ?? '')).map((c) => c.case_no), want.名稱待確認.filter((n) => n.startsWith(code)))
    for (const [file, caseNo] of Object.entries(mine(want.備註))) assert.ok(cases.find((c) => c.case_no === caseNo).note.includes(file))
    assert.ok(cases.filter((c) => !c.is_imported).every((c) => !c.owner_person_id), '新案都是待指派（FUP-02）')
  })
}
