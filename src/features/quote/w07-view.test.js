// W07 報價單：把後端 quote-doc 的回應轉成畫面要的資料（步驟 6-c，T-8）。執行：node --test
// 規則：APV-01、APV-05、APV-08、QUOTE-01、QUOTE-03、QUOTE-05、FLOW-03、FUP-08、PERM-03、CORE-03、DEMO-01
// 設計：A-098 R-6、R-9、R-12、AC-3、AC-6；A-104 的變更。只用虛構的「範例」資料。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildW07 } from './w07-view.js'

const DATA = {
  company: { name: '範例公司', address: null, phone: null },
  quote_no: null, quote_date: null, valid_until: null, valid_days: 30,
  customer: { name: '範例客戶', contact_name: '範例窗口', contact_email: 'contact@example.com' }, owner: { name: '範例業務', email: 'sales@example.com' },
  items: [{ name: '人力', detail: null }], monthly: null,
  price_net: 2000, tax_label: '營業稅 5%', tax: 100, gross: 2100,
  scope_included: ['現場人力'], scope_excluded: ['餐飲'], note: null, locked_at: null,
}
const version = (over) => ({ id: 'q2', version_no: 2, status: 'draft', approval_level: 'manager', quote_no: null, quote_date: null, valid_until: null, sent_on: null, files: null, ...over })
const MAIL = {
  ok: true, to: [{ name: '範例窗口', email: 'contact@example.com' }], cc: [{ name: '範例業務', email: 'sales@example.com' }],
  subject: '[測試] 報價單（寄出時帶入單號）', text: '【測試信箱模式】這封信實際寄到組內測試信箱。\n原收件人：範例窗口 <contact@example.com>', sentOn: '2026-10-14', problems: [],
}
function body({ status = 'draft', quote = {}, scan = { ok: true, items: [] }, mail = MAIL, canAct = true, document = { ok: true, data: DATA }, versions } = {}) {
  const q = version({ status, ...quote })
  return {
    ok: true, can_act: canAct,
    case: { case_no: 'C-001', customer_name: '範例客戶', stage: '提案', owner_name: '範例業務' },
    quote: q, versions: versions ?? [q, version({ id: 'q1', version_no: 1, status: 'superseded' })],
    document, scan: canAct ? scan : null, mail: canAct ? mail : null,
  }
}

test('草稿、掃描通過：可以送核；寄出鈕在核准前鎖住（APV-01、R-12、AC-3）', () => {
  const v = buildW07({ body: body() })
  assert.equal(v.submit.enabled, true)
  assert.equal(v.send.enabled, false)
  assert.equal(v.send.locked, true)
  assert.match(v.send.reason, /核准/)
  assert.equal(v.send.label, '寄出報價單（待核准）')
  assert.equal(v.scan.state, 'ok')
  assert.deepEqual(v.steps.map((s) => [s.text, s.current]), [['草稿', true], ['送核中', false], ['已核准', false], ['已寄出', false]])
})

test('退回的版本也能重新送核（APV-05）', () => {
  const v = buildW07({ body: body({ status: 'rejected' }) })
  assert.equal(v.submit.enabled, true)
  assert.equal(v.steps[0].text, '退回')
})

test('已送核：送核鈕停用，顯示等誰核准；寄出仍鎖住（APV-01）', () => {
  const v = buildW07({ body: body({ status: 'submitted', quote: { approval_level: 'manager_gm' } }) })
  assert.equal(v.submit.enabled, false)
  assert.match(v.submit.reason, /已送核.*業務主管＋總經理/)
  assert.equal(v.send.enabled, false)
})

test('已核准、掃描通過：寄出鈕解鎖，確認框內容來自寄信出口的預覽（收件人、副本、測試信箱模式、附件）（R-9、DEMO-01）', () => {
  const v = buildW07({ body: body({ status: 'approved' }) })
  assert.equal(v.send.enabled, true)
  assert.equal(v.send.locked, false)
  assert.equal(v.send.label, '寄出報價單')
  assert.equal(v.send.to, '範例窗口 <contact@example.com>')
  assert.equal(v.send.cc, '範例業務 <sales@example.com>')
  assert.equal(v.send.subject, MAIL.subject)
  assert.equal(v.send.text, MAIL.text)
  assert.match(v.send.attachment, /PDF/)
  assert.equal(v.submit.show, false, '核准後不再顯示送核')
})

test('掃描沒過：列出原因，送核與寄出都停用（QUOTE-01、R-6、AC-6）', () => {
  const scan = { ok: false, items: [{ code: 'internal_data', message: '報價單的「項目明細第 2 項」出現內部資料「成本」，不能給客戶看' }] }
  for (const status of ['draft', 'approved']) {
    const v = buildW07({ body: body({ status, scan }) })
    assert.equal(v.scan.state, 'fail')
    assert.deepEqual(v.scan.items, [scan.items[0].message])
    assert.equal(v.submit.enabled, false)
    assert.equal(v.send.enabled, false)
    assert.match(status === 'draft' ? v.submit.reason : v.send.reason, /掃描/)
  }
})

test('寄信出口預覽有問題（例如沒有窗口信箱）：寄出鈕停用，顯示它的說明', () => {
  const v = buildW07({ body: body({ status: 'approved', mail: { ...MAIL, ok: false, code: 'no_contact', message: '這個案件沒有窗口信箱，報價單不能寄' } }) })
  assert.equal(v.send.enabled, false)
  assert.equal(v.send.reason, '這個案件沒有窗口信箱，報價單不能寄')
})

test('上次寄信結果不明：寄出鈕鎖住，不讓再寄（R-9、FUP-08）', () => {
  const v = buildW07({ body: body({ status: 'approved', mail: { ...MAIL, ok: false, code: 'send_unknown', message: '這封信正在寄，或上次的結果還不確定。先不要再寄，請系統管理員查寄件備份' } }) })
  assert.equal(v.send.enabled, false)
  assert.match(v.send.reason, /不確定/)
})

test('上次已寄出、記錄沒寫完：按鈕改成「補完寄出紀錄」，可以按（R-9）', () => {
  const v = buildW07({ body: body({ status: 'approved', mail: { ...MAIL, ok: false, code: 'already_sent', message: '這封信已經寄過了' } }) })
  assert.equal(v.send.enabled, true)
  assert.equal(v.send.label, '補完寄出紀錄')
  assert.equal(v.send.resume, true, '補完時只呼叫 send，不重新產生單號與檔案（A-104 審查 #1）')
  assert.equal(buildW07({ body: body({ status: 'approved' }) }).send.resume, false)
})

test('已寄出：顯示單號、報價日、有效期限，可以下載存好的檔；送核與寄出都不再顯示（QUOTE-03、QUOTE-05、QUOTE-06）', () => {
  const files = { pdf: { path: 'T1/C-001/v2/Q-T1-261014-01.pdf', sha256: 'a' }, docx: { path: 'T1/C-001/v2/Q-T1-261014-01.docx', sha256: 'b' } }
  const quote = { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13', sent_on: '2026-10-14', files }
  const v = buildW07({ body: body({ status: 'sent', quote, mail: { ...MAIL, ok: false, code: 'already_sent', message: '這封信已經寄過了' } }) })
  assert.deepEqual(v.sent, { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13', sent_on: '2026-10-14' })
  assert.deepEqual(v.downloads, { stored: true, pdf: files.pdf.path, docx: files.docx.path })
  assert.equal(v.submit.show, false)
  assert.equal(v.send.show, false)
  assert.equal(v.head.quote_no, 'Q-T1-261014-01')
  assert.equal(v.steps.find((s) => s.current).text, '已寄出')
})

test('還沒寄出：下載的是當場產生的預覽檔，單號顯示「寄出時帶入」（APV-08）', () => {
  const v = buildW07({ body: body() })
  assert.deepEqual(v.downloads, { stored: false, pdf: null, docx: null })
  assert.equal(v.head.quote_no, '寄出時帶入')
  assert.equal(v.sent, null)
})

test('主管、總經理（唯讀）：看得到預覽與下載，送核、寄出都停用，掃描卡說明只有負責業務看得到（PERM-03）', () => {
  const v = buildW07({ body: body({ status: 'approved', canAct: false }) })
  assert.equal(v.readOnly, true)
  assert.equal(v.submit.enabled, false)
  assert.equal(v.send.enabled, false)
  assert.equal(v.scan.state, 'hidden')
  assert.match(v.send.reason, /負責業務/)
  assert.ok(v.document.ok)
})

test('處理中：按鈕都停用（避免連按兩次）', () => {
  const draft = buildW07({ body: body(), busy: true })
  assert.equal(draft.submit.enabled, false)
  const approved = buildW07({ body: body({ status: 'approved' }), busy: true })
  assert.equal(approved.send.enabled, false)
})

test('報價資料產生不了：顯示原因，送核、寄出都停用（R-3）', () => {
  const document = { ok: false, error: { reason: '產業設定沒有正確的報價有效天數（提醒設定 quote_valid_days）', sheet: '提醒設定', row: 3 } }
  const v = buildW07({ body: body({ status: 'approved', document }) })
  assert.match(v.documentError, /有效天數.*提醒設定.*第 3 列/)
  assert.equal(v.submit.enabled, false)
  assert.equal(v.send.enabled, false)
})

test('預覽資料原樣照搬，畫面不算任何金額（CORE-03）', () => {
  const v = buildW07({ body: body() })
  assert.equal(v.document.data, DATA)
})

test('版本紀錄：新的在前，狀態有標籤，寄出的列單號與寄出日、被取代的註明（APV-08、QUOTE-05）', () => {
  const versions = [
    version({ id: 'q3', version_no: 3, status: 'approved' }),
    version({ id: 'q2', version_no: 2, status: 'sent', quote_no: 'Q-T1-261014-01', sent_on: '2026-10-14' }),
    version({ id: 'q1', version_no: 1, status: 'superseded' }),
  ]
  const v = buildW07({ body: body({ status: 'approved', quote: { id: 'q3', version_no: 3 }, versions }) })
  assert.deepEqual(v.versions.map((r) => [r.version, r.status_label, r.note, r.current]), [
    ['第 3 版', '已核准', '', true],
    ['第 2 版', '已寄出', 'Q-T1-261014-01，2026-10-14 寄出', false],
    ['第 1 版', '已取代', '改價後由新版本取代', false],
  ])
  assert.deepEqual(v.versions.map((r) => r.status_kind), ['success', 'info', 'neutral'])
})

// 設計 R-13、AC-11（STG-05）：匯入的舊報價沒有預覽，畫面不顯示錯誤，負責業務照後端給的名字
test('匯入的舊報價：沒有錯誤文字、標明是匯入、已寄出的資訊與負責業務照常顯示（STG-05、R-13、AC-11）', () => {
  const sentQuote = { quote_no: 'Q-T1-260916-01', quote_date: '2026-09-16', sent_on: '2026-09-16', version_no: 1 }
  const v = buildW07({ body: body({ status: 'sent', quote: sentQuote, document: { ok: false, imported: true }, scan: null, mail: null, versions: [version({ id: 'q2', status: 'sent', ...sentQuote })] }) })
  assert.equal(v.imported, true)
  assert.equal(v.documentError, null)
  assert.equal(v.head.owner_name, '範例業務')
  assert.equal(v.head.quote_no, 'Q-T1-260916-01')
  assert.equal(v.sent.sent_on, '2026-09-16')
  assert.equal(v.send.show, false)
  assert.equal(v.scan.state, 'hidden', '沒有掃描結果就不顯示掃描')
})

test('一般報價資料產生不了：仍然顯示錯誤原因，不當成匯入（R-3）', () => {
  const v = buildW07({ body: body({ document: { ok: false, error: { reason: '找不到這一版用的產業設定，無法產生報價單' } } }) })
  assert.equal(v.imported, false)
  assert.match(v.documentError, /產業設定/)
})
