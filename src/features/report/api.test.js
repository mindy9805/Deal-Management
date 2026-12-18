// W09 呼叫週報後端的檢查（假連線，不連資料庫）。執行：node --test
// 規則：TECH-02、PERM-02、RPT-01、FLOW-03、FUP-08、CORE-03
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callReport, generateReport, loadReport, resendReport } from './api.js'

function fakeClient(replies) {
  const sent = []
  return {
    sent,
    functions: {
      invoke: async (name, { body }) => {
        sent.push({ name, body })
        const next = replies.shift()
        if (next.http) return { data: null, error: { context: { json: async () => next.http } } }
        return { data: next, error: null }
      },
    },
  }
}

test('讀週報：不指定就是最新一份；指定就帶週報 id（W09）', async () => {
  const client = fakeClient([{ ok: true, report: null }, { ok: true, report: { id: 'w0' } }])
  assert.deepEqual(await loadReport({ client }), { ok: true, data: { ok: true, report: null } })
  await loadReport({ client, reportId: 'w0' })
  assert.deepEqual(client.sent.map((s) => [s.name, s.body]), [
    ['weekly-report', { action: 'view' }],
    ['weekly-report', { action: 'view', report_id: 'w0' }],
  ])
})

test('產出、重寄：只送動作與週報 id，不送公司、基準日或金額（PERM-02、CORE-03）', async () => {
  const client = fakeClient([{ ok: true, sent: true }, { ok: true, sent: true }])
  await generateReport({ client })
  await resendReport({ client, reportId: 'w1' })
  assert.deepEqual(client.sent.map((s) => s.body), [{ action: 'generate' }, { action: 'resend', report_id: 'w1' }])
})

test('後端說不行（HTTP 錯誤）：拿到白話說明，不是整包錯誤物件', async () => {
  const client = fakeClient([{ http: { ok: false, error: '只有業務主管可以產出或重寄週報' } }])
  assert.deepEqual(await generateReport({ client }), { ok: false, error: '只有業務主管可以產出或重寄週報' })
})

test('後端回 ok:false（HTTP 200）也當失敗；連不上時給固定說明', async () => {
  assert.deepEqual(await callReport(fakeClient([{ ok: false, error: '找不到這份週報' }]), { action: 'view' }), { ok: false, error: '找不到這份週報' })
  const broken = { functions: { invoke: async () => ({ data: null, error: { context: { json: async () => { throw new Error('not json') } } } }) } }
  const r = await callReport(broken, { action: 'view' })
  assert.equal(r.ok, false)
  assert.match(r.error, /暫時無法使用/)
})
