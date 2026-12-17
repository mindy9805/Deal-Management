// 步驟 3 里程碑 3-c 驗收：12 案整條流程（讀檔 → AI 抄句子 → 規則 → 判定 → 存版本 → 確認 → 鎖試算），走真的登入、真的函式、真的資料庫。
// 規則：REQ-01、REQ-02、REQ-11、REQ-14、LEAD-01、LEAD-02、PERM-02、PERM-03、STG-03、DEMO-02、NFR-01；設計 AC-1、AC-7～AC-11、INV-3、INV-6、INV-7
//
// 只在本機跑，會寫入本機資料庫，不跟著 node --test 一起跑。步驟：
//   1. supabase db reset            （回到 seed.sql 的虛構公司 T1～T3）
//   2. node --test tests/acceptance/requirement.js
//   3. supabase db reset            （清掉測試留下的資料）
// AI 用「人工標註」假的回答（AI 準不準是 3-b 的 AC-6，要在自己的終端機用真的金鑰跑）；這裡驗的是存版本、確認、鎖試算與權限。
// 素材與設定檔來自 _private/（只在組員電腦，不進 git）；這支程式不放任何素材內容、公司名或人名（TECH-03）。沒有 _private/ 時整份跳過。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseConfigBook } from '../../supabase/functions/config-import/config-book.js'
import { parseEmail } from '../../supabase/functions/material-import/email.js'
import { parseText } from '../../supabase/functions/material-import/text.js'
import { createRequirementData } from '../../supabase/functions/requirement/data.js'
import { materialText } from '../../supabase/functions/requirement/extract.js'
import { handleRequirement } from '../../supabase/functions/requirement/handlers.js'
import { readXlsx, toBook } from '../helpers/read-xlsx.js'

const root = fileURLToPath(new URL('../../_private/', import.meta.url))
const annotation = join(root, '測試需求單/步驟3/cases.mjs')
const skip = !existsSync(annotation) || !existsSync(join(root, '設定檔')) || !existsSync(join(root, '素材')) ? '沒有 _private/ 的人工標註、設定檔或素材（只在組員電腦）' : false
const mod = skip ? null : await import(pathToFileURL(annotation).href)
const CASES = skip ? [] : mod.default
const OWN = skip ? {} : mod.OWN

const local = skip ? {} : JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString())
const { API_URL: URL_, PUBLISHABLE_KEY: KEY, SECRET_KEY: ADMIN } = local

async function http(path, { key = KEY, token, method = 'POST', body, headers = {} } = {}) {
  const res = await fetch(`${URL_}${path}`, { method, headers: { apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, data: await res.json().catch(() => null) }
}
async function login(email) {
  const link = await http('/auth/v1/admin/generate_link', { key: ADMIN, body: { type: 'magiclink', email } })
  const session = await http('/auth/v1/verify', { body: { type: link.data?.verification_type, token_hash: link.data?.hashed_token } })
  assert.ok(session.data?.access_token, `本機登入失敗：${email}`)
  return session.data.access_token
}
const insert = async (table, rows) => {
  const r = await http(`/rest/v1/${table}`, { key: ADMIN, body: rows, headers: { Prefer: 'return=representation' } })
  assert.ok(r.status < 300, `寫入 ${table} 失敗：${JSON.stringify(r.data)}`)
  return r.data
}
const admin = async (path) => (await http(`/rest/v1/${path}`, { key: ADMIN, method: 'GET' })).data
const rpc = (token, name, body) => http(`/rest/v1/rpc/${name}`, { token, body })
const jwtSub = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub

// 這一輪用的虛構公司代碼（每次不同，重跑不會撞到上一次留下的資料）
const CODE = 'Q' + String(Date.now()).slice(-7)
const email = (who) => `${CODE.toLowerCase()}-${who}@example.test`
const sha = (s) => createHash('sha256').update(s).digest('hex')

const S = { person: {}, token: {}, cfg: {}, caseRow: {}, version: {}, asked: 0 }

function load(m) {
  const bytes = new Uint8Array(readFileSync(join(root, '素材', m.path)))
  const dir = m.path.split('/')[1]
  const r = m.file_name.endsWith('.eml') ? parseEmail(bytes, { ownDomain: OWN[dir] }) : parseText(bytes, { fileName: m.file_name, baseDate: '2026-10-14' })
  assert.ok(r.ok, `${m.file_name} 讀不進來：${JSON.stringify(r.error)}`)
  return { kind: r.kind, file_name: m.file_name, date: r.date, content: r.content }
}

// 假的 AI：只回人工標註的句子（AI 不算數字，CORE-03）；沒有標註的素材回空
const answers = new Map()
const provider = { model: 'fake-annotation', ask: async ({ text }) => { S.asked++; return { candidates: (answers.get(text) ?? []).map((c) => ({ shares: null, same_as: null, choice: null, ...c })) } } }
const db = skip ? null : createRequirementData({ url: URL_, anonKey: KEY, serviceKey: ADMIN })
const run = (who, args) => handleRequirement({ db, provider }, S.token[who], args)

before(async () => {
  if (skip) return
  await insert('clients', [{ code: CODE, name: '驗收用虛構公司', industry: '示範', config_file: '示範設定', domain: `${CODE.toLowerCase()}.example.test` }])
  const people = await insert('people', [['sales', '業務', 'sales'], ['sales2', '另一位業務', 'sales'], ['manager', '主管', 'manager'], ['gm', '總經理', 'gm']].map(([who, name, role]) => ({ client_code: CODE, name, system_role: role, email: email(who), active: true })))
  const idOf = Object.fromEntries(people.map((p) => [p.email, p.id]))
  for (const who of ['sales', 'sales2', 'manager', 'gm']) {
    S.person[who] = idOf[email(who)]
    S.token[who] = await login(email(who))
  }
  S.token.other = await login('t1-sales@example.test') // 別家公司的業務（seed.sql 的虛構公司 T1）

  const batch = (await insert('material_batches', [{ client_code: CODE, total: 99, done: 99, status: 'done' }]))[0]
  for (const file of new Set(CASES.map((k) => k.config))) {
    const book = parseConfigBook(toBook(readXlsx(join(root, '設定檔', file))))
    assert.deepEqual(book.errors, [])
    S.cfg[file] = (await insert('industry_configs', [{ client_code: CODE, config_name: file.replace(/\.xlsx$/i, ''), version_no: 1, status: 'active', content: book.content }]))[0].id
  }
  let n = 0
  for (const k of CASES) {
    const row = (await insert('cases', [{ client_code: CODE, case_no: `${CODE}-2610-${String(++n).padStart(3, '0')}`, customer_name: `驗收案${n}`, owner_person_id: S.person.sales, industry_config_id: S.cfg[k.config] }]))[0]
    S.caseRow[k.name] = row
    for (const m of k.materials) {
      const loaded = load(m)
      await insert('materials', [{ client_code: CODE, batch_id: batch.id, kind: loaded.kind, file_name: loaded.file_name, material_date: loaded.date, sha256: sha(`${CODE}|${m.path}`), status: 'done', case_id: row.id, assign_status: 'auto', content: loaded.content }])
      answers.set(materialText({ kind: loaded.kind, content: loaded.content }), m.candidates)
    }
  }
})

const latest = async (caseId) => (await admin(`requirement_versions?select=*&case_id=eq.${caseId}&order=version_no.desc&limit=1`))[0]
const conflictsOf = async (versionId) => await admin(`conflicts?select=field_code,candidates,adopted&requirement_version_id=eq.${versionId}&order=field_code.asc`)
const ready = async (who, caseId) => (await rpc(S.token[who], 'calc_ready', { p_case_id: caseId })).data
// 資料庫裡的版本 → 人工標註比對用的樣子
const asRequirement = (v, conflicts) => ({ verdict: v.lead_status === 'lead' ? 'lead' : 'incomplete', missing: v.missing, fields: v.field_values, conflicts: conflicts.map((c) => ({ field_code: c.field_code, adopted: c.adopted, dropped: c.candidates })) })

test('12 案整條流程：整理 → 存版本，判定、缺項、衝突、約值、選項外都和人工標註相同；線索 7、待補 5（AC-1、AC-01）', { skip }, async () => {
  let lead = 0
  for (const k of CASES) {
    const row = S.caseRow[k.name]
    const r = await run('sales', { action: 'build', case_no: row.case_no })
    assert.equal(r.status, 200, `${k.name}：${JSON.stringify(r.body)}`)
    assert.equal(r.body.created, true)
    assert.equal(r.body.version_no, 1)
    const v = await latest(row.id)
    assert.equal(v.status, 'pending', `${k.name}：新版本一律待確認（REQ-11）`)
    assert.deepEqual(mod.diffs(k, asRequirement(v, await conflictsOf(v.id))), [], k.name)
    S.version[k.name] = v
    if (v.lead_status === 'lead') lead++
    // 案件狀態跟著判定（R-9）
    const status = (await admin(`cases?select=status&id=eq.${row.id}`))[0].status
    assert.equal(status, v.lead_status === 'lead' ? '進行中' : '待補資料', k.name)
  }
  assert.equal(lead, 7, '線索 7')
  assert.equal(CASES.length - lead, 5, '待補 5')
})

test('剛整理好的需求單都是待確認：不能試算（INV-3）', { skip }, async () => {
  for (const k of CASES) {
    const r = await ready('sales', S.caseRow[k.name].id)
    assert.equal(r.ready, false, k.name)
    assert.ok(r.reasons.includes('not_confirmed'), k.name)
  }
})

test('權限：別人不能整理、不能確認（AC-9、INV-7、PERM-02、PERM-03）', { skip }, async () => {
  const row = S.caseRow[CASES[0].name]
  const v = S.version[CASES[0].name]
  for (const who of ['sales2', 'manager', 'gm', 'other']) {
    const c = await rpc(S.token[who], 'confirm_requirement', { p_version_id: v.id })
    assert.equal(c.status, 403, `${who} 不能確認`)
    assert.equal(c.data.code, '42501')
  }
  for (const who of ['sales2', 'manager', 'gm']) assert.equal((await run(who, { action: 'build', case_no: row.case_no })).status, 403, `${who} 不能整理`)
  assert.equal((await run('other', { action: 'build', case_no: row.case_no })).status, 404, '別家公司的人看不到這個案件')
  assert.equal((await ready('other', row.id)).reasons[0], 'no_requirement', '別家公司的人看不到需求單')
  assert.equal((await latest(row.id)).status, 'pending', '被擋下的沒有改動')
  const anon = await http('/rest/v1/rpc/confirm_requirement', { body: { p_version_id: v.id } })
  assert.equal(anon.status, 401, '沒登入不能確認')
  // 待指派的案件：沒有人能確認
  const orphan = (await insert('cases', [{ client_code: CODE, case_no: `${CODE}-2610-900`, customer_name: '待指派案', owner_person_id: null }]))[0]
  const saved = await http('/rest/v1/rpc/save_requirement_version', { key: ADMIN, body: { p_case_id: orphan.id, p_requirement: { field_values: {}, lead_status: 'lead', missing: [], blockers: [], conflicts: [] }, p_input_hash: 'orphan', p_expected_version_no: null, p_actor: null, p_login: null, p_changes: null } })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  assert.equal((await rpc(S.token.sales, 'confirm_requirement', { p_version_id: saved.data.version_id })).status, 403, '待指派的案件沒有人能確認')
  // 登入的人不能直接呼叫存版本函式，也不能直接寫表
  assert.equal((await rpc(S.token.sales, 'save_requirement_version', { p_case_id: row.id, p_requirement: {}, p_input_hash: 'x', p_expected_version_no: null, p_actor: null, p_login: null, p_changes: null })).status, 403)
  const direct = await http('/rest/v1/requirement_versions', { token: S.token.sales, body: { client_code: CODE, case_id: row.id, version_no: 99, status: 'confirmed', field_values: {} } })
  assert.equal(direct.status, 403, '登入的人不能直接新增需求單')
})

test('確認 → 可以試算；同樣內容重整 → 仍是已確認、不問 AI；有擋試算的原因時確認了也不能試算（AC-8、AC-7、INV-3、INV-6）', { skip }, async () => {
  for (const k of CASES) {
    const row = S.caseRow[k.name]
    const v = S.version[k.name]
    const c = await rpc(S.token.sales, 'confirm_requirement', { p_version_id: v.id })
    assert.equal(c.status, 200, `${k.name}：${JSON.stringify(c.data)}`)
    assert.equal(c.data.status, 'confirmed')
    const r = await ready('sales', row.id)
    // 三個條件都成立才放行：已確認、是線索、沒有擋住的原因（缺項的需求單可以確認，但試算繼續鎖著，Q-071-4）
    const expected = v.lead_status === 'lead' && v.blockers.length === 0
    assert.equal(r.ready, expected, `${k.name}：${JSON.stringify(r)}`)
    if (v.lead_status !== 'lead') assert.deepEqual(r.reasons, ['not_lead'], k.name)
    if (v.lead_status === 'lead' && v.blockers.length) assert.deepEqual(r.reasons, ['blocked'], k.name)
  }
  const before = S.asked
  for (const k of CASES) {
    const again = await run('sales', { action: 'build', case_no: S.caseRow[k.name].case_no })
    assert.equal(again.body.created, false, `${k.name}：同樣內容重整不產生新版本`)
    assert.equal((await latest(S.caseRow[k.name].id)).status, 'confirmed', `${k.name}：仍是已確認`)
  }
  assert.equal(S.asked, before, '重整時 AI 一次都沒有再問（靠資料庫裡的 AI 快取，NFR-01）')
  assert.ok(CASES.some((k) => S.version[k.name].lead_status === 'lead' && S.version[k.name].blockers.length === 0), '至少有一案可以試算')
})

test('手動修改 → 新版本待確認、不能試算；異動紀錄有前後值與登入帳號；加一份素材 → 也回到待確認；拿舊版本按確認被擋下（AC-8～AC-10）', { skip }, async () => {
  const k = CASES[0]
  const row = S.caseRow[k.name]
  const cfgContent = (await admin(`industry_configs?select=content&id=eq.${S.cfg[k.config]}`))[0].content
  const field = cfgContent.fields.find((f) => f.type === '數字' && S.version[k.name].field_values[f.code]?.basis === 'material' && typeof S.version[k.name].field_values[f.code].value === 'number')
  assert.ok(field, '找一個素材來的數字欄位來改')
  const old = S.version[k.name].field_values[field.code].value
  const saved = await run('sales', { action: 'save', case_no: row.case_no, version_no: 1, changes: [{ field_code: field.code, value_text: String(old + 1) }] })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.version_no, 2)
  const v2 = await latest(row.id)
  assert.equal(v2.status, 'pending')
  assert.equal(v2.field_values[field.code].value, old + 1)
  assert.equal(v2.field_values[field.code].basis, 'manual')
  assert.equal(v2.created_by_person_id, S.person.sales)
  assert.deepEqual((await ready('sales', row.id)).reasons, ['not_confirmed'], '改一欄就回到待確認、不能試算')
  assert.equal((await admin(`requirement_versions?select=status&id=eq.${S.version[k.name].id}`))[0].status, 'confirmed', '第 1 版仍是已確認、內容不變')

  const edits = await admin(`audit_logs?select=from_value,to_value,detail,login_user_id,login_email,acting_person_id&entity_id=eq.${v2.id}&action=eq.edit`)
  assert.deepEqual(edits, [{ from_value: String(old), to_value: String(old + 1), detail: { field_code: field.code, version_no: 2 }, login_user_id: jwtSub(S.token.sales), login_email: email('sales'), acting_person_id: S.person.sales }], '手動修改的異動紀錄（AC-10）')
  const confirmed = await admin(`audit_logs?select=from_value,to_value,login_email,acting_person_id&entity_id=eq.${S.version[k.name].id}&action=eq.status`)
  assert.deepEqual(confirmed, [{ from_value: 'pending', to_value: 'confirmed', login_email: email('sales'), acting_person_id: S.person.sales }], '確認的異動紀錄')
  const v1 = (await admin(`requirement_versions?select=confirmed_by_person_id,confirmed_at,version_no&id=eq.${S.version[k.name].id}`))[0]
  assert.equal(v1.confirmed_by_person_id, S.person.sales)
  assert.ok(v1.confirmed_at)
  assert.equal(v1.version_no, 1)

  // 看到舊版本、有人先改過 → 擋下請重新整理
  const stale = await run('sales', { action: 'save', case_no: row.case_no, version_no: 1, changes: [{ field_code: field.code, value_text: String(old + 2) }] })
  assert.equal(stale.status, 409)
  const oldConfirm = await rpc(S.token.sales, 'confirm_requirement', { p_version_id: S.version[k.name].id })
  // PostgREST 把 40001 回成 HTTP 500；前端看錯誤代碼 40001 就知道是「有新版本」（後端函式的 handlers.js 會翻成 409）
  assert.ok(oldConfirm.status >= 400, '拿舊版本按確認被擋下')
  assert.equal(oldConfirm.data.code, '40001')

  // 確認第 2 版，再加一份素材 → 整理出第 3 版、待確認
  assert.equal((await rpc(S.token.sales, 'confirm_requirement', { p_version_id: v2.id })).status, 200)
  const confirmedReady = await ready('sales', row.id)
  assert.equal(confirmedReady.ready, true)
  const batch = (await admin(`material_batches?select=id&client_code=eq.${CODE}&limit=1`))[0]
  await insert('materials', [{ client_code: CODE, batch_id: batch.id, kind: 'note', file_name: '新增的筆記.txt', material_date: '2026-10-13', sha256: sha(`${CODE}|new`), status: 'done', case_id: row.id, assign_status: 'auto', content: { text: '又補了一份沒有新資訊的筆記' } }])
  const rebuilt = await run('sales', { action: 'build', case_no: row.case_no })
  assert.equal(rebuilt.status, 200, JSON.stringify(rebuilt.body))
  assert.equal(rebuilt.body.created, true, '加了一份素材：產生新版本')
  assert.equal(rebuilt.body.version_no, 3)
  const v3 = await latest(row.id)
  assert.equal(v3.status, 'pending')
  assert.equal(v3.field_values[field.code].value, old + 1, '業務改過的值保留（Q-071-3 選 A）')
  assert.deepEqual((await ready('sales', row.id)).reasons, ['not_confirmed'], '加一份素材也回到待確認、不能試算')
})

test('一份素材的 AI 失敗：整案不產生新版本，說是哪一份（AC-11）', { skip }, async () => {
  const k = CASES[1]
  const row = S.caseRow[k.name]
  const batch = (await admin(`material_batches?select=id&client_code=eq.${CODE}&limit=1`))[0]
  await insert('materials', [{ client_code: CODE, batch_id: batch.id, kind: 'note', file_name: '會失敗的筆記.txt', material_date: '2026-10-13', sha256: sha(`${CODE}|fail`), status: 'done', case_id: row.id, assign_status: 'auto', content: { text: '這份筆記 AI 會失敗' } }])
  const before = (await admin(`requirement_versions?select=id&case_id=eq.${row.id}`)).length
  // 這一份筆記的 AI 一律失敗，其他照人工標註回答
  const { AiError } = await import('../../supabase/functions/_shared/ai/index.js')
  const bad = { model: 'fake-annotation', ask: async ({ text }) => { if (text.includes('AI 會失敗')) throw new AiError('temporary', 'AI 暫時不能用'); return { candidates: (answers.get(text) ?? []).map((c) => ({ shares: null, same_as: null, choice: null, ...c })) } } }
  const r = await handleRequirement({ db, provider: bad }, S.token.sales, { action: 'build', case_no: row.case_no })
  assert.equal(r.status, 502)
  assert.match(r.body.error, /會失敗的筆記\.txt/)
  assert.equal((await admin(`requirement_versions?select=id&case_id=eq.${row.id}`)).length, before, '沒有產生新版本')
})
