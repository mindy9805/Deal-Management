// 階段標記卡的資料與畫面邏輯（步驟 6-d，T-11）。假連線，不連資料庫。執行：node --test
// 規則：STG-01（依序、後三段業務標記、寄出後才能標記範圍確認）、STG-02（成交→已成交）、STG-03（異動紀錄）、PERM-03
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildStageMarks, closeCase, loadStageMarks, markStage, reasonError } from './stage-marks.js'

const OWNER = 'p-owner'
const base = (over = {}) => ({
  caseRow: { id: 'c1', case_no: 'T1-001', stage: '提案', status: '進行中', owner_person_id: OWNER },
  hasSentQuote: true,
  personId: OWNER,
  history: [],
  names: { [OWNER]: '業務一號', 'p-mgr': '主管一號' },
  busy: false,
  ...over,
})
const btn = (view, to) => view.buttons.find((b) => b.to === to)

test('三個按鈕照 mockup：標記客戶確認範圍、標記進入議價、標記成交（STG-01）', () => {
  const view = buildStageMarks(base())
  assert.deepEqual(view.buttons.map((b) => [b.to, b.label]), [
    ['範圍確認', '標記客戶確認範圍'], ['議價', '標記進入議價'], ['簽約', '標記成交'],
  ])
  assert.equal(view.note, '第一段（可行性評估→提案）系統自動轉，後三段業務標記')
})

test('報價寄出後，負責業務只有下一段的按鈕能按（依序、不能跳級，STG-01）', () => {
  const view = buildStageMarks(base())
  assert.equal(btn(view, '範圍確認').enabled, true)
  assert.equal(btn(view, '議價').enabled, false)
  assert.equal(btn(view, '簽約').enabled, false)

  const v2 = buildStageMarks(base({ caseRow: { ...base().caseRow, stage: '議價' } }))
  assert.deepEqual(v2.buttons.map((b) => b.enabled), [false, false, true])
})

test('報價還沒寄出時，「標記客戶確認範圍」鎖住並說明原因（STG-01：寄出後仍停在提案）', () => {
  const view = buildStageMarks(base({ hasSentQuote: false }))
  assert.equal(btn(view, '範圍確認').enabled, false)
  assert.equal(view.hint, '報價寄出、客戶確認範圍後才能標記')
})

test('不是負責業務：按鈕全部鎖住（PERM-03）', () => {
  const view = buildStageMarks(base({ personId: 'p-mgr' }))
  assert.deepEqual(view.buttons.map((b) => b.enabled), [false, false, false])
  assert.equal(view.hint, '只有這個案件的負責業務能標記階段')
})

test('可行性評估、已成交、待補資料：按鈕全部鎖住並說明原因', () => {
  const feas = buildStageMarks(base({ caseRow: { ...base().caseRow, stage: '可行性評估' } }))
  assert.deepEqual(feas.buttons.map((b) => b.enabled), [false, false, false])
  assert.equal(feas.hint, '需求單確認、試算成功後，系統會自動轉到提案')

  const won = buildStageMarks(base({ caseRow: { ...base().caseRow, stage: '簽約', status: '已成交' } }))
  assert.deepEqual(won.buttons.map((b) => b.enabled), [false, false, false])
  assert.equal(won.hint, '案件狀態是「已成交」，不能再標記階段')

  const wait = buildStageMarks(base({ caseRow: { ...base().caseRow, status: '待補資料' } }))
  assert.deepEqual(wait.buttons.map((b) => b.enabled), [false, false, false])

  // 匯入的案件可能停在簽約但狀態還是進行中（STG-05）：沒有下一段可標記，也要說明
  const last = buildStageMarks(base({ caseRow: { ...base().caseRow, stage: '簽約' } }))
  assert.deepEqual(last.buttons.map((b) => b.enabled), [false, false, false])
  assert.equal(last.hint, '已經是最後一段（簽約），沒有下一段可以標記')
})

test('處理中（busy）按鈕全部鎖住，避免連按兩次', () => {
  const view = buildStageMarks(base({ busy: true }))
  assert.deepEqual(view.buttons.map((b) => b.enabled), [false, false, false])
})

test('按下前的確認框寫明從哪一段到哪一段；標記成交另外說明狀態會變成已成交（STG-02）', () => {
  const view = buildStageMarks(base({ caseRow: { ...base().caseRow, stage: '議價' } }))
  assert.equal(btn(view, '範圍確認').confirm, '確定把案件 T1-001 從「議價」標記為「範圍確認」嗎？')
  assert.equal(btn(view, '簽約').confirm, '確定把案件 T1-001 從「議價」標記為「簽約」嗎？狀態會一起改成「已成交」。')
})

test('異動紀錄照時間先後列出：誰、什麼時候、從哪一段到哪一段（STG-03、DEMO-02）', () => {
  const view = buildStageMarks(base({
    history: [
      { id: 1, action: 'import', from_value: null, to_value: null, at: '2026-10-01T01:00:00Z', acting_person_id: null, login_email: null },
      { id: 2, action: 'owner', from_value: null, to_value: OWNER, at: '2026-10-02T01:00:00Z', acting_person_id: 'p-mgr', login_email: 'demo@example.test' },
      { id: 4, action: 'status', from_value: '進行中', to_value: '已成交', at: '2026-10-14T03:00:00Z', acting_person_id: OWNER, login_email: 't1-sales@example.test' },
      { id: 3, action: 'stage', from_value: '提案', to_value: '範圍確認', at: '2026-10-14T02:00:00Z', acting_person_id: OWNER, login_email: 't1-sales@example.test' },
      { id: 5, action: 'stage', from_value: '議價', to_value: '簽約', at: '2026-10-14T03:00:00Z', acting_person_id: null, login_email: 'x@example.test' },
    ],
  }))
  assert.deepEqual(view.history.map((h) => [h.id, h.actor, h.text]), [
    [1, '系統', '系統匯入'],
    [2, '主管一號', '指派負責業務：業務一號'],
    [3, '業務一號', '階段：提案 → 範圍確認'],
    [4, '業務一號', '狀態：進行中 → 已成交'],
    [5, 'x@example.test', '階段：議價 → 簽約'],
  ])
  assert.equal(view.history[0].at, '2026-10-01T01:00:00Z', '時間原樣交給畫面格式化，不自己換算')
})

// ─── 呼叫後端（假連線） ───────────────────────────────────────────────

function fakeClient(tables, rpcReply) {
  const calls = []
  const query = (table) => {
    const q = { table, filters: [] }
    const chain = {
      select: (cols) => ((q.cols = cols), chain),
      eq: (col, val) => (q.filters.push(['eq', col, val]), chain),
      in: (col, val) => (q.filters.push(['in', col, val]), chain),
      order: (col) => ((q.order = col), chain),
      limit: (n) => ((q.limit = n), chain),
      maybeSingle: () => (calls.push(q), Promise.resolve(tables[table].single ?? { data: null, error: null })),
      then: (ok, bad) => (calls.push(q), Promise.resolve(tables[table].many ?? { data: [], error: null }).then(ok, bad)),
    }
    return chain
  }
  return {
    calls,
    from: query,
    rpc: async (name, args) => (calls.push({ rpc: name, args }), rpcReply),
  }
}

test('讀資料：案件、有沒有已寄出的報價、案件的異動紀錄、同公司人員名稱（列級權限只回自己公司，PERM-02）', async () => {
  const client = fakeClient({
    cases: { single: { data: { id: 'c1', case_no: 'T1-001', stage: '提案', status: '進行中', owner_person_id: OWNER }, error: null } },
    quotes: { many: { data: [{ id: 'q1' }], error: null } },
    audit_logs: { many: { data: [{ id: 9, action: 'stage', from_value: '提案', to_value: '範圍確認', at: 't', acting_person_id: OWNER, login_email: 'a' }], error: null } },
    people: { many: { data: [{ id: OWNER, name: '業務一號' }], error: null } },
  })
  const r = await loadStageMarks({ client, caseNo: 'T1-001' })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.data.caseRow.stage, '提案')
  assert.equal(r.data.hasSentQuote, true)
  assert.equal(r.data.history.length, 1)
  assert.deepEqual(r.data.names, { [OWNER]: '業務一號' })

  const quoteQuery = client.calls.find((c) => c.table === 'quotes')
  assert.deepEqual(quoteQuery.filters, [['eq', 'case_id', 'c1'], ['eq', 'status', 'sent']])
  const auditQuery = client.calls.find((c) => c.table === 'audit_logs')
  assert.deepEqual(auditQuery.filters, [['eq', 'case_id', 'c1'], ['eq', 'entity', 'cases']])
  assert.equal(auditQuery.order, 'id')
})

test('讀不到案件（別家或不存在）回清楚的錯誤', async () => {
  const client = fakeClient({ cases: { single: { data: null, error: null } }, quotes: {}, audit_logs: {}, people: {} })
  const r = await loadStageMarks({ client, caseNo: 'X-001' })
  assert.deepEqual(r, { ok: false, error: '找不到這個案件' })
})

test('標記：呼叫 mark_case_stage(案件, 階段)，成功回傳新階段與狀態', async () => {
  const client = fakeClient({}, { data: { case_no: 'T1-001', stage: '範圍確認', status: '進行中' }, error: null })
  const r = await markStage({ client, caseId: 'c1', toStage: '範圍確認' })
  assert.deepEqual(r, { ok: true, data: { case_no: 'T1-001', stage: '範圍確認', status: '進行中' } })
  assert.deepEqual(client.calls[0], { rpc: 'mark_case_stage', args: { p_case_id: 'c1', p_to_stage: '範圍確認' } })
})

test('標記被後端擋下時，照實顯示後端的原因（例：報價還沒寄出）', async () => {
  const client = fakeClient({}, { data: null, error: { code: '22023', message: '報價還沒寄出，不能標記客戶確認範圍' } })
  const r = await markStage({ client, caseId: 'c1', toStage: '範圍確認' })
  assert.deepEqual(r, { ok: false, error: '報價還沒寄出，不能標記客戶確認範圍' })
})

// ─── 結案（未成交）（STG-02、PERM-03、FLOW-02） ─────────────────────────

test('結案：負責業務在任何階段、進行中或待補資料都能按（STG-02）', () => {
  for (const stage of ['可行性評估', '提案', '範圍確認', '議價', '簽約']) {
    for (const status of ['進行中', '待補資料']) {
      const view = buildStageMarks(base({ caseRow: { ...base().caseRow, stage, status } }))
      assert.equal(view.close.enabled, true, `${stage}／${status}`)
      assert.equal(view.close.hint, null)
    }
  }
  const view = buildStageMarks(base())
  assert.equal(view.close.label, '結案（未成交）')
  assert.equal(view.close.confirm, '確定把案件 T1-001 結案（未成交）嗎？結案後不能再標記階段。')
})

test('結案：不是負責業務、已成交、已結案、處理中都不能按，並說明原因', () => {
  const other = buildStageMarks(base({ personId: 'p-mgr' }))
  assert.equal(other.close.enabled, false)
  assert.equal(other.close.hint, '只有這個案件的負責業務能結案')

  const noOwner = buildStageMarks(base({ caseRow: { ...base().caseRow, owner_person_id: null } }))
  assert.equal(noOwner.close.enabled, false, '還沒指派負責業務時誰都不能結案')

  const won = buildStageMarks(base({ caseRow: { ...base().caseRow, stage: '簽約', status: '已成交' } }))
  assert.equal(won.close.enabled, false)
  assert.equal(won.close.hint, '案件已經是「已成交」，不能再結案')

  const lost = buildStageMarks(base({ caseRow: { ...base().caseRow, status: '未成交結案', close_reason: '預算不足' } }))
  assert.equal(lost.close.enabled, false)
  assert.equal(lost.close.hint, '案件已經是「未成交結案」，不能再結案')
  assert.equal(lost.close.reason, '預算不足', '已結案的顯示當時寫的原因')

  assert.equal(buildStageMarks(base({ busy: true })).close.enabled, false)
})

test('結案原因：要寫、最多 500 字（和後端 close_case 同一套檢查，STG-02）', () => {
  assert.equal(reasonError(''), '請寫未成交原因')
  assert.equal(reasonError('   '), '請寫未成交原因')
  assert.equal(reasonError(undefined), '請寫未成交原因')
  assert.equal(reasonError('長'.repeat(501)), '未成交原因最多 500 字')
  assert.equal(reasonError('長'.repeat(500)), null)
  assert.equal(reasonError(' 預算不足 '), null)
})

test('異動紀錄：結案那一筆帶出原因（STG-03）', () => {
  const view = buildStageMarks(base({
    history: [{ id: 7, action: 'status', from_value: '進行中', to_value: '未成交結案', detail: { close_reason: '預算不足' }, at: 't', acting_person_id: OWNER, login_email: 'a' }],
  }))
  assert.equal(view.history[0].text, '狀態：進行中 → 未成交結案（原因：預算不足）')
})

test('讀資料時一起讀結案原因與異動紀錄的 detail', async () => {
  const client = fakeClient({
    cases: { single: { data: { id: 'c1', case_no: 'T1-001', stage: '提案', status: '未成交結案', owner_person_id: OWNER, close_reason: '預算不足' }, error: null } },
    quotes: {}, audit_logs: {}, people: {},
  })
  const r = await loadStageMarks({ client, caseNo: 'T1-001' })
  assert.equal(r.data.caseRow.close_reason, '預算不足')
  assert.match(client.calls.find((c) => c.table === 'cases').cols, /close_reason/)
  assert.match(client.calls.find((c) => c.table === 'audit_logs').cols, /detail/)
})

test('結案：呼叫 close_case(案件, 原因)，原因去掉前後空白；被擋下時照實顯示後端的原因', async () => {
  const ok = fakeClient({}, { data: { case_no: 'T1-001', stage: '提案', status: '未成交結案', close_reason: '預算不足' }, error: null })
  const r = await closeCase({ client: ok, caseId: 'c1', reason: ' 預算不足 ' })
  assert.equal(r.ok, true)
  assert.deepEqual(ok.calls[0], { rpc: 'close_case', args: { p_case_id: 'c1', p_reason: '預算不足' } })

  const blocked = fakeClient({}, { data: null, error: { code: '42501', message: '只有這個案件的負責業務能結案' } })
  assert.deepEqual(await closeCase({ client: blocked, caseId: 'c1', reason: '預算不足' }), { ok: false, error: '只有這個案件的負責業務能結案' })
})
