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
  }
  const calls = []
  const db = {
    whoami: async () => state.who,
    readCase: async (token, caseNo, clientCode) => (caseNo === state.case.case_no && clientCode === state.case.client_code ? state.case : null),
    readQuotes: async () => state.quotes,
    readSources: async (token, caseRow, q) => ({ ...state.sources, baseDate: state.baseDate, quoteId: q.id }),
    prepare: async (token, quoteId) => {
      calls.push(['prepare', quoteId])
      Object.assign(state.quotes.find((q) => q.id === quoteId), { quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' })
      return { quote_id: quoteId, quote_no: 'Q-T1-261014-01' }
    },
    upload: async (path, bytes, type) => { calls.push(['upload', path, sha(bytes), type]) },
    recordFiles: async (args) => { calls.push(['record', args]); return { quote_id: args.p_quote_id, files: args.p_files } },
  }
  return { state, calls, db }
}

const run = (db, args, token = 'token') => handleQuoteDoc(db, token, args)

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
