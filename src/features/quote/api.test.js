// W07 呼叫報價單後端的檢查（假連線，不連資料庫）。執行：node --test
// 規則：TECH-02（docx、PDF 在瀏覽器產生，後端存檔）、QUOTE-06、APV-08（用帶入單號後的資料產生檔案）
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { callQuoteDoc, downloadStored, prepareAndSaveFiles, previewFile, sendQuote, submitQuote, toBase64 } from './api.js'

const FONT = readFileSync(new URL('../../../public/fonts/NotoSansTC-Regular.ttf', import.meta.url)).toString('base64')
const DATA = {
  company: { name: '範例公司', address: null, phone: null },
  quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13', valid_days: 30,
  customer: { name: '範例客戶', contact_name: null, contact_email: null }, owner: { name: '範例業務', email: 'sales@example.com' },
  items: [{ name: '人力', detail: null }], monthly: null,
  price_net: 2000, tax_label: '營業稅 5%', tax: 100, gross: 2100,
  scope_included: ['現場人力'], scope_excluded: [], note: null, locked_at: '2026-10-14T02:00:00+00:00',
}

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

test('先帶入單號，再用帶入後的資料在瀏覽器產生 PDF 與 docx，交給後端存檔（TECH-02、APV-08）', async () => {
  const files = { pdf: { path: 'T1/T1-001/v2/Q-T1-261014-01.pdf', sha256: 'a' }, docx: { path: 'T1/T1-001/v2/Q-T1-261014-01.docx', sha256: 'b' } }
  const client = fakeClient([{ ok: true, quote: { id: 'q2' }, document: { ok: true, data: DATA } }, { ok: true, quote_id: 'q2', files }])
  const r = await prepareAndSaveFiles({ client, caseNo: 'T1-001', quoteId: 'q2', fontBase64: FONT })
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.files, files)
  assert.equal(r.data.quote_no, 'Q-T1-261014-01')

  assert.deepEqual(client.sent.map((s) => s.name), ['quote-doc', 'quote-doc'])
  assert.deepEqual(client.sent[0].body, { action: 'prepare', case_no: 'T1-001', quote_id: 'q2' })
  const form = client.sent[1].body
  assert.ok(form instanceof FormData)
  assert.deepEqual([form.get('action'), form.get('case_no'), form.get('quote_id')], ['save_files', 'T1-001', 'q2'])
  const head = async (key, n) => Buffer.from(new Uint8Array(await form.get(key).arrayBuffer()).subarray(0, n)).toString('latin1')
  assert.equal(await head('pdf', 5), '%PDF-')
  assert.equal(await head('docx', 4), 'PK\u0003\u0004')
})

test('帶入單號被擋下（例如還沒核准），就不產生、不上傳檔案，顯示後端的說明（APV-01）', async () => {
  const client = fakeClient([{ http: { ok: false, error: '這一版還沒有核准完成，不能寄出（狀態：draft）' } }])
  const r = await prepareAndSaveFiles({ client, caseNo: 'T1-001', quoteId: 'q2', fontBase64: FONT })
  assert.deepEqual(r, { ok: false, error: '這一版還沒有核准完成，不能寄出（狀態：draft）' })
  assert.equal(client.sent.length, 1)
})

test('後端沒回應時給白話的錯誤（不含規則編號）', async () => {
  const client = { functions: { invoke: async () => ({ data: null, error: { context: { json: async () => { throw new Error('x') } } } }) } }
  const r = await callQuoteDoc(client, { action: 'view', case_no: 'T1-001' })
  assert.deepEqual(r, { ok: false, error: '報價單服務暫時無法使用，請稍後再試' })
})

test('字型檔轉 base64，大檔分段轉也和標準結果一樣', () => {
  const bytes = new Uint8Array(200_003).map((_, i) => (i * 37) % 256)
  assert.equal(toBase64(bytes.buffer), Buffer.from(bytes).toString('base64'))
})

// ── 6-c：送核、寄出、下載（設計 R-9、R-12；A-104）──

test('送核：呼叫 quote-doc 的 submit（後端先掃描，再用登入者的權杖送核）（APV-01、R-12）', async () => {
  const client = fakeClient([{ ok: true, quote: { id: 'q2', status: 'submitted' } }])
  const r = await submitQuote({ client, caseNo: 'T1-001', quoteId: 'q2' })
  assert.equal(r.ok, true)
  assert.deepEqual(client.sent[0].body, { action: 'submit', case_no: 'T1-001', quote_id: 'q2' })
})

test('寄出：帶入單號 → 產生並存檔 → 寄出，三步依序；回傳已寄出的版本（QUOTE-06、FLOW-03、R-9）', async () => {
  const files = { pdf: { path: 'T1/T1-001/v2/Q-T1-261014-01.pdf', sha256: 'a' }, docx: { path: 'T1/T1-001/v2/Q-T1-261014-01.docx', sha256: 'b' } }
  const client = fakeClient([
    { ok: true, quote: { id: 'q2' }, document: { ok: true, data: DATA } },
    { ok: true, quote_id: 'q2', files },
    { ok: true, quote: { id: 'q2', status: 'sent', sent_on: '2026-10-14' } },
  ])
  const r = await sendQuote({ client, caseNo: 'T1-001', quoteId: 'q2', fontBase64: FONT })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.data.quote.status, 'sent')
  assert.deepEqual(client.sent.map((s) => (s.body instanceof FormData ? s.body.get('action') : s.body.action)), ['prepare', 'save_files', 'send'])
  assert.deepEqual(client.sent[2].body, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
})

test('補完寄出紀錄：只呼叫 send，不重新帶入單號、不重新存檔（A-104 審查 #1）', async () => {
  const client = fakeClient([{ ok: true, quote: { id: 'q2', status: 'sent' }, already_sent: true }])
  const r = await sendQuote({ client, caseNo: 'T1-001', quoteId: 'q2', fontBase64: FONT, resume: true })
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(client.sent.map((s) => s.body), [{ action: 'send', case_no: 'T1-001', quote_id: 'q2' }])
})

test('信已寄出、記錄沒寫完：把 sent 帶給畫面（A-104 審查 #4）', async () => {
  const client = fakeClient([{ http: { ok: false, sent: true, code: 'record_failed', error: '報價信已經寄出，但系統的寄出紀錄沒有寫完。' } }])
  const r = await sendQuote({ client, caseNo: 'T1-001', quoteId: 'q2', fontBase64: FONT, resume: true })
  assert.equal(r.ok, false)
  assert.equal(r.sent, true)
})

test('寄出：存檔失敗就不寄（INV-1）；寄信結果不明時把 unknown 帶給畫面（R-9、FUP-08）', async () => {
  const failSave = fakeClient([{ ok: true, quote: { id: 'q2' }, document: { ok: true, data: DATA } }, { http: { ok: false, error: '上傳的不是 PDF 檔' } }])
  const r1 = await sendQuote({ client: failSave, caseNo: 'T1-001', quoteId: 'q2', fontBase64: FONT })
  assert.deepEqual(r1, { ok: false, error: '上傳的不是 PDF 檔' })
  assert.equal(failSave.sent.length, 2)

  const unknown = fakeClient([
    { ok: true, quote: { id: 'q2' }, document: { ok: true, data: DATA } },
    { ok: true, quote_id: 'q2', files: {} },
    { http: { ok: false, error: '程式中斷，不確定信有沒有寄出。先不要再寄，請系統管理員查寄件備份', unknown: true } },
  ])
  const r2 = await sendQuote({ client: unknown, caseNo: 'T1-001', quoteId: 'q2', fontBase64: FONT })
  assert.equal(r2.ok, false)
  assert.equal(r2.unknown, true)
  assert.match(r2.error, /不確定/)
})

test('下載：寄出後讀 quotes 儲存區存好的檔（自己的登入，只讀得到自己公司的）；讀不到給白話錯誤（QUOTE-06、PERM-02）', async () => {
  const asked = []
  const blob = new Blob(['%PDF-'])
  const client = { storage: { from: (bucket) => ({ download: async (path) => { asked.push([bucket, path]); return path.endsWith('.pdf') ? { data: blob, error: null } : { data: null, error: { message: 'not found' } } } }) } }
  const ok = await downloadStored({ client, path: 'T1/T1-001/v2/Q-T1-261014-01.pdf' })
  assert.deepEqual(ok, { ok: true, blob })
  assert.deepEqual(asked[0], ['quotes', 'T1/T1-001/v2/Q-T1-261014-01.pdf'])
  const bad = await downloadStored({ client, path: 'T1/T1-001/v2/Q-T1-261014-01.docx' })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /下載/)
})

test('寄出前的預覽檔：用畫面上的報價資料當場產生，不存檔（TECH-02）', async () => {
  const pdf = await previewFile({ data: { ...DATA, quote_no: null }, kind: 'pdf', fontBase64: FONT })
  assert.equal(Buffer.from(new Uint8Array(await pdf.arrayBuffer()).subarray(0, 5)).toString('latin1'), '%PDF-')
  const docx = await previewFile({ data: { ...DATA, quote_no: null }, kind: 'docx' })
  assert.equal(Buffer.from(new Uint8Array(await docx.arrayBuffer()).subarray(0, 4)).toString('latin1'), 'PK\u0003\u0004')
})
