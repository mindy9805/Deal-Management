// 後端函式 requirement 的流程測試（REQ-11、FLOW-03、PERM-02、PERM-03、CORE-03、NFR-01；設計 R-9、AC-8、AC-9、AC-11、Q-071-3、Q-071-4）。
// 假的資料庫（記憶體，照資料庫函式的規則：同指紋不產生新版、版本號不對擋下）＋假的 AI（只回標好的句子）。
// 資料庫函式本身的權限與鎖，由 supabase/tests/database/requirement.test.sql 驗。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AiError } from '../_shared/ai/index.js'
import { RequirementDataError, SYSTEM } from './data.js'
import { buildCaseAsSystem, handleRequirement } from './handlers.js'
import { FICTION } from './rules/fiction.fixture.js'

// 登入權杖：只有中間那段的 sub 有意義（真的權杖由 Supabase 驗過，whoami 成功就代表驗過）
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const TOKEN = `${b64({ alg: 'none' })}.${b64({ sub: 'user-1' })}.sig`

const OWNER = '0c000000-0000-4000-8000-0000000000a1'
const CASE = { id: 'case-1', client_code: 'RA', owner_person_id: OWNER, industry_config_id: null, status: '進行中' }
const TEXT_A = '店名甲花店，聯絡人陳小姐，12/1 要送，預算五萬元，玫瑰，宅配，30 束，要花瓶'
const TEXT_B = '預算改成七萬元'
const TEXT_C = '店名甲花店，12/1 要送，預算五萬元，玫瑰，宅配，30 束，要花瓶' // 沒講聯絡人
const note = (id, text, date = '2026-10-05') => ({ id, kind: 'note', file_name: `筆記_${id}.txt`, material_date: date, sha256: `sha-${id}`, content: { text }, suspicious: false })
const pickText = (text, value, extra = {}) => ({ excerpt: text.slice(text.indexOf(value)).slice(0, value.length), value_text: value, speaker: 'customer', is_guess: false, shares: null, same_as: null, choice: null, ...extra })
const ANSWERS = {
  [TEXT_A]: [
    { field_code: 'shop', ...pickText(TEXT_A, '甲花店') }, { field_code: 'boss', ...pickText(TEXT_A, '陳小姐') }, { field_code: 'when', ...pickText(TEXT_A, '12/1') },
    { field_code: 'money', ...pickText(TEXT_A, '五萬元') }, { field_code: 'kind', ...pickText(TEXT_A, '玫瑰', { choice: '玫瑰' }) },
    { field_code: 'ship', ...pickText(TEXT_A, '宅配', { choice: '宅配' }) }, { field_code: 'stems_b', ...pickText(TEXT_A, '30 束') },
    { field_code: 'vase', ...pickText(TEXT_A, '要花瓶', { choice: '是' }) },
  ],
  [TEXT_B]: [{ field_code: 'money', ...pickText(TEXT_B, '七萬元') }],
  [TEXT_C]: [
    { field_code: 'shop', ...pickText(TEXT_C, '甲花店') }, { field_code: 'when', ...pickText(TEXT_C, '12/1') }, { field_code: 'money', ...pickText(TEXT_C, '五萬元') },
    { field_code: 'kind', ...pickText(TEXT_C, '玫瑰', { choice: '玫瑰' }) }, { field_code: 'ship', ...pickText(TEXT_C, '宅配', { choice: '宅配' }) },
    { field_code: 'stems_b', ...pickText(TEXT_C, '30 束') }, { field_code: 'vase', ...pickText(TEXT_C, '要花瓶', { choice: '是' }) },
  ],
}

// 假的資料庫：照 save_requirement_version 的規則，記下每次呼叫
function makeDb(over = {}) {
  const s = { versions: [], calls: [], conflicts: new Map(), cache: new Map(), materials: [note('m1', TEXT_A)], who: { person: { id: OWNER, name: '業務一' }, client: { code: 'RA' }, role: 'sales', login_email: 'ra-s1@example.test' }, caseRow: CASE, config: { id: 'cfg-1', config_name: '示範', content: FICTION }, baseDate: '2026-10-14', ...over }
  const db = {
    state: s,
    whoami: async () => s.who,
    readCase: async (_t, caseNo, clientCode) => (s.caseRow && caseNo === 'RA-2610-001' && clientCode === s.caseRow.client_code ? s.caseRow : null),
    readMaterials: async () => s.materials,
    readConfig: async () => s.config,
    readLatestCalc: async () => s.calc ?? null,
    readActiveConfig: async () => s.active ?? null,
    readLatest: async () => s.versions.at(-1) ?? null,
    readConflicts: async (_t, versionId) => s.conflicts.get(versionId) ?? [],
    readBaseDate: async () => s.baseDate,
    aiCache: () => ({ get: async (k) => s.cache.get(JSON.stringify(k)) ?? null, put: async (k, o) => void s.cache.set(JSON.stringify(k), o) }),
    saveVersion: async (body) => {
      s.calls.push(body)
      if (s.failSave) throw s.failSave
      const last = s.versions.at(-1)
      if (body.p_expected_version_no != null && body.p_expected_version_no !== (last?.version_no ?? 0)) throw new RequirementDataError(409, { code: '40001', message: 'x' })
      if (last && last.input_hash === body.p_input_hash) return { created: false, version_id: last.id, version_no: last.version_no, status: last.status }
      const v = { id: `v${s.versions.length + 1}`, version_no: (last?.version_no ?? 0) + 1, status: 'pending', input_hash: body.p_input_hash, field_values: body.p_requirement.field_values, lead_status: body.p_requirement.lead_status, industry_config_id: body.p_requirement.industry_config_id }
      s.versions.push(v)
      s.conflicts.set(v.id, body.p_requirement.conflicts)
      return { created: true, version_id: v.id, version_no: v.version_no, status: 'pending' }
    },
  }
  return db
}
function makeProvider(answers = ANSWERS) {
  const provider = { model: 'fake', asked: 0, ask: async ({ text }) => { provider.asked++; if (provider.fail) throw provider.fail; const hit = Object.entries(answers).find(([k]) => text.includes(k)); return { candidates: hit ? hit[1] : [] } } }
  return provider
}
const call = (db, provider, args, token = TOKEN) => handleRequirement({ db, provider }, token, args)
const build = (db, provider) => call(db, provider, { action: 'build', case_no: 'RA-2610-001' })

// ── 誰能呼叫（PERM-02、PERM-03） ──
test('沒有登入、參數不對、找不到案件：擋下，不碰資料', async () => {
  const db = makeDb()
  assert.equal((await call(db, makeProvider(), { action: 'build', case_no: 'RA-2610-001' }, '')).status, 401)
  assert.equal((await call(db, makeProvider(), { action: 'x', case_no: 'RA-2610-001' })).status, 400)
  assert.equal((await call(db, makeProvider(), { action: 'build', case_no: '  ' })).status, 400)
  assert.equal((await call(db, makeProvider(), { action: 'build', case_no: 'NO-SUCH' })).status, 404)
  db.state.who = { person: null, client: null }
  assert.equal((await build(db, makeProvider())).status, 403)
  assert.equal(db.state.calls.length, 0)
})

test('不是負責業務（同公司其他人、業務主管、總經理）不能整理也不能修改（AC-9、INV-7）', async () => {
  for (const [id, role] of [['other-sales', 'sales'], ['mgr', 'manager'], ['gm', 'gm']]) {
    const db = makeDb()
    db.state.who = { person: { id }, client: { code: 'RA' }, role, login_email: 'x@example.test' }
    const p = makeProvider()
    assert.equal((await build(db, p)).status, 403, role)
    assert.equal((await call(db, p, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [] })).status, 403, role)
    assert.equal(db.state.calls.length, 0)
    assert.equal(p.asked, 0, '擋下的不呼叫 AI')
  }
  const db = makeDb({ caseRow: { ...CASE, owner_person_id: null } })
  assert.equal((await build(db, makeProvider())).status, 403, '待指派的案件沒有人能整理')
})

test('負責業務是業務主管本人也可以（負責業務可以是業務或業務主管）', async () => {
  const db = makeDb()
  db.state.who = { person: { id: OWNER }, client: { code: 'RA' }, role: 'manager', login_email: 'm@example.test' }
  assert.equal((await build(db, makeProvider())).status, 200)
})

// ── 整理需求單（build） ──
test('整理：讀素材 → AI 只抄句子 → 規則換算判定 → 存新版本，AI 沒有回數字（CORE-03）', async () => {
  const db = makeDb()
  const provider = makeProvider()
  const r = await build(db, provider)
  assert.equal(r.status, 200)
  assert.equal(r.body.ok, true)
  assert.equal(r.body.created, true)
  assert.equal(r.body.version_no, 1)
  assert.equal(r.body.lead_status, 'lead')
  assert.equal(provider.asked, 1)
  const c = db.state.calls[0]
  assert.equal(c.p_case_id, 'case-1')
  assert.equal(c.p_actor, OWNER)
  assert.equal(c.p_changes, null)
  assert.equal(c.p_expected_version_no, null)
  assert.equal(c.p_requirement.lead_status, 'lead')
  assert.equal(c.p_requirement.industry_config_id, 'cfg-1')
  assert.equal(c.p_requirement.field_values.money.value, 50000, '數字是程式換算的')
  assert.equal(c.p_requirement.field_values.when.value, '2026-12-01')
  assert.match(c.p_input_hash, /^[0-9a-f]{64}$/)
})

test('3-e：素材標為可疑 → 整理出的欄位標「來源：可疑信」，值與判定照常，衝突的採用值出處也標（SEC-02、R-10、AC-13）', async () => {
  const db = makeDb({ materials: [{ ...note('m1', TEXT_A), kind: 'email', suspicious: true }, note('m2', TEXT_B, '2026-10-09')] })
  const r = await build(db, makeProvider())
  assert.equal(r.body.lead_status, 'lead', '可疑信的需求資料照用，判定不變')
  const req = db.state.calls[0].p_requirement
  assert.equal(req.field_values.shop.suspicious_source, true)
  assert.equal(req.field_values.shop.value, '甲花店')
  assert.equal(req.field_values.money.value, 50000, '信的順位較高：可疑信的預算蓋掉較新的筆記')
  assert.equal(req.field_values.money.suspicious_source, true)
  const row = req.conflicts.find((c) => c.field_code === 'money')
  assert.equal(row.adopted.source.suspicious, true)
  assert.equal(row.candidates[0].source.suspicious, undefined)
})

test('3-e：沒有可疑信時，存進資料庫的內容裡沒有可疑的痕跡；指紋和素材沒有 suspicious 欄位時一樣（NFR-01、INV-6）', async () => {
  const hashOf = async (materials) => {
    const db = makeDb({ materials })
    await build(db, makeProvider())
    return db.state.calls[0]
  }
  const plain = await hashOf([note('m1', TEXT_A)])
  const noField = await hashOf([(({ suspicious: _s, ...rest }) => rest)(note('m1', TEXT_A))])
  assert.equal(plain.p_input_hash, noField.p_input_hash, '舊素材沒有這欄，已確認的需求單不會因為這次改動被鎖回去')
  assert.equal(JSON.stringify(plain.p_requirement).includes('"suspicious":true'), false)
  assert.equal(Object.values(plain.p_requirement.field_values).some((f) => f.suspicious_source), false)
})

test('3-e：素材後來被標成可疑（步驟 8）→ 指紋不同，重新整理會產生新版本、回到待確認，讓業務看到標記（SEC-02、R-9）', async () => {
  const db = makeDb()
  const provider = makeProvider()
  await build(db, provider)
  db.state.materials = [{ ...db.state.materials[0], suspicious: true }]
  const again = await build(db, provider)
  assert.equal(again.body.created, true)
  assert.equal(again.body.version_no, 2)
  assert.equal(db.state.versions[1].field_values.shop.suspicious_source, true)
})

test('3-e：業務改了來自可疑信的欄位 → 那一欄是業務自己填的，不再標可疑；沒改的欄位照標（SEC-02）', async () => {
  const db = makeDb({ materials: [{ ...note('m1', TEXT_A), suspicious: true }] })
  const provider = makeProvider()
  await build(db, provider)
  const r = await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'money', value_text: '六萬' }] })
  assert.equal(r.status, 200)
  const f = db.state.versions.at(-1).field_values
  assert.equal(f.money.basis, 'manual')
  assert.equal(f.money.suspicious_source, false)
  assert.equal(f.shop.suspicious_source, true)
})

test('同樣的素材與設定再整理一次：不呼叫 AI、不產生新版本（AC-8、NFR-01、INV-6）', async () => {
  const db = makeDb()
  const provider = makeProvider()
  await build(db, provider)
  const again = await build(db, provider)
  assert.equal(again.body.created, false)
  assert.equal(provider.asked, 1, '第二次靠快取，不再問 AI')
  assert.equal(db.state.versions.length, 1)
  assert.equal(db.state.calls[0].p_input_hash, db.state.calls[1].p_input_hash)
})

test('素材順序不同，指紋一樣；多一份素材，指紋不同（AC-8）', async () => {
  const hashOf = async (materials) => {
    const db = makeDb({ materials })
    await build(db, makeProvider())
    return db.state.calls[0].p_input_hash
  }
  const a = note('m1', TEXT_A)
  const b = note('m2', TEXT_B, '2026-10-09')
  assert.equal(await hashOf([a, b]), await hashOf([b, a]))
  assert.notEqual(await hashOf([a]), await hashOf([a, b]))
  assert.notEqual(await hashOf([a, b]), await hashOf([a, { ...b, material_date: '2026-10-10' }]), '素材日期不同，換算結果可能不同')
})

test('換了設定檔版本，指紋不同', async () => {
  const hashOf = async (config) => {
    const db = makeDb({ config })
    await build(db, makeProvider())
    return db.state.calls[0].p_input_hash
  }
  assert.notEqual(await hashOf({ id: 'cfg-1', content: FICTION }), await hashOf({ id: 'cfg-2', content: FICTION }))
})

test('一份素材的 AI 失敗：整案不產生新版本，說是哪一份（AC-11）', async () => {
  const db = makeDb({ materials: [note('m1', TEXT_A), note('m2', TEXT_B, '2026-10-09')] })
  const provider = makeProvider()
  provider.fail = new AiError('temporary', 'AI 暫時不能用')
  const r = await build(db, provider)
  assert.equal(r.status, 502)
  assert.equal(r.body.ok, false)
  assert.match(r.body.error, /筆記_m1\.txt/)
  assert.equal(r.body.failed[0].file_name, '筆記_m1.txt')
  assert.equal(db.state.calls.length, 0)
  assert.equal(db.state.versions.length, 0)
})

test('AI 太忙：告訴使用者稍後再試，也不產生新版本', async () => {
  const db = makeDb()
  const provider = makeProvider()
  provider.fail = new AiError('busy', 'AI 太忙或額度用完', 30)
  const r = await build(db, provider)
  assert.equal(r.status, 502)
  assert.match(r.body.error, /稍後/)
  assert.equal(db.state.calls.length, 0)
})

test('AI 失敗要寫進執行紀錄：案件、素材編號、種類、代碼；不寫檔名與內文（TECH-03）', async (t) => {
  const logged = t.mock.method(console, 'error', () => {})
  const db = makeDb({ caseRow: { ...CASE, case_no: 'RA-2610-001' } })
  const provider = makeProvider()
  provider.fail = new AiError('busy', 'AI 太忙或額度用完', 30, { status: 429, limit: 'day' })
  await build(db, provider)
  assert.equal(logged.mock.callCount(), 1)
  const line = logged.mock.calls[0].arguments.join(' ')
  for (const part of ['RA-2610-001', 'm1', 'busy', '429', 'day']) assert.ok(line.includes(part), part)
  assert.ok(!line.includes('.txt') && !line.includes(TEXT_A), line)
})

test('沒有素材、沒有設定檔：說清楚，不呼叫 AI', async () => {
  const provider = makeProvider()
  const empty = makeDb({ materials: [] })
  const r1 = await build(empty, provider)
  assert.equal(r1.status, 409)
  assert.match(r1.body.error, /素材/)
  const noConfig = makeDb({ config: null })
  const r2 = await build(noConfig, provider)
  assert.equal(r2.status, 409)
  assert.match(r2.body.error, /設定/)
  assert.equal(provider.asked, 0)
})

test('業務手動改過的欄位，新素材說法不同：保留業務的值、列衝突、標待確認（Q-071-3 選 A）', async () => {
  const db = makeDb()
  const provider = makeProvider()
  await build(db, provider)
  const saved = await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'money', value_text: '六萬' }] })
  assert.equal(saved.body.version_no, 2)
  db.state.materials = [note('m1', TEXT_A), note('m2', TEXT_B, '2026-10-09')]
  const r = await build(db, provider)
  assert.equal(r.body.version_no, 3)
  const v = db.state.versions.at(-1)
  assert.equal(v.field_values.money.value, 60000, '保留業務填的值')
  assert.equal(v.field_values.money.needs_check, true)
  const conflict = db.state.conflicts.get(v.id).find((c) => c.field_code === 'money')
  assert.equal(conflict.adopted.value, 60000)
  assert.ok(conflict.candidates.some((d) => d.value === 70000))
  // 再整理一次：素材、設定、手動值都沒變 → 不產生新版本（INV-6）
  const again = await build(db, provider)
  assert.equal(again.body.created, false)
})

test('業務手動改過之後再按「重新整理」：素材沒變就不產生新版本（儲存和整理算出的指紋一樣，INV-6）', async () => {
  const db = makeDb()
  const provider = makeProvider()
  await build(db, provider)
  await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'money', value_text: '六萬' }] })
  const again = await build(db, provider)
  assert.equal(again.body.created, false)
  assert.equal(db.state.versions.length, 2)
  assert.equal(db.state.calls.at(-1).p_input_hash, db.state.calls.at(-2).p_input_hash)
})

// ── 儲存修改（save） ──
test('儲存修改：程式換算 → 重新判定 → 存新版本，帶上看到的版本號、操作人、登入帳號、前後值（AC-10）', async () => {
  const db = makeDb()
  const provider = makeProvider()
  await build(db, provider)
  const r = await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'money', value_text: '六萬' }] })
  assert.equal(r.status, 200)
  assert.equal(r.body.created, true)
  assert.equal(r.body.version_no, 2)
  const c = db.state.calls.at(-1)
  assert.equal(c.p_expected_version_no, 1)
  assert.equal(c.p_actor, OWNER)
  assert.deepEqual(c.p_login, { user_id: 'user-1', email: 'ra-s1@example.test' })
  assert.deepEqual(c.p_changes, [{ field_code: 'money', from: 50000, to: 60000 }])
  assert.equal(c.p_requirement.field_values.money.value, 60000)
  assert.equal(c.p_requirement.field_values.money.basis, 'manual')
  assert.equal(c.p_requirement.lead_status, 'lead')
  assert.equal(provider.asked, 1, '儲存修改不再問 AI')
})

test('補上缺的必填欄位：重新判定，待補變線索（R-8）；有缺項也能存（Q-071-4 選 A）', async () => {
  const db = makeDb({ materials: [note('m1', TEXT_C)] })
  const provider = makeProvider()
  const first = await build(db, provider)
  assert.equal(first.body.lead_status, 'missing')
  assert.equal(db.state.calls[0].p_requirement.missing.some((m) => m.field_code === 'boss'), true)
  const r = await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'boss', value_text: '林小姐' }] })
  assert.equal(r.body.lead_status, 'lead')
  assert.deepEqual(db.state.calls.at(-1).p_requirement.missing, [])
})

test('儲存修改：舊的衝突帶到新版本，改過的欄位採用值換成業務的值', async () => {
  const db = makeDb({ materials: [note('m1', TEXT_A), note('m2', TEXT_B, '2026-10-09')] })
  const provider = makeProvider()
  await build(db, provider)
  assert.ok(db.state.conflicts.get('v1').some((c) => c.field_code === 'money'))
  await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'boss', value_text: '林小姐' }] })
  assert.deepEqual(db.state.conflicts.get('v2').map((c) => c.field_code), ['money'], '沒動的衝突原樣帶過去')
  await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 2, changes: [{ field_code: 'money', value_text: '六萬' }] })
  const money = db.state.conflicts.get('v3').find((c) => c.field_code === 'money')
  assert.equal(money.adopted.value, 60000)
})

test('儲存修改：看到的不是最新版 → 擋下請重新整理；欄位寫錯 → 說哪一欄；沒有變 → 不產生新版本', async () => {
  const db = makeDb()
  const provider = makeProvider()
  await build(db, provider)
  const calls = db.state.calls.length
  const old = await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 0, changes: [{ field_code: 'money', value_text: '六萬' }] })
  assert.equal(old.status, 409)
  assert.match(old.body.error, /重新整理/)
  const bad = await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'kind', value_text: '牡丹' }, { field_code: 'money', value_text: '很多' }] })
  assert.equal(bad.status, 400)
  assert.deepEqual(bad.body.errors.map((e) => e.field_code), ['kind', 'money'])
  const same = await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'money', value_text: '五萬元' }] })
  assert.equal(same.status, 200)
  assert.equal(same.body.created, false)
  assert.equal(db.state.calls.length, calls, '都沒有寫資料庫')
  const none = await call(db, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [] })
  assert.equal(none.body.created, false)
  const missing = await call(db, provider, { action: 'save', case_no: 'RA-2610-001', changes: [{ field_code: 'money', value_text: '六萬' }] })
  assert.equal(missing.status, 400, '一定要帶看到的版本號')
  const noVersion = makeDb({ materials: [] })
  assert.equal((await call(noVersion, provider, { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'money', value_text: '1' }] })).status, 409, '還沒有需求單不能存修改')
})

test('資料庫擋下的錯誤翻成白話：沒權限 403、版本過期 409、資料不對 400，其他 500 不洩漏細節', async () => {
  for (const [code, status] of [['42501', 403], ['40001', 409], ['22023', 400]]) {
    const db = makeDb({ failSave: new RequirementDataError(400, { code, message: 'secret detail' }) })
    const r = await build(db, makeProvider())
    assert.equal(r.status, status, code)
    assert.equal(r.body.ok, false)
    assert.doesNotMatch(JSON.stringify(r.body), /secret detail/)
  }
  const db = makeDb({ failSave: new Error('connection string postgres://secret') })
  const orig = console.error
  console.error = () => {}
  const r = await build(db, makeProvider())
  console.error = orig
  assert.equal(r.status, 500)
  assert.doesNotMatch(JSON.stringify(r.body), /secret/)
})

test('整理：主要型號一直 503 → 等 2、4 秒後改問備援型號，需求單照常產生（TECH-03）', async () => {
  const db = makeDb()
  const provider = makeProvider()
  provider.fail = new AiError('busy', 'AI 太忙或額度用完', null, { status: 503 })
  const fallback = makeProvider()
  fallback.model = 'fake-backup'
  const waited = []
  const r = await handleRequirement({ db, provider, fallback, sleep: async (ms) => void waited.push(ms) }, TOKEN, { action: 'build', case_no: 'RA-2610-001' })
  assert.equal(r.status, 200)
  assert.equal(r.body.lead_status, 'lead')
  assert.deepEqual(waited, [2000, 4000])
  assert.equal(fallback.asked, 1)
})

// ── 修好設定檔後（CALC-09、NFR-01；步驟 8 8-h R-2） ──
const badCalc = { status: 'failed', industry_config_id: 'cfg-1', error: { sheet: '試算參數', problems: [] } }
const newer = { id: 'cfg-2', config_name: '示範', content: FICTION }

async function rebuilt({ calc, active }) {
  const db = makeDb()
  await build(db, makeProvider())
  db.state.calc = calc
  db.state.active = active
  const r = await build(db, makeProvider())
  return { db, r, used: db.state.calls.at(-1).p_requirement.industry_config_id }
}

test('上一次試算是設定檔錯誤、又有新的生效版：重新整理改用新版，回到待確認', async () => {
  const { r, used } = await rebuilt({ calc: badCalc, active: newer })
  assert.deepEqual([used, r.body.created, r.body.status], ['cfg-2', true, 'pending'])
})

test('算成功過、只缺資料、或沒有新版：照舊用原本綁的版本（NFR-01）', async () => {
  for (const [calc, active] of [
    [{ status: 'ok', industry_config_id: 'cfg-1' }, newer],
    [{ status: 'failed', industry_config_id: 'cfg-1', error: { sheet: '需求欄位', problems: [{ sheet: '需求欄位' }] } }, newer],
    [badCalc, { ...newer, id: 'cfg-1' }],
    [null, newer],
  ]) {
    const { used, r } = await rebuilt({ calc, active })
    assert.deepEqual([used, r.body.created], ['cfg-1', false])
  }
})

test('手動改欄位不換版', async () => {
  const db = makeDb()
  await build(db, makeProvider())
  db.state.calc = badCalc
  db.state.active = newer
  await call(db, makeProvider(), { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'money', value_text: '6萬' }] })
  assert.equal(db.state.calls.at(-1).p_requirement.industry_config_id, 'cfg-1')
})

// ── 系統整理（步驟 9 R-11b；EXT-01）：收回信後由後端自己整理，沒有登入者 ──
test('系統整理：不查登入身分、存版本不帶操作人，讀資料一律用系統身分', async () => {
  const db = makeDb({ who: { person: null, client: null } })
  const tokens = []
  for (const name of ['readMaterials', 'readLatest', 'readConfig', 'readLatestCalc']) {
    const read = db[name]
    db[name] = (token, ...rest) => { tokens.push(token); return read(token, ...rest) }
  }
  db.whoami = async () => assert.fail('系統整理不查登入身分')
  const result = await buildCaseAsSystem({ db, provider: makeProvider() }, { ...CASE, case_no: 'RA-2610-001' })
  assert.equal(result.status, 200)
  assert.equal(db.state.calls[0].p_actor, null)
  assert.equal(db.state.calls[0].p_changes, null)
  assert.equal(db.state.calls[0].p_expected_version_no, 0, '整理期間有人改過需求單，這次就不能蓋掉')
  assert.ok(tokens.length >= 4 && tokens.every((t) => t === SYSTEM))
})

test('系統整理：案件沒有公司代碼就不做（PERM-02）', async () => {
  const db = makeDb()
  const result = await buildCaseAsSystem({ db, provider: makeProvider() }, { id: 'case-1' })
  assert.equal(result.status, 400)
  assert.equal(db.state.calls.length, 0)
})

test('系統整理：等 AI 的時候業務存了新版，不蓋掉、回 409 下次再試（REQ-11）', async () => {
  const db = makeDb()
  const provider = makeProvider()
  const ask = provider.ask
  provider.ask = async (q) => { db.state.versions.push({ id: 'vx', version_no: 1, input_hash: 'x', field_values: {}, status: 'pending' }); return ask(q) }
  const result = await buildCaseAsSystem({ db, provider }, { ...CASE, case_no: 'RA-2610-001' })
  assert.equal(result.status, 409)
  assert.equal(db.state.versions.length, 1)
})

test('手動存檔時還沒整理進需求單的回信不算進去，之後系統整理才會產生新版（EXT-01、NFR-01）', async () => {
  const db = makeDb()
  await call(db, makeProvider(), { action: 'build', case_no: 'RA-2610-001' })
  const waiting = { ...note('m9', TEXT_A), sha256: 'f'.repeat(64), inbound_mails: [{ status: 'saved' }] }
  db.state.materials = [...db.state.materials, waiting]
  await call(db, makeProvider(), { action: 'save', case_no: 'RA-2610-001', version_no: 1, changes: [{ field_code: 'money', value_text: '6萬' }] })
  assert.equal(db.state.versions.length, 2)
  const result = await buildCaseAsSystem({ db, provider: makeProvider() }, { ...CASE, case_no: 'RA-2610-001' })
  assert.equal(result.body.created, true, '回信還沒進需求單，不能被當成沒有變化')
  assert.equal(result.body.version_no, 3)
})
