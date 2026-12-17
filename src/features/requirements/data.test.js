// W04 讀資料與呼叫後端的測試（步驟 3 里程碑 3-d，T-8）。
// 規則：REQ-11、REQ-12、FLOW-03、PERM-02、PERM-03、CORE-03、TECH-02
// 用假的 Supabase 連線，不連網路；只有虛構資料。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { confirmErrorText, confirmVersion, loadW04, refreshRequirement, saveChanges } from './data.js'

// 假連線：from(表) 回傳可以連續點下去的查詢物件；await 或 maybeSingle() 時回傳事先放好的資料，並記下查了什麼
function fakeClient({ tables = {}, rpc = {}, invoke } = {}) {
  const calls = []
  return {
    calls,
    from(table) {
      const log = { table, steps: [] }
      calls.push(log)
      const answer = () => tables[table] ?? { data: [], error: null }
      const chain = new Proxy({}, {
        get(_, method) {
          if (method === 'then') return (resolve) => resolve(answer())
          if (method === 'maybeSingle') return async () => { const r = answer(); return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error } }
          return (...args) => { log.steps.push([method, ...args]); return chain }
        },
      })
      return chain
    },
    async rpc(name, args) { calls.push({ rpc: name, args }); return rpc[name] ?? { data: null, error: null } },
    functions: { async invoke(name, options) { calls.push({ invoke: name, options }); return invoke ? invoke(name, options) : { data: { ok: true }, error: null } } },
  }
}
const rows = (data) => ({ data, error: null })
const failed = { data: null, error: { message: 'boom' } }

const caseRow = { id: 'case-1', case_no: 'C-001', customer_name: '範例公司', owner_person_id: 'p-sales', stage: '提案', status: '進行中', industry_config_id: 'cfg-1' }
const FIELDS = [{ code: 'shop', name: '店名', dimension: '基本', type: '文字', unit: '', options: '', required: true, lead_key: '', note: '' }]
const version = (n, status = 'pending') => ({
  id: `v-${n}`, version_no: n, status, industry_config_id: 'cfg-1', field_values: { shop: { value: '範例花店', raw: '範例花店', basis: 'material', approx: false, off_option: false, needs_check: false, sources: [], note: '' } },
  lead_status: 'lead', missing: [], blockers: [], created_by_person_id: 'p-sales', confirmed_by_person_id: null, confirmed_at: null, created_at: '2026-10-13T01:00:00+00:00',
})
const tables = (extra = {}) => ({
  cases: rows([caseRow]),
  people: rows([{ id: 'p-sales', name: '範例業務', system_role: 'sales' }]),
  requirement_versions: rows([version(2), version(1)]),
  industry_configs: rows([{ id: 'cfg-1', config_name: '範例設定', version_no: 1, fields: FIELDS, derived: [] }]),
  conflicts: rows([]),
  materials: rows([{ id: 'm1' }, { id: 'm2' }]),
  audit_logs: rows([]),
  ...extra,
})
const ready = { data: { ready: false, version_id: 'v-2', reasons: ['not_confirmed'] }, error: null }
const step = (call, method) => call.steps.find(([m]) => m === method)

// ---------- loadW04 ----------

test('loadW04：讀案件、人員、版本、設定檔、衝突、素材、異動紀錄與能不能試算，整理成畫面資料', async () => {
  const client = fakeClient({ tables: tables(), rpc: { calc_ready: ready } })
  const result = await loadW04({ client, caseNo: 'C-001', whoPersonId: 'p-sales', role: 'sales' })
  assert.equal(result.ok, true)
  assert.equal(result.view.state, 'ok')
  assert.equal(result.view.version.version_no, 2)
  assert.equal(result.view.materialCount, 2)
  assert.equal(result.view.canEdit, true)
  assert.equal(result.view.lock.locked, true)
  const names = client.calls.map((c) => c.table ?? c.rpc)
  for (const n of ['cases', 'people', 'requirement_versions', 'industry_configs', 'conflicts', 'materials', 'audit_logs', 'calc_ready']) assert.ok(names.includes(n), n)
})

test('loadW04：每一份資料都只讀這個案件的（用案件編號篩），權限由資料庫的列級權限擋（PERM-02）', async () => {
  const client = fakeClient({ tables: tables(), rpc: { calc_ready: ready } })
  await loadW04({ client, caseNo: 'C-001', whoPersonId: 'p-sales', role: 'sales' })
  const caseCall = client.calls.find((c) => c.table === 'cases')
  assert.deepEqual(step(caseCall, 'eq').slice(1), ['case_no', 'C-001'])
  for (const t of ['requirement_versions', 'materials', 'audit_logs']) {
    const call = client.calls.find((c) => c.table === t)
    assert.deepEqual(step(call, 'eq').slice(1), ['case_id', 'case-1'], t)
  }
  assert.deepEqual(client.calls.find((c) => c.rpc === 'calc_ready').args, { p_case_id: 'case-1' })
})

test('loadW04：衝突只讀選到的那一版；選舊版本就讀舊版本的衝突和設定檔', async () => {
  const client = fakeClient({ tables: tables(), rpc: { calc_ready: ready } })
  await loadW04({ client, caseNo: 'C-001', versionNo: 1, whoPersonId: 'p-sales', role: 'sales' })
  const conflicts = client.calls.find((c) => c.table === 'conflicts')
  assert.deepEqual(step(conflicts, 'eq').slice(1), ['requirement_version_id', 'v-1'])
})

test('loadW04：設定檔用這一版產生時的版本，讀名稱、版號、需求欄位與衍生計算（CORE-01、NFR-01）', async () => {
  const client = fakeClient({ tables: tables(), rpc: { calc_ready: ready } })
  await loadW04({ client, caseNo: 'C-001', whoPersonId: 'p-sales', role: 'sales' })
  const cfg = client.calls.find((c) => c.table === 'industry_configs')
  assert.deepEqual(step(cfg, 'eq').slice(1), ['id', 'cfg-1'])
  assert.match(step(cfg, 'select')[1], /fields:content->fields/)
})

test('loadW04：還沒有需求單時回「素材還沒整理」，不去讀設定檔和衝突', async () => {
  const client = fakeClient({ tables: tables({ requirement_versions: rows([]) }), rpc: { calc_ready: { data: { ready: false, version_id: null, reasons: ['no_requirement'] }, error: null } } })
  const result = await loadW04({ client, caseNo: 'C-001', whoPersonId: 'p-sales', role: 'sales' })
  assert.equal(result.ok, true)
  assert.equal(result.view.state, 'empty')
  assert.equal(result.view.canBuild, true)
  const names = client.calls.map((c) => c.table)
  assert.ok(!names.includes('industry_configs'))
  assert.ok(!names.includes('conflicts'))
})

test('loadW04：讀不到案件（別家公司的、不存在的）一律說找不到，不透露是哪一種（PERM-02）', async () => {
  const client = fakeClient({ tables: tables({ cases: rows([]) }) })
  const result = await loadW04({ client, caseNo: 'C-999', whoPersonId: 'p-sales', role: 'sales' })
  assert.equal(result.ok, false)
  assert.match(result.error, /找不到這個案件，或你沒有權限看它/)
})

test('loadW04：任何一份資料讀失敗就說讀取失敗，不顯示讀到一半的畫面', async () => {
  for (const t of ['cases', 'people', 'requirement_versions', 'materials', 'audit_logs', 'industry_configs', 'conflicts']) {
    const client = fakeClient({ tables: tables({ [t]: failed }), rpc: { calc_ready: ready } })
    const result = await loadW04({ client, caseNo: 'C-001', whoPersonId: 'p-sales', role: 'sales' })
    assert.equal(result.ok, false, t)
    assert.equal(result.error, '讀取失敗，請重新整理後再試', t)
  }
  const rpcFail = fakeClient({ tables: tables(), rpc: { calc_ready: failed } })
  assert.equal((await loadW04({ client: rpcFail, caseNo: 'C-001', whoPersonId: 'p-sales', role: 'sales' })).ok, false)
})

test('loadW04：業務主管開同一個案件只能看（PERM-03）', async () => {
  const client = fakeClient({ tables: tables(), rpc: { calc_ready: ready } })
  const result = await loadW04({ client, caseNo: 'C-001', whoPersonId: 'p-boss', role: 'manager' })
  assert.equal(result.view.canEdit, false)
  assert.equal(result.view.canConfirm, false)
})

// ---------- 儲存修改、重新整理 ----------

test('saveChanges：把畫面上看到的版本編號與業務打的原字送給後端 requirement 的 save，不在前端換算（CORE-03）', async () => {
  const client = fakeClient({ invoke: () => ({ data: { ok: true, created: true, version_no: 3, status: 'pending' }, error: null }) })
  const result = await saveChanges({ client, caseNo: 'C-001', versionNo: 2, changes: [{ field_code: 'shop', value_text: '一百八十萬' }] })
  assert.equal(result.ok, true)
  assert.equal(result.data.version_no, 3)
  const call = client.calls.find((c) => c.invoke)
  assert.equal(call.invoke, 'requirement')
  assert.deepEqual(call.options.body, { action: 'save', case_no: 'C-001', version_no: 2, changes: [{ field_code: 'shop', value_text: '一百八十萬' }] })
})

test('saveChanges：沒有任何修改就不呼叫後端', async () => {
  const client = fakeClient()
  const result = await saveChanges({ client, caseNo: 'C-001', versionNo: 2, changes: [] })
  assert.equal(result.ok, false)
  assert.equal(client.calls.some((c) => c.invoke), false)
})

test('saveChanges：後端退回（看不懂的值、版本過期）時，原樣顯示後端的白話原因', async () => {
  const response = (status, body) => ({ context: { json: async () => body, status } })
  const stale = fakeClient({ invoke: () => ({ data: null, error: response(409, { ok: false, error: '需求單已有新版本，請重新整理後再修改' }) }) })
  assert.deepEqual(await saveChanges({ client: stale, caseNo: 'C-001', versionNo: 1, changes: [{ field_code: 'a', value_text: 'b' }] }), { ok: false, error: '需求單已有新版本，請重新整理後再修改', failed: null })
  const bad = fakeClient({ invoke: () => ({ data: null, error: response(400, { ok: false, error: '「預算」的「很多」看不懂是什麼數字' }) }) })
  assert.match((await saveChanges({ client: bad, caseNo: 'C-001', versionNo: 1, changes: [{ field_code: 'a', value_text: 'b' }] })).error, /看不懂是什麼數字/)
})

test('saveChanges：後端連不上、回的不是 JSON 時，說服務暫時無法使用', async () => {
  const client = fakeClient({ invoke: () => ({ data: null, error: { context: { json: async () => { throw new Error('not json') } } } }) })
  const result = await saveChanges({ client, caseNo: 'C-001', versionNo: 1, changes: [{ field_code: 'a', value_text: 'b' }] })
  assert.equal(result.ok, false)
  assert.match(result.error, /暫時無法使用/)
})

test('refreshRequirement：呼叫後端的 build；AI 失敗時帶回是哪一份素材失敗的說明（AC-11）', async () => {
  const client = fakeClient({ invoke: () => ({ data: { ok: true, created: true, version_no: 3 }, error: null }) })
  assert.equal((await refreshRequirement({ client, caseNo: 'C-001' })).ok, true)
  assert.deepEqual(client.calls.find((c) => c.invoke).options.body, { action: 'build', case_no: 'C-001' })

  const failure = { ok: false, error: '「錄音_1.txt」整理失敗（太忙），沒有產生新版本。請稍後再按「重新整理需求單」', failed: [{ file_name: '錄音_1.txt', kind: 'busy' }] }
  const busy = fakeClient({ invoke: () => ({ data: null, error: { context: { json: async () => failure } } }) })
  const result = await refreshRequirement({ client: busy, caseNo: 'C-001' })
  assert.equal(result.ok, false)
  assert.match(result.error, /錄音_1\.txt/)
  assert.equal(result.failed[0].file_name, '錄音_1.txt')
})

// ---------- 確認 ----------

test('confirmVersion：用登入權杖呼叫資料庫函式 confirm_requirement，帶版本的編號（REQ-11）', async () => {
  const client = fakeClient({ rpc: { confirm_requirement: { data: { version_id: 'v-2', version_no: 2, status: 'confirmed' }, error: null } } })
  const result = await confirmVersion({ client, versionId: 'v-2' })
  assert.equal(result.ok, true)
  assert.equal(result.result.status, 'confirmed')
  assert.deepEqual(client.calls.find((c) => c.rpc === 'confirm_requirement').args, { p_version_id: 'v-2' })
})

test('confirmVersion：舊版本、不是負責業務時，說白話原因，不顯示成功（R-9、PERM-03）', async () => {
  const stale = fakeClient({ rpc: { confirm_requirement: { data: null, error: { code: '40001', message: '需求單已有新版本，請重新整理後再確認' } } } })
  assert.deepEqual(await confirmVersion({ client: stale, versionId: 'v-1' }), { ok: false, error: '需求單已有新版本，請重新整理後再確認' })
  const denied = fakeClient({ rpc: { confirm_requirement: { data: null, error: { code: '42501', message: '只有這個案件的負責業務能確認需求單' } } } })
  assert.deepEqual(await confirmVersion({ client: denied, versionId: 'v-2' }), { ok: false, error: '只有這個案件的負責業務能確認需求單' })
})

test('confirmErrorText：沒有中文說明的錯誤不把英文或資料庫細節丟給使用者', () => {
  assert.equal(confirmErrorText({ code: '42501', message: 'permission denied for function x' }), '只有這個案件的負責業務可以確認需求單')
  assert.equal(confirmErrorText({ code: '40001', message: 'could not serialize' }), '需求單已有新版本，請重新整理後再確認')
  assert.equal(confirmErrorText({ code: 'XX000', message: 'internal error at line 3' }), '確認失敗，請稍後再試')
  assert.equal(confirmErrorText(null), '確認失敗，請稍後再試')
})
