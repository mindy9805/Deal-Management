// 後端函式 quote-doc 的處理流程檢查（假資料層，不連資料庫）。執行：node --test
// 規則：QUOTE-06、TECH-02（瀏覽器產生檔案、後端存檔）、APV-01、APV-08、PERM-02、PERM-03、CORE-03、CORE-05
// 設計：A-098 R-2、R-7、R-8、INV-1；tracker T-5（view、prepare、存檔）
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createQuoteData, QuoteDataError } from './data.js'
import { handleQuoteDoc } from './handlers.js'

const CONTENT = {
  fields: [{ row: 2, code: 'qty', name: '數量', type: '數字', required: true }],
  params: [{ code: 'mgmt_rate', value: '0.1' }, { code: 'target_margin', value: '0.3' }, { code: 'min_margin', value: '0.15' }],
  derived: [],
  items: [{ row: 2, code: 'labor', name: '人力', category: '人力', formula: 'qty * 100' }],
  scope: [{ row: 3, item: '現場人力', condition: '1', when_true: '包含', when_false: '' }],
  reminders: [{ code: 'quote_valid_days', value: '30' }],
}
const PDF = new TextEncoder().encode('%PDF-1.3 範例')
const DOCX = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

function fixture({ role = 'sales', person = 'owner', quote = {} } = {}) {
  const state = {
    who: { person: { id: person }, client: { code: 'T1' }, role },
    case: { id: 'case-1', client_code: 'T1', case_no: 'T1-001', customer_name: '範例客戶', contact_name: '範例窗口',
      contact_email: 'contact@example.com', owner_person_id: 'owner', industry_config_id: 'cfg-1', is_imported: false },
    quotes: [
      { id: 'q2', version_no: 2, status: 'approved', price_net: 2000, tax: 100, gross: 2100, quote_no: null, quote_date: null,
        valid_until: null, calc_result_id: 'calc-1', summary: { cost: 999 }, files: null, ...quote },
      { id: 'q1', version_no: 1, status: 'superseded', price_net: 1500, tax: 75, gross: 1575, quote_no: null, quote_date: null,
        valid_until: null, calc_result_id: 'calc-1', summary: {}, files: null },
    ],
    sources: {
      calc: { id: 'calc-1', status: 'ok', industry_config_id: 'cfg-1', items: [{ name: '人力', category: '人力', amount: 1000, manual: false }],
        inputs: { field_values: { qty: 10 }, manual_items: [] } },
      config: { id: 'cfg-1', content: CONTENT },
      requirement: null,
      client: { name: '範例公司' },
      owner: { name: '範例業務', email: 'sales@example.com' },
      lockedAt: '2026-10-14T02:00:00+00:00',
    },
    baseDate: '2026-10-14',
    reads: [], // 讀過哪些版本的來源資料（R-13：匯入的舊報價不該讀）
  }
  const calls = []
  const db = {
    whoami: async () => state.who,
    readCase: async (token, caseNo, clientCode) => (caseNo === state.case.case_no && clientCode === state.case.client_code ? state.case : null),
    readQuotes: async () => state.quotes,
    readSources: async (token, caseRow, q) => { state.reads.push(q.id); return { ...state.sources, baseDate: state.baseDate, quoteId: q.id } },
    readOwner: async () => state.sources.owner,
    prepare: async (token, quoteId) => {
      calls.push(['prepare', quoteId])
      Object.assign(state.quotes.find((q) => q.id === quoteId), { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' })
      return { quote_id: quoteId, quote_no: 'Q-T1-261014-01' }
    },
    upload: async (path, bytes, type) => { calls.push(['upload', path, sha(bytes), type]) },
    recordFiles: async (args) => { calls.push(['record', args]); return { quote_id: args.p_quote_id, files: args.p_files } },
    submit: async (token, quoteId) => {
      calls.push(['submit', quoteId])
      state.quotes.find((q) => q.id === quoteId).status = 'submitted'
      return { quote_id: quoteId, status: 'submitted' }
    },
    finish: async (args) => {
      calls.push(['finish', args])
      Object.assign(state.quotes.find((q) => q.id === args.p_quote_id), { status: 'sent', sent_on: args.p_sent_on })
      return { quote_id: args.p_quote_id, status: 'sent', sent_on: args.p_sent_on, mail_log_id: args.p_mail_log_id }
    },
  }
  // 假的寄信出口（6-c）：只模仿這裡會用到的部分——查「成本」與「別家公司」兩種字、報價還沒核准的問題、測試信箱模式的主旨與內文
  const mailCalls = []
  state.sendResult = { ok: true, mailLogId: 'log-1', gmailMessageId: 'gm-1', gmailThreadId: 'th-1', sentOn: '2026-10-14' }
  const problemsOf = (subject, text) => [['主旨', subject], ...text.split('\n').map((line, i) => [`內文第 ${i + 1} 行`, line])].flatMap(([where, line]) => [
    ...(line.includes('成本') ? [{ code: 'internal_data', message: `${where}出現內部資料「成本」，不能給客戶看` }] : []),
    ...(line.includes('別家公司') ? [{ code: 'other_case_data', message: `${where}出現其他案件的客戶名稱` }] : []),
  ])
  const mail = {
    previewMail: async (m) => {
      mailCalls.push(['preview', m])
      if (state.mailStop) return { ok: false, ...state.mailStop }
      // 這一版已有寄送中或已寄出的寄信紀錄：真的寄信出口只回這一個問題（_shared/mail/checks.js 的 R-7）
      if (state.mailLog) {
        const message = state.mailLog === 'already_sent' ? '這封信已經寄過了' : '這封信正在寄，或上次的結果還不確定'
        return { ok: false, code: state.mailLog, message, to: [], cc: [], subject: m.subject, text: m.text, sentOn: '2026-10-14', problems: [{ code: state.mailLog, message }] }
      }
      const q = state.quotes.find((x) => x.id === m.refId)
      const problems = [...(q?.status === 'approved' ? [] : [{ code: 'quote_not_approved', message: '報價還沒有核准完成，不能寄' }]), ...problemsOf(m.subject, m.text)]
      return {
        ok: problems.length === 0, ...(problems.length ? { code: problems[0].code, message: problems.map((p) => p.message).join('；') } : {}),
        to: [{ name: '範例窗口', email: 'contact@example.com' }], cc: [{ name: '範例業務', email: 'sales@example.com' }],
        subject: `[測試] ${m.subject}`, text: `【測試信箱模式】這封信實際寄到組內測試信箱。\n${m.text}`, sentOn: '2026-10-14', problems,
      }
    },
    sendMail: async (m) => { mailCalls.push(['send', m]); return state.sendResult },
  }
  MAILS.set(db, mail)
  return { state, calls, db, mail, mailCalls }
}

const MAILS = new WeakMap()
const run = (db, args, token = 'token') => handleQuoteDoc(db, token, args, MAILS.get(db))

test('沒登入、不支援的動作、找不到的案件都先擋下（PERM-02）', async () => {
  const { db } = fixture()
  assert.equal((await run(db, { action: 'view', case_no: 'T1-001' }, '')).status, 401)
  assert.equal((await run(db, { action: 'delete', case_no: 'T1-001' })).status, 400)
  assert.equal((await run(db, { action: 'view', case_no: 'X-999' })).status, 404)
})

test('view：回傳最新一版的客戶版報價資料與版本清單，沒有內部金額（QUOTE-01、R-2）', async () => {
  const { db } = fixture()
  const r = await run(db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.status, 200)
  assert.equal(r.body.ok, true)
  assert.equal(r.body.quote.id, 'q2')
  assert.deepEqual(r.body.versions.map((v) => [v.version_no, v.status]), [[2, 'approved'], [1, 'superseded']])
  assert.equal(r.body.document.ok, true)
  assert.equal(r.body.document.data.price_net, 2000)
  assert.equal(r.body.document.data.locked_at, '2026-10-14T02:00:00+00:00')
  assert.ok(!JSON.stringify(r.body).includes('999'), '摘要裡的內部金額不能回傳')
  assert.ok(!('summary' in r.body.quote))
})

test('view：業務主管與總經理也能看（W07 唯讀），可以指定版本（page-spec）', async () => {
  const { db } = fixture({ role: 'gm', person: 'boss' })
  const r = await run(db, { action: 'view', case_no: 'T1-001', quote_id: 'q1' })
  assert.equal(r.status, 200)
  assert.equal(r.body.quote.id, 'q1')
  assert.equal((await run(db, { action: 'view', case_no: 'T1-001', quote_id: 'nope' })).status, 404)
})

// 設計 R-13、AC-11（STG-05）：匯入的舊報價沒有試算結果與產業設定，不組預覽，不是錯誤
function importedFixture(over = {}) {
  const f = fixture(over)
  f.state.case.is_imported = true
  f.state.case.industry_config_id = null
  f.state.quotes = [
    { id: 'q1', version_no: 1, status: 'sent', price_net: 50000, tax: null, gross: null, quote_no: 'Q-T1-260916-01', quote_date: '2026-09-16',
      valid_until: null, sent_on: '2026-09-16', calc_result_id: null, summary: null, files: null, is_imported: true },
  ]
  return f
}

test('view：匯入的舊報價（沒有試算結果）不組預覽、不當成錯誤；負責業務從案件讀（STG-05、R-13、AC-11）', async () => {
  const { db, state, mailCalls } = importedFixture()
  const r = await run(db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.status, 200)
  assert.equal(r.body.ok, true)
  assert.deepEqual(r.body.document, { ok: false, imported: true })
  assert.equal(r.body.case.owner_name, '範例業務')
  assert.equal(r.body.quote.quote_no, 'Q-T1-260916-01')
  assert.equal(r.body.quote.sent_on, '2026-09-16')
  assert.equal(r.body.scan, null)
  assert.equal(r.body.mail, null)
  assert.deepEqual(state.reads, [], '不讀試算與產業設定')
  assert.deepEqual(mailCalls, [], '不跑寄前掃描、不呼叫寄信出口')
  assert.ok(!JSON.stringify(r.body).includes('tax_label'), '沒有報價資料')
})

test('view：匯入的舊報價，can_act 照舊只看是不是負責業務；主管、總經理一樣能看（PERM-03）', async () => {
  const owner = await run(importedFixture().db, { action: 'view', case_no: 'T1-001' })
  assert.equal(owner.body.can_act, true)
  const gm = await run(importedFixture({ role: 'gm', person: 'boss' }).db, { action: 'view', case_no: 'T1-001' })
  assert.equal(gm.status, 200)
  assert.equal(gm.body.can_act, false)
  assert.deepEqual(gm.body.document, { ok: false, imported: true })
})

test('view：匯入案件的舊報價被改價取代（已取代）後，仍然不組預覽（R-13）', async () => {
  const { db, state } = importedFixture()
  state.quotes[0].status = 'superseded'
  const r = await run(db, { action: 'view', case_no: 'T1-001' })
  assert.deepEqual(r.body.document, { ok: false, imported: true })
})

test('view：匯入案件改價開的新版本有試算結果，照舊組預覽（R-13：只有「匯入而且沒有試算結果」才跳過）', async () => {
  const { db, state } = importedFixture()
  state.quotes.unshift({ id: 'q2', version_no: 2, status: 'approved', price_net: 2000, tax: 100, gross: 2100, quote_no: null, quote_date: null,
    valid_until: null, sent_on: null, calc_result_id: 'calc-1', summary: {}, files: null, is_imported: false })
  const r = await run(db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.body.quote.id, 'q2')
  assert.equal(r.body.document.ok, true)
  const old = await run(db, { action: 'view', case_no: 'T1-001', quote_id: 'q1' })
  assert.deepEqual(old.body.document, { ok: false, imported: true })
})

test('view：匯入案件沒有試算就改價開的新版本（不是匯入、也沒有試算結果）照舊組預覽，不能當成匯入（R-13：判斷要兩個條件都符合）', async () => {
  const { db, state } = importedFixture()
  state.quotes.unshift({ id: 'q2', version_no: 2, status: 'draft', price_net: 2000, tax: 100, gross: 2100, quote_no: null, quote_date: null,
    valid_until: null, sent_on: null, calc_result_id: null, summary: { base: 'imported' }, files: null, is_imported: false })
  state.sources.calc = null
  state.sources.config = null // 這案件沒有產業設定：真的組不出來時，要照實顯示原因，不能被「匯入」蓋掉
  const r = await run(db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.body.quote.id, 'q2')
  assert.notEqual(r.body.document.imported, true)
  assert.equal(r.body.document.ok, false)
  assert.match(r.body.document.error.reason, /產業設定/)
  assert.deepEqual(state.reads, ['q2'], '照舊讀來源資料')
})

test('view：匯入的舊報價，案件還沒有負責業務時 owner_name 是 null，不出錯（FUP-02）', async () => {
  const { db, state } = importedFixture()
  state.case.owner_person_id = null
  state.sources.owner = null
  const r = await run(db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.status, 200)
  assert.equal(r.body.case.owner_name, null)
})

test('資料層：readOwner 用呼叫者的權杖讀負責業務，沒有負責業務就不查（PERM-02）', async () => {
  const seen = []
  const fetcher = async (u, init) => { seen.push([String(u), init.headers.Authorization]); return new Response(JSON.stringify([{ name: '範例業務', email: 'sales@example.com' }]), { status: 200 }) }
  const data = createQuoteData({ url: 'https://x.test', anonKey: 'anon', serviceKey: 'svc', fetcher })
  assert.deepEqual(await data.readOwner('tok', { owner_person_id: 'owner' }), { name: '範例業務', email: 'sales@example.com' })
  assert.equal(seen.length, 1)
  assert.match(seen[0][0], /\/rest\/v1\/people\?/)
  assert.equal(seen[0][1], 'Bearer tok')
  assert.equal(await data.readOwner('tok', { owner_person_id: null }), null)
  assert.equal(seen.length, 1, '沒有負責業務就不呼叫資料庫')
})

test('view：報價資料產生不了時照樣回應，附上原因與列號（R-3）', async () => {
  const { db, state } = fixture()
  state.sources.config = { id: 'cfg-1', content: { ...CONTENT, reminders: [] } }
  const r = await run(db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.status, 200)
  assert.equal(r.body.document.ok, false)
  assert.match(r.body.document.error.reason, /有效天數/)
})

test('prepare：只有負責業務能按；先確認報價資料產生得出來，再帶入單號，回傳帶入後的資料（APV-01、QUOTE-05、R-7）', async () => {
  const other = fixture({ person: 'someone' })
  assert.equal((await run(other.db, { action: 'prepare', case_no: 'T1-001', quote_id: 'q2' })).status, 403)
  assert.deepEqual(other.calls, [])
  const gm = fixture({ role: 'gm', person: 'owner' })
  assert.equal((await run(gm.db, { action: 'prepare', case_no: 'T1-001', quote_id: 'q2' })).status, 403)

  const broken = fixture()
  broken.state.sources.config = { id: 'cfg-1', content: { ...CONTENT, reminders: [] } }
  const bad = await run(broken.db, { action: 'prepare', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(bad.status, 409)
  assert.deepEqual(broken.calls, [], '報價資料有錯就不寫單號')

  const { db, calls } = fixture()
  const r = await run(db, { action: 'prepare', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(calls, [['prepare', 'q2']])
  assert.equal(r.body.document.data.quote_no, 'Q-T1-261014-01')
  assert.equal(r.body.document.data.valid_until, '2026-11-13')
})

test('prepare：資料庫擋下時，把資料庫給的說明傳給畫面（APV-01：沒核准不能寄）', async () => {
  const { db } = fixture()
  db.prepare = async () => { throw new QuoteDataError(400, { code: '55000', message: '這一版還沒有核准完成，不能寄出（狀態：draft）' }) }
  const r = await run(db, { action: 'prepare', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 409)
  assert.match(r.body.error, /還沒有核准完成/)
})

test('save_files：存兩個檔到 <代碼>/<案件編號>/v<版本>/<單號>，雜湊值由後端自己算，再記進資料庫（QUOTE-06、R-8、INV-1）', async () => {
  const { db, calls } = fixture({ quote: { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' } })
  const r = await run(db, { action: 'save_files', case_no: 'T1-001', quote_id: 'q2', pdf: PDF, docx: DOCX })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const files = {
    pdf: { path: 'T1/T1-001/v2/Q-T1-261014-01.pdf', sha256: sha(PDF) },
    docx: { path: 'T1/T1-001/v2/Q-T1-261014-01.docx', sha256: sha(DOCX) },
  }
  assert.deepEqual(calls, [
    ['upload', files.pdf.path, sha(PDF), 'application/pdf'],
    ['upload', files.docx.path, sha(DOCX), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['record', { p_actor: 'owner', p_quote_id: 'q2', p_files: files }],
  ])
  assert.deepEqual(r.body, { ok: true, quote_id: 'q2', files })
})

test('save_files：不是負責業務、沒核准、還沒帶入今天的單號，都不存任何檔（APV-01、APV-08、CORE-05）', async () => {
  const ready = { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' }
  const cases = [
    [fixture({ person: 'someone', quote: ready }), 403],
    [fixture({ quote: { ...ready, status: 'submitted' } }), 409],
    [fixture({ quote: { ...ready, status: 'sent' } }), 409],
    [fixture({ quote: { quote_no: null } }), 409],
    [fixture({ quote: { ...ready, quote_date: '2026-10-13' } }), 409],
  ]
  for (const [{ db, calls }, status] of cases) {
    const r = await run(db, { action: 'save_files', case_no: 'T1-001', quote_id: 'q2', pdf: PDF, docx: DOCX })
    assert.equal(r.status, status, JSON.stringify(r.body))
    assert.deepEqual(calls, [])
  }
})

test('save_files：PDF 要是 PDF、docx 要是 zip、大小在寄信出口的上限內，否則不存（QUOTE-06）', async () => {
  const ready = { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' }
  const big = new Uint8Array(3 * 1024 * 1024 + 1); big.set(PDF)
  for (const files of [
    { pdf: DOCX, docx: DOCX }, { pdf: PDF, docx: PDF }, { pdf: big, docx: DOCX }, { pdf: PDF }, { pdf: 'abc', docx: DOCX },
  ]) {
    const { db, calls } = fixture({ quote: ready })
    const r = await run(db, { action: 'save_files', case_no: 'T1-001', quote_id: 'q2', ...files })
    assert.equal(r.status, 400)
    assert.deepEqual(calls, [])
  }
})

test('save_files：上傳失敗就不記進資料庫（INV-1：資料庫的雜湊值一定對得上儲存區的檔）', async () => {
  const { db, calls } = fixture({ quote: { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' } })
  db.upload = async (path) => { calls.push(['upload', path]); throw Object.assign(new Error('storage down'), { status: 503 }) }
  const r = await run(db, { action: 'save_files', case_no: 'T1-001', quote_id: 'q2', pdf: PDF, docx: DOCX })
  assert.equal(r.status, 500)
  assert.ok(!calls.some(([kind]) => kind === 'record'))
})

test('save_files：這一版已經存過同一個單號的檔，就沿用已存的檔，不覆蓋（INV-1：重按寄出時，docx 每次產生的位元組不同，覆蓋後記錄失敗會對不上）', async () => {
  const ready = { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' }
  const saved = {
    pdf: { path: 'T1/T1-001/v2/Q-T1-261014-01.pdf', sha256: 'a'.repeat(64) },
    docx: { path: 'T1/T1-001/v2/Q-T1-261014-01.docx', sha256: 'b'.repeat(64) },
  }
  const { db, calls } = fixture({ quote: { ...ready, files: saved } })
  const r = await run(db, { action: 'save_files', case_no: 'T1-001', quote_id: 'q2', pdf: PDF, docx: DOCX })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(calls, [])
  assert.deepEqual(r.body, { ok: true, quote_id: 'q2', files: saved, reused: true })

  // 存過的是別的單號（例如換了基準日、重新帶入單號）：照常存新檔
  const older = { pdf: { path: 'T1/T1-001/v2/Q-T1-261013-01.pdf', sha256: 'a'.repeat(64) }, docx: { path: 'T1/T1-001/v2/Q-T1-261013-01.docx', sha256: 'b'.repeat(64) } }
  const other = fixture({ quote: { ...ready, files: older } })
  const again = await run(other.db, { action: 'save_files', case_no: 'T1-001', quote_id: 'q2', pdf: PDF, docx: DOCX })
  assert.equal(again.status, 200, JSON.stringify(again.body))
  assert.equal(other.calls.filter(([kind]) => kind === 'upload').length, 2)
  assert.equal(again.body.files.pdf.path, 'T1/T1-001/v2/Q-T1-261014-01.pdf')
})

test('資料層：檔案用管理金鑰上傳到 quotes 儲存區、可以覆蓋（還沒寄出的重存）；路徑逐段編碼（TECH-03）', async () => {
  const seen = []
  const fetcher = async (url, init) => { seen.push({ url: String(url), init }); return new Response('{"Key":"ok"}', { status: 200 }) }
  const data = createQuoteData({ url: 'http://db.test', anonKey: 'anon', serviceKey: 'sb_secret_x', fetcher })
  await data.upload('T1/T1 001/v2/Q-T1-261014-01.pdf', PDF, 'application/pdf')
  assert.equal(seen[0].url, 'http://db.test/storage/v1/object/quotes/T1/T1%20001/v2/Q-T1-261014-01.pdf')
  assert.equal(seen[0].init.method, 'POST')
  assert.equal(seen[0].init.headers.apikey, 'sb_secret_x')
  assert.equal(seen[0].init.headers['x-upsert'], 'true')
  assert.equal(seen[0].init.headers['Content-Type'], 'application/pdf')
  assert.equal(seen[0].init.headers.Authorization, undefined, '新式金鑰只放 apikey')
})

// ── 6-c：寄前掃描、送核、寄出（設計 R-6、R-9、R-12；A-104）──

const READY = { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' }
const SAVED = {
  pdf: { path: 'T1/T1-001/v2/Q-T1-261014-01.pdf', sha256: 'a'.repeat(64) },
  docx: { path: 'T1/T1-001/v2/Q-T1-261014-01.docx', sha256: 'b'.repeat(64) },
}
const withItem = (f, name) => {
  f.state.sources.calc.items = [...f.state.sources.calc.items, { name, category: '人力', amount: 300, manual: true }]
  return f
}

test('view：負責業務看得到寄前掃描結果與報價信的預覽（收件人、副本、測試信箱模式），掃描用寄信出口同一套規則（QUOTE-01、SEC-04、R-6、R-9）', async () => {
  const { db, mailCalls } = fixture()
  const r = await run(db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.can_act, true)
  assert.deepEqual(r.body.case, { case_no: 'T1-001', customer_name: '範例客戶', stage: null, owner_name: '範例業務' })
  assert.deepEqual(r.body.scan, { ok: true, items: [] })
  assert.equal(r.body.mail.to[0].email, 'contact@example.com')
  assert.equal(r.body.mail.cc[0].email, 'sales@example.com')
  assert.match(r.body.mail.subject, /^\[測試\] 報價單/)
  assert.match(r.body.mail.text, /測試信箱模式/)
  // 兩次預覽：一次掃報價單每一欄，一次是真的報價信；都只傳寄信出口規定的欄位
  assert.equal(mailCalls.length, 2)
  for (const [, m] of mailCalls) assert.deepEqual(Object.keys(m).sort(), ['kind', 'refId', 'subject', 'text', 'token'])
  assert.ok(mailCalls.every(([, m]) => m.kind === 'quote' && m.refId === 'q2' && m.token === 'token'))
  assert.ok(mailCalls.some(([, m]) => m.text.split('\n').includes('人力')), '報價單的項目名稱要送去掃描')
})

test('view：報價單某一欄有內部用詞，掃描沒過，訊息說是報價單的哪一欄；「還沒核准」不算掃描問題（QUOTE-01、AC-6）', async () => {
  const f = withItem(fixture({ quote: { status: 'draft' } }), '人力成本')
  const r = await run(f.db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.status, 200)
  assert.equal(r.body.scan.ok, false)
  // 手動項目會同時列在項目明細與範圍包含（QUOTE-02），兩欄都標出來
  assert.deepEqual(r.body.scan.items.map((p) => p.code), ['internal_data', 'internal_data'])
  assert.match(r.body.scan.items[0].message, /^報價單的「項目明細第 2 項」出現內部資料「成本」/)
  assert.match(r.body.scan.items[1].message, /^報價單的「範圍包含第 2 項」/)
  assert.ok(!r.body.scan.items.some((p) => p.code === 'quote_not_approved'))
})

test('view：報價信本身有問題（例如窗口名稱是別家公司）也列進掃描結果，標明是報價信（SEC-04）', async () => {
  const f = fixture()
  f.state.case.contact_name = '別家公司窗口'
  const r = await run(f.db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.body.scan.ok, false)
  assert.ok(r.body.scan.items.some((p) => p.code === 'other_case_data' && /^報價信的內文第 1 行/.test(p.message)), JSON.stringify(r.body.scan))
})

test('view：主管、總經理（唯讀）不跑掃描、不預覽報價信，can_act 是 false（PERM-03）', async () => {
  const { db, mailCalls } = fixture({ role: 'gm', person: 'boss' })
  const r = await run(db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.status, 200)
  assert.equal(r.body.can_act, false)
  assert.equal(r.body.scan, null)
  assert.equal(r.body.mail, null)
  assert.deepEqual(mailCalls, [])
})

test('view：寄信出口讀不到資料時，掃描結果寫明「沒有完成」，不當成通過（R-6）', async () => {
  const f = fixture()
  f.state.mailStop = { code: 'log_failed', message: '資料庫讀不到或寫不進去，所以信沒有寄出，請稍後再按' }
  const r = await run(f.db, { action: 'view', case_no: 'T1-001' })
  assert.equal(r.body.scan.ok, false)
  assert.match(r.body.scan.items[0].message, /掃描沒有完成/)
})

test('submit：掃描通過才送核，用呼叫者的權杖呼叫既有的 submit_quote（APV-01、APV-05、R-12）', async () => {
  const { db, calls } = fixture({ quote: { status: 'draft' } })
  const r = await run(db, { action: 'submit', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(calls, [['submit', 'q2']])
  assert.equal(r.body.quote.status, 'submitted')
})

test('submit：掃描沒過、不是負責業務，都不送核（QUOTE-01、PERM-03、AC-6）', async () => {
  const bad = withItem(fixture({ quote: { status: 'draft' } }), '人力成本')
  const r = await run(bad.db, { action: 'submit', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 409)
  assert.match(r.body.error, /寄前掃描沒有通過/)
  assert.equal(r.body.scan.ok, false)
  assert.deepEqual(bad.calls, [])

  const other = fixture({ person: 'someone', quote: { status: 'draft' } })
  assert.equal((await run(other.db, { action: 'submit', case_no: 'T1-001', quote_id: 'q2' })).status, 403)
  assert.deepEqual(other.calls, [])
})

test('submit：資料庫擋下（例如已經送核）時，把說明傳給畫面', async () => {
  const { db } = fixture({ quote: { status: 'draft' } })
  db.submit = async () => { throw new QuoteDataError(400, { code: '55000', message: '這一版目前不能送核（狀態：submitted）' }) }
  const r = await run(db, { action: 'submit', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 409)
  assert.match(r.body.error, /不能送核/)
})

test('prepare：掃描沒過就不帶入單號（R-6：寄出前掃描）', async () => {
  const f = withItem(fixture(), '人力成本')
  const r = await run(f.db, { action: 'prepare', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 409)
  assert.match(r.body.error, /寄前掃描沒有通過/)
  assert.deepEqual(f.calls, [])
})

test('send：再掃描一次 → 經寄信出口寄出（主旨有單號、內文不放金額）→ 記下已寄出、寄出日與寄信紀錄（QUOTE-06、FLOW-03、R-9、AC-5）', async () => {
  const { db, calls, mailCalls } = fixture({ quote: { ...READY, files: SAVED } })
  const r = await run(db, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const sent = mailCalls.filter(([kind]) => kind === 'send')
  assert.equal(sent.length, 1)
  const [, m] = sent[0]
  assert.deepEqual(Object.keys(m).sort(), ['kind', 'refId', 'subject', 'text', 'token'], '收件人、附件由寄信出口自己查，不能傳')
  assert.deepEqual([m.kind, m.refId, m.token, m.subject], ['quote', 'q2', 'token', '報價單 Q-T1-261014-01'])
  for (const n of ['2000', '2,000', '2100', '2,100']) assert.ok(!m.text.includes(n), `報價信內文不能有金額 ${n}`)
  assert.deepEqual(calls, [['finish', { p_actor: 'owner', p_quote_id: 'q2', p_mail_log_id: 'log-1', p_sent_on: '2026-10-14' }]])
  assert.equal(r.body.quote.status, 'sent')
  assert.equal(r.body.quote.sent_on, '2026-10-14')
})

test('send：寄信出口回「已經寄過」（上次寄出了、記錄沒寫完）→ 用原本的寄信紀錄補完（R-9）', async () => {
  const { db, calls, state } = fixture({ quote: { ...READY, files: SAVED } })
  state.sendResult = { ok: false, code: 'already_sent', message: '這封信已經寄過了', unknown: false, mailLogId: 'log-0', sentOn: '2026-10-14' }
  const r = await run(db, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(calls, [['finish', { p_actor: 'owner', p_quote_id: 'q2', p_mail_log_id: 'log-0', p_sent_on: '2026-10-14' }]])
})

test('send：不確定有沒有寄出 → 不記錄、回 unknown，畫面要鎖住不讓再寄（R-9、FUP-08）', async () => {
  const { db, calls, state } = fixture({ quote: { ...READY, files: SAVED } })
  state.sendResult = { ok: false, code: 'send_unknown', message: '程式中斷，不確定信有沒有寄出。先不要再寄，請系統管理員查寄件備份', unknown: true, mailLogId: 'log-2', sentOn: null }
  const r = await run(db, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 409)
  assert.equal(r.body.unknown, true)
  assert.match(r.body.error, /不確定/)
  assert.deepEqual(calls, [])
})

test('send：寄送失敗 → 顯示原因，不記寄出日（FUP-08）；已經寄過但沒有寄信紀錄也不亂補', async () => {
  for (const result of [
    { ok: false, code: 'gmail_rejected', message: 'Gmail 拒絕寄出', unknown: false, mailLogId: 'log-3', sentOn: null },
    { ok: false, code: 'already_sent', message: '這封信已經寄過了', unknown: false, mailLogId: null, sentOn: null },
  ]) {
    const { db, calls, state } = fixture({ quote: { ...READY, files: SAVED } })
    state.sendResult = result
    const r = await run(db, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
    assert.equal(r.status, 409, JSON.stringify(r.body))
    assert.ok(r.body.error)
    assert.deepEqual(calls, [])
  }
})

test('send：不是負責業務、沒核准、還沒帶入單號或存檔、掃描沒過，都不寄（APV-01、APV-08、QUOTE-01、AC-3）', async () => {
  const cases = [
    [fixture({ person: 'someone', quote: { ...READY, files: SAVED } }), 403],
    [fixture({ quote: { ...READY, files: SAVED, status: 'submitted' } }), 409],
    [fixture({ quote: { ...READY, files: SAVED, status: 'sent' } }), 409],
    [fixture({ quote: { files: SAVED } }), 409],
    [fixture({ quote: { ...READY } }), 409],
    [withItem(fixture({ quote: { ...READY, files: SAVED } }), '人力成本'), 409],
  ]
  for (const [{ db, calls, mailCalls }, status] of cases) {
    const r = await run(db, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
    assert.equal(r.status, status, JSON.stringify(r.body))
    assert.ok(!mailCalls.some(([kind]) => kind === 'send'), '不能呼叫 sendMail')
    assert.deepEqual(calls, [])
  }
})

// ── A-104 結果審查：信已寄出、紀錄沒寫完之後的補救（INV-1、APV-08、R-9）──

test('prepare：這一版的信已經寄出或結果不明 → 不重新帶入單號（審查 #1）', async () => {
  for (const code of ['already_sent', 'send_unknown']) {
    const { db, calls, state } = fixture({ quote: { ...READY, quote_date: '2026-10-13', files: SAVED } })
    state.mailLog = code
    const r = await run(db, { action: 'prepare', case_no: 'T1-001', quote_id: 'q2' })
    assert.equal(r.status, 409, JSON.stringify(r.body))
    assert.equal(r.body.code, code)
    assert.deepEqual(calls, [], '不能呼叫 prepare_quote_send')
  }
})

test('save_files：這一版的信已經寄出或結果不明 → 不換檔（審查 #1）', async () => {
  const older = { pdf: { path: 'T1/T1-001/v2/Q-T1-261013-01.pdf', sha256: 'c'.repeat(64) }, docx: { path: 'T1/T1-001/v2/Q-T1-261013-01.docx', sha256: 'd'.repeat(64) } }
  for (const code of ['already_sent', 'send_unknown']) {
    const { db, calls, state } = fixture({ quote: { ...READY, files: older } })
    state.mailLog = code
    const r = await run(db, { action: 'save_files', case_no: 'T1-001', quote_id: 'q2', pdf: PDF, docx: DOCX })
    assert.equal(r.status, 409, JSON.stringify(r.body))
    assert.equal(r.body.code, code)
    assert.deepEqual(calls, [], '不能上傳或記錄新檔')
  }
})

test('send 補完寄出紀錄：基準日已經換了也能用原本的寄信紀錄補完，不要求今天的報價日（審查 #1）', async () => {
  const sentDay = { ...READY, quote_no: 'Q-T1-261013-01', quote_date: '2026-10-13', valid_until: '2026-11-12' }
  const files = { pdf: { path: 'T1/T1-001/v2/Q-T1-261013-01.pdf', sha256: 'a'.repeat(64) }, docx: { path: 'T1/T1-001/v2/Q-T1-261013-01.docx', sha256: 'b'.repeat(64) } }
  const { db, calls, state } = fixture({ quote: { ...sentDay, files } })
  state.mailLog = 'already_sent'
  state.sendResult = { ok: false, code: 'already_sent', message: '這封信已經寄過了', unknown: false, mailLogId: 'log-0', sentOn: '2026-10-13' }
  const r = await run(db, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.already_sent, true)
  assert.deepEqual(calls, [['finish', { p_actor: 'owner', p_quote_id: 'q2', p_mail_log_id: 'log-0', p_sent_on: '2026-10-13' }]])
})

test('send：上次結果不明 → 不呼叫 sendMail，回 unknown（審查 #1、FUP-08）', async () => {
  const { db, calls, state, mailCalls } = fixture({ quote: { ...READY, files: SAVED } })
  state.mailLog = 'send_unknown'
  const r = await run(db, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 409)
  assert.equal(r.body.unknown, true)
  assert.ok(!mailCalls.some(([kind]) => kind === 'send'))
  assert.deepEqual(calls, [])
})

test('send：存的 PDF 不是這個單號的（帶入新單號後沒有重新存檔）→ 不寄（審查 #3、INV-1）', async () => {
  const older = { pdf: { path: 'T1/T1-001/v2/Q-T1-261013-01.pdf', sha256: 'c'.repeat(64) }, docx: { path: 'T1/T1-001/v2/Q-T1-261013-01.docx', sha256: 'd'.repeat(64) } }
  const { db, calls, mailCalls } = fixture({ quote: { ...READY, files: older } })
  const r = await run(db, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.ok(!mailCalls.some(([kind]) => kind === 'send'))
  assert.deepEqual(calls, [])
})

test('send：信已寄出、記錄寫入失敗 → 明白說信已寄出，請補完紀錄，不要說沒完成（審查 #4）', async () => {
  const { db } = fixture({ quote: { ...READY, files: SAVED } })
  db.finish = async () => { throw new QuoteDataError(500, 'down') }
  const r = await run(db, { action: 'send', case_no: 'T1-001', quote_id: 'q2' })
  assert.equal(r.status, 409, JSON.stringify(r.body))
  assert.equal(r.body.sent, true)
  assert.match(r.body.error, /已經寄出/)
  assert.match(r.body.error, /補完寄出紀錄/)
})

test('資料層：送核用呼叫者的權杖呼叫 submit_quote；寄出記錄用管理金鑰呼叫 finish_quote_send（PERM-03、TECH-03）', async () => {
  const seen = []
  const fetcher = async (url, init) => { seen.push({ url: String(url), init }); return new Response('{"ok":true}', { status: 200 }) }
  const data = createQuoteData({ url: 'http://db.test', anonKey: 'anon', serviceKey: 'sb_secret_x', fetcher })
  await data.submit('user-token', 'q2')
  assert.equal(seen[0].url, 'http://db.test/rest/v1/rpc/submit_quote')
  assert.equal(seen[0].init.headers.Authorization, 'Bearer user-token')
  assert.deepEqual(JSON.parse(seen[0].init.body), { p_quote_id: 'q2' })
  await data.finish({ p_actor: 'owner', p_quote_id: 'q2', p_mail_log_id: 'log-1', p_sent_on: '2026-10-14' })
  assert.equal(seen[1].url, 'http://db.test/rest/v1/rpc/finish_quote_send')
  assert.equal(seen[1].init.headers.apikey, 'sb_secret_x')
  assert.equal(seen[1].init.headers.Authorization, undefined)
})
