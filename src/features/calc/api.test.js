// W06、W08 讀資料與呼叫後端的測試（步驟 5-d，T-12、T-13）。規則：TECH-02、PERM-02、CALC-09、APV-01、CORE-03
// 用假的 Supabase 連線，不連網路。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callCalc, decideQuote, loadW06, loadW08 } from './api.js'

// 假連線：from(表) 回傳可以連續點下去的查詢物件；await 或 maybeSingle() 時回傳事先放好的資料，並記下查了什麼
function fakeClient({ tables = {}, rpc = {}, invoke } = {}) {
  const calls = []
  const client = {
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
  return client
}
const rows = (data) => ({ data, error: null })

const caseRow = { id: 'case-1', case_no: 'C-001', customer_name: '範例公司', contact_name: null, owner_person_id: 'p-sales', stage: '提案', is_imported: false, industry_config_id: 'cfg-1' }
const people = rows([{ id: 'p-sales', name: '範例業務', system_role: 'sales' }])

test('loadW06：讀完整案件資料並轉成 view；負責業務本人可以操作（PERM-03）', async () => {
  const client = fakeClient({
    tables: {
      cases: rows([caseRow]), people,
      requirement_versions: rows([{ id: 'req-1', version_no: 1, status: 'confirmed', field_values: {}, industry_config_id: 'cfg-1' }]),
      industry_configs: rows([{ id: 'cfg-1', config_name: '範例設定', version_no: 1, fields: [] }]),
      calc_results: rows([]), quotes: rows([]), approvals: rows([]),
    },
  })
  const result = await loadW06({ client, caseNo: 'C-001', whoPersonId: 'p-sales' })
  assert.equal(result.ok, true)
  assert.equal(result.view.case.config_label, '範例設定 v1')
  assert.equal(result.view.can_edit, true)
  assert.equal(result.view.calc, null)
  // 只讀這個案件的資料（PERM-02：列級權限在資料庫，這裡不另外多讀）
  const tables = client.calls.map((c) => c.table)
  for (const t of ['cases', 'people', 'requirement_versions', 'calc_results', 'quotes', 'industry_configs']) assert.ok(tables.includes(t), t)
  // 還沒有任何報價時，不需要讀核准紀錄
  assert.ok(!tables.includes('approvals'))
  const calcCall = client.calls.find((c) => c.table === 'calc_results')
  assert.ok(calcCall.steps.some(([m, col, val]) => m === 'eq' && col === 'case_id' && val === 'case-1'))
})

test('loadW06：有報價時一併讀這幾版的核准紀錄（APV-01）', async () => {
  const client = fakeClient({
    tables: {
      cases: rows([caseRow]), people, requirement_versions: rows([]), calc_results: rows([]),
      quotes: rows([{ id: 'q-1', version_no: 1, status: 'submitted', price_net: 100, summary: null }]),
      approvals: rows([{ id: 'a-1', quote_id: 'q-1', step: 'manager', decision: 'approved', approver_person_id: 'p-sales', decided_at: '2026-10-14T00:00:00+00:00' }]),
    },
  })
  const result = await loadW06({ client, caseNo: 'C-001', whoPersonId: 'p-sales' })
  assert.equal(result.ok, true)
  const approvalsCall = client.calls.find((c) => c.table === 'approvals')
  assert.ok(approvalsCall.steps.some(([m, col, ids]) => m === 'in' && col === 'quote_id' && ids[0] === 'q-1'))
})

test('loadW06：找不到案件、讀取失敗都回白話錯誤（不當掉）', async () => {
  const missing = await loadW06({ client: fakeClient({ tables: { cases: rows([]) } }), caseNo: 'C-404', whoPersonId: 'p-sales' })
  assert.deepEqual(missing, { ok: false, error: '找不到這個案件，或你沒有權限看它' })
  const broken = await loadW06({ client: fakeClient({ tables: { cases: { data: null, error: { message: 'boom' } } } }), caseNo: 'C-001', whoPersonId: 'p-sales' })
  assert.equal(broken.ok, false)
  assert.match(broken.error, /讀取失敗/)
  const half = await loadW06({
    client: fakeClient({ tables: { cases: rows([caseRow]), people, requirement_versions: rows([]), calc_results: { data: null, error: { message: 'x' } }, quotes: rows([]), approvals: rows([]) } }),
    caseNo: 'C-001', whoPersonId: 'p-sales',
  })
  assert.equal(half.ok, false)
})

test('callCalc：呼叫 calc 函式，帶案件編號與動作（TECH-02）', async () => {
  const client = fakeClient({ invoke: () => ({ data: { ok: true, quote_id: 'q-1' }, error: null }) })
  const result = await callCalc(client, { action: 'reprice', case_no: 'C-001', price: 18000, reason: null })
  assert.deepEqual(result, { ok: true, data: { ok: true, quote_id: 'q-1' } })
  assert.deepEqual(client.calls[0], { invoke: 'calc', options: { body: { action: 'reprice', case_no: 'C-001', price: 18000, reason: null } } })
})

test('callCalc：後端回的白話錯誤原樣顯示（CALC-09）', async () => {
  const error = { context: { json: async () => ({ ok: false, error: '報價低於底價，請填寫一句理由' }) } }
  const result = await callCalc(fakeClient({ invoke: () => ({ data: null, error }) }), { action: 'reprice', case_no: 'C-001', price: 1 })
  assert.deepEqual(result, { ok: false, error: '報價低於底價，請填寫一句理由' })
  const noBody = await callCalc(fakeClient({ invoke: () => ({ data: null, error: { context: { json: async () => { throw new Error('x') } } } }) }), { action: 'run', case_no: 'C-001' })
  assert.equal(noBody.ok, false)
  assert.match(noBody.error, /試算服務/)
})

test('loadW08：只讀送核中的報價與它們的核准紀錄、案件、人員（APV-01、PERM-02）', async () => {
  const client = fakeClient({
    tables: {
      quotes: rows([{ id: 'q-1', case_id: 'case-1', status: 'submitted' }]), approvals: rows([{ id: 'a-1', quote_id: 'q-1' }]),
      cases: rows([caseRow]), people,
    },
  })
  const result = await loadW08({ client })
  assert.equal(result.ok, true)
  assert.equal(result.quotes.length, 1)
  assert.equal(result.approvals.length, 1)
  assert.equal(result.cases.length, 1)
  const quotesCall = client.calls.find((c) => c.table === 'quotes')
  assert.ok(quotesCall.steps.some(([m, col, val]) => m === 'eq' && col === 'status' && val === 'submitted'))
})

test('loadW08：沒有送核中的報價就不多讀案件與核准紀錄', async () => {
  const client = fakeClient({ tables: { quotes: rows([]), people } })
  const result = await loadW08({ client })
  assert.equal(result.ok, true)
  assert.deepEqual(result.quotes, [])
  assert.deepEqual(client.calls.map((c) => c.table).filter((t) => t === 'approvals' || t === 'cases'), [])
})

test('decideQuote：呼叫 decide_quote，核准與退回的參數（APV-01）', async () => {
  const client = fakeClient({ rpc: { decide_quote: { data: { quote_id: 'q-1', status: 'approved', steps: ['manager'] }, error: null } } })
  const approved = await decideQuote({ client, quoteId: 'q-1', decision: 'approved' })
  assert.deepEqual(approved, { ok: true, result: { quote_id: 'q-1', status: 'approved', steps: ['manager'] } })
  assert.deepEqual(client.calls[0], { rpc: 'decide_quote', args: { p_quote_id: 'q-1', p_decision: 'approved', p_reason: null } })
  await decideQuote({ client, quoteId: 'q-1', decision: 'rejected', reason: '  請再確認  ' })
  assert.deepEqual(client.calls[1].args, { p_quote_id: 'q-1', p_decision: 'rejected', p_reason: '請再確認' })
})

test('decideQuote：退回沒填原因，不送出（APV-01）', async () => {
  const client = fakeClient()
  const result = await decideQuote({ client, quoteId: 'q-1', decision: 'rejected', reason: '   ' })
  assert.deepEqual(result, { ok: false, error: '退回要填原因' })
  assert.equal(client.calls.length, 0)
})

test('decideQuote：資料庫拒絕時回白話原因（PERM-02）', async () => {
  const client = fakeClient({ rpc: { decide_quote: { data: null, error: { code: '42501', message: '只有業務主管或總經理可以核准或退回' } } } })
  const result = await decideQuote({ client, quoteId: 'q-1', decision: 'approved' })
  assert.deepEqual(result, { ok: false, error: '只有業務主管或總經理可以核准或退回' })
})

test('loadW06：能不能試算問資料庫的 calc_ready；問不到就回讀取失敗（REQ-11、PERM-02）', async () => {
  const tables = { cases: rows([caseRow]), people, requirement_versions: rows([]), calc_results: rows([]), quotes: rows([]), industry_configs: rows([]) }
  const client = fakeClient({ tables, rpc: { calc_ready: { data: { ready: false, version_id: null, reasons: ['no_requirement'] }, error: null } } })
  const result = await loadW06({ client, caseNo: 'C-001', whoPersonId: 'p-sales' })
  assert.equal(result.view.requirement.calc_locked, true)
  assert.deepEqual(client.calls.find((c) => c.rpc === 'calc_ready').args, { p_case_id: 'case-1' })
  const broken = await loadW06({ client: fakeClient({ tables, rpc: { calc_ready: { data: null, error: { message: 'x' } } } }), caseNo: 'C-001', whoPersonId: 'p-sales' })
  assert.equal(broken.ok, false)
})
