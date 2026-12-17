// 步驟 6 驗收（里程碑 6-b、6-c）：走真的登入、真的 calc 與 quote-doc 函式、真的資料庫與儲存區，
// 資料層用前端同一份 src/features/quote/api.js（W07 只是把這些結果畫出來）。
// 6-c 的寄出：quote-doc 的處理程式在這裡直接跑，接真的資料庫與寄信出口，只有 Gmail 是假的，不會寄出任何信。
// 規則：QUOTE-01、QUOTE-03、QUOTE-05、QUOTE-06、TECH-02、APV-08、PERM-02、CORE-03、FLOW-03、NFR-04、DEMO-01
//
// 只在本機跑，會在本機資料庫（虛構公司 T1）新增案件、報價與檔案，所以不跟著 node --test 一起跑。步驟：
//   1. supabase start               （本機資料庫要先開著；有 seed 的虛構公司 T1～T3、T1 有「示範設定一」）
//   2. supabase functions serve     （另開一個終端機，開著不關）
//   3. node --test tests/acceptance/step6.js
// 每次執行都用新的案件編號（E6-時間）；最後留下一件已存檔的展示案件，印出在 Supabase Studio 看檔案的位置。
// 測試信箱沒填時，暫時填 box@example.test，跑完改回空的。
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { callCalc, decideQuote } from '../../src/features/calc/api.js'
import { callQuoteDoc, loadQuote, prepareAndSaveFiles, toBase64 } from '../../src/features/quote/api.js'
import { createQuoteData } from '../../supabase/functions/quote-doc/data.js'
import { handleQuoteDoc } from '../../supabase/functions/quote-doc/handlers.js'
import { createStore } from '../../supabase/functions/_shared/mail/data.js'
import { createGmail } from '../../supabase/functions/_shared/mail/gmail.js'
import { createMailer } from '../../supabase/functions/_shared/mail/mailer.js'
import { recipientsOf } from '../../supabase/functions/_shared/mail/message.js'
import { docxText, numbersIn } from '../helpers/docx-text.js'

const local = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString())
const { API_URL: URL_, PUBLISHABLE_KEY: KEY, SECRET_KEY: ADMIN } = local
const A = JSON.parse(readFileSync(new URL('../fixtures/calc/example-a.json', import.meta.url), 'utf8'))
const FONT = toBase64(readFileSync(new URL('../../public/fonts/NotoSansTC-Regular.ttf', import.meta.url)))

const RUN = `E6-${Date.now()}`
const SALES = 't1-new1@example.test'
const admin = async (path, { method = 'GET', body, prefer } = {}) => {
  const res = await fetch(`${URL_}/rest/v1/${path}`, {
    method,
    headers: { apikey: ADMIN, Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, data: text ? JSON.parse(text) : null }
}

// 一次性登入連結 → 真的登入（和瀏覽器點連結一樣）
async function signIn(email) {
  const link = await fetch(`${URL_}/auth/v1/admin/generate_link`, {
    method: 'POST', headers: { apikey: ADMIN, Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', email }),
  }).then((r) => r.json())
  const client = createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
  const { data, error } = await client.auth.verifyOtp({ token_hash: link.hashed_token, type: link.verification_type })
  assert.ok(!error && data.session, `本機登入失敗：${email}`)
  return client
}

let sales, manager, outsider, people, configId, mailboxBefore
const BOX = 'box@example.test'
const personId = (email) => people.find((p) => p.email === email).id

// 建一件已確認需求單的案件，試算（算例 A），回傳案件編號與最新一版報價
async function newQuotedCase(suffix, extra = {}) {
  const caseNo = `${RUN}-${suffix}`
  const c = await admin('cases', { method: 'POST', prefer: 'return=representation', body: { client_code: 'T1', case_no: caseNo, customer_name: '驗收範例公司', owner_person_id: personId(SALES), industry_config_id: configId, ...extra } })
  assert.equal(c.status, 201, JSON.stringify(c.data))
  const r = await admin('requirement_versions', {
    method: 'POST', prefer: 'return=representation',
    body: {
      client_code: 'T1', case_id: c.data[0].id, version_no: 1, status: 'confirmed', industry_config_id: configId, lead_status: 'lead',
      // SEC-03：寄信出口會比對案件和已確認需求單的窗口信箱，兩邊要一樣
      field_values: extra.contact_email ? { ...A.field_values, contact_email: { value: extra.contact_email } } : A.field_values,
    },
  })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  const ran = await callCalc(sales, { action: 'run', case_no: caseNo })
  assert.ok(ran.ok && ran.data.status === 'ok', ran.error)
  const q = await loadQuote({ client: sales, caseNo })
  assert.ok(q.ok, q.error)
  return { caseNo, caseId: c.data[0].id, quoteId: q.data.quote.id }
}
async function approve(caseNo, quoteId) {
  const { error } = await sales.rpc('submit_quote', { p_quote_id: quoteId })
  assert.equal(error, null, error?.message)
  const d = await decideQuote({ client: manager, quoteId, decision: 'approved' })
  assert.ok(d.ok, d.error)
}
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function download(client, path) {
  const { data, error } = await client.storage.from('quotes').download(path)
  if (error) return null
  return new Uint8Array(await data.arrayBuffer())
}

before(async () => {
  assert.match(URL_, /^http:\/\/(127\.0\.0\.1|localhost):/, '只能對本機跑')
  for (const fn of ['calc', 'quote-doc']) {
    const res = await fetch(`${URL_}/functions/v1/${fn}`, { method: 'OPTIONS' }).catch(() => null)
    assert.equal(res?.status, 200, `${fn} 函式沒有開：另開一個終端機執行 supabase functions serve`)
  }
  people = (await admin('people?select=id,email,system_role&client_code=eq.T1')).data
  const cfg = (await admin('industry_configs?select=id&client_code=eq.T1&config_name=eq.%E7%A4%BA%E7%AF%84%E8%A8%AD%E5%AE%9A%E4%B8%80&status=eq.active')).data
  assert.equal(cfg.length, 1, '本機資料庫要有 T1 的「示範設定一」（seed）')
  configId = cfg[0].id
  ;[sales, manager, outsider] = await Promise.all([signIn(SALES), signIn('t1-manager@example.test'), signIn('t2-manager@example.test')])
  mailboxBefore = (await admin('system_settings?select=test_mailbox&id=eq.1')).data[0].test_mailbox
  if (!mailboxBefore) assert.equal((await admin('system_settings?id=eq.1', { method: 'PATCH', body: { test_mailbox: BOX } })).status, 204)
})
after(async () => {
  if (!mailboxBefore) await admin('system_settings?id=eq.1', { method: 'PATCH', body: { test_mailbox: null } })
})

test('還沒核准的報價不能帶入單號、不能存檔（APV-08）', async () => {
  const c = await newQuotedCase('draft')
  const r = await prepareAndSaveFiles({ client: sales, caseNo: c.caseNo, quoteId: c.quoteId, fontBase64: FONT })
  assert.equal(r.ok, false)
  const q = (await admin(`quotes?select=quote_no,files&id=eq.${c.quoteId}`)).data[0]
  assert.equal(q.quote_no, null)
  assert.equal(q.files, null)
})

test('核准後：帶入單號與報價日 → 瀏覽器產生 PDF 與 docx → 存進 quotes 儲存區，路徑與雜湊值記在報價上（QUOTE-06、TECH-02、QUOTE-03、QUOTE-05）', async () => {
  const c = await newQuotedCase('show')
  await approve(c.caseNo, c.quoteId)
  const r = await prepareAndSaveFiles({ client: sales, caseNo: c.caseNo, quoteId: c.quoteId, fontBase64: FONT })
  assert.ok(r.ok, r.error)
  const { data } = r
  assert.match(data.quote_no, /\S/)
  assert.equal(data.quote_date, '2026-10-14') // CORE-05：教學基準日
  assert.deepEqual([data.price_net, data.tax, data.gross], [80880, 4044, 84924])

  const row = (await admin(`quotes?select=quote_no,version_no,status,files&id=eq.${c.quoteId}`)).data[0]
  assert.equal(row.status, 'approved')
  assert.equal(row.quote_no, data.quote_no)
  const prefix = `T1/${c.caseNo}/v${row.version_no}/${row.quote_no}`
  assert.equal(row.files.pdf.path, `${prefix}.pdf`)
  assert.equal(row.files.docx.path, `${prefix}.docx`)

  // 業務用自己的登入下載（儲存區權限：只讀得到自己公司的），內容的雜湊值和記下來的一樣
  const pdf = await download(sales, row.files.pdf.path)
  const docx = await download(sales, row.files.docx.path)
  assert.ok(pdf && docx, '業務下載不到自己公司的報價單檔案')
  assert.equal(sha(pdf), row.files.pdf.sha256)
  assert.equal(sha(docx), row.files.docx.sha256)
  assert.equal(Buffer.from(pdf.subarray(0, 5)).toString('latin1'), '%PDF-')
  assert.ok(pdf.length < 3 * 1024 * 1024, 'PDF 要小於寄信出口的 3MB 上限')

  // 客戶版只出現三個金額，沒有成本、底價、毛利率（QUOTE-01）
  const { text } = docxText(docx)
  for (const word of ['成本', '底價', '毛利', '管理費']) assert.ok(!text.includes(word), `docx 出現內部用詞：${word}`)
  const amounts = numbersIn(text).filter((n) => n.includes(','))
  assert.deepEqual([...new Set(amounts)].sort(), ['4,044', '80,880', '84,924'])

  // 別家公司的人：看不到這件、也下載不到檔案（PERM-02）
  const other = await callQuoteDoc(outsider, { action: 'view', case_no: c.caseNo })
  assert.equal(other.ok, false)
  assert.equal(await download(outsider, row.files.pdf.path), null)

  // 再按一次（例如寄信失敗後重按）：單號不變，沿用已存的檔，不覆蓋（INV-1）
  const again = await prepareAndSaveFiles({ client: sales, caseNo: c.caseNo, quoteId: c.quoteId, fontBase64: FONT })
  assert.ok(again.ok, again.error)
  const row2 = (await admin(`quotes?select=quote_no,files&id=eq.${c.quoteId}`)).data[0]
  assert.equal(row2.quote_no, row.quote_no)
  assert.deepEqual(row2.files, row.files)
  assert.equal(sha(await download(sales, row2.files.docx.path)), row.files.docx.sha256)

  console.log(`\n展示案件：${c.caseNo}（已核准、已存檔，還沒寄出）。\n檔案位置：Supabase Studio → Storage → quotes → ${prefix.split('/').slice(0, 3).join('/')}/`)
})

test('不是負責業務（主管）不能存檔（PERM-03）', async () => {
  const c = await newQuotedCase('manager')
  await approve(c.caseNo, c.quoteId)
  const r = await prepareAndSaveFiles({ client: manager, caseNo: c.caseNo, quoteId: c.quoteId, fontBase64: FONT })
  assert.equal(r.ok, false)
  assert.equal((await admin(`quotes?select=files&id=eq.${c.quoteId}`)).data[0].files, null)
})

// ── 6-c：寄前掃描與寄出（QUOTE-01、FLOW-03、NFR-04、DEMO-01）──

// 假的 Gmail：記下每一封，回一個訊息編號；寄信出口其他部分（資料庫、列級權限、寄信紀錄、測試信箱）都是真的
const gmailCalls = []
const gmailFetch = async (url, init) => {
  if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'fake' }))
  gmailCalls.push(init.body)
  return new Response(JSON.stringify({ id: `gm-${RUN}-${gmailCalls.length}`, threadId: `th-${gmailCalls.length}` }))
}
const mail = createMailer({ store: createStore({ fetch, url: URL_, anonKey: KEY, serviceKey: ADMIN }), gmail: createGmail({ fetch: gmailFetch, env: () => 'fake' }), cronSecret: () => 'unused' })
const quoteDoc = async (client, args) => {
  const token = (await client.auth.getSession()).data.session.access_token
  return handleQuoteDoc(createQuoteData({ url: URL_, anonKey: KEY, serviceKey: ADMIN }), token, args, mail)
}
const CONTACT = { contact_name: '驗收窗口', contact_email: 'window@client.example.test' }
// 從寄出的信裡拆出附件：回傳每個附件的檔名與內容
function attachmentsOf(raw) {
  const boundary = raw.match(/boundary="([^"]+)"/)?.[1]
  if (!boundary) return []
  return raw.split(`--${boundary}`).filter((part) => /Content-Disposition: attachment/i.test(part)).map((part) => {
    const [head, ...body] = part.split(/\r\n\r\n/)
    return { head, bytes: new Uint8Array(Buffer.from(body.join('').replace(/\s+/g, ''), 'base64')) }
  })
}

test('還沒核准不能寄：寄出按鈕的後端擋下，Gmail 沒有被呼叫，也沒有寄信紀錄（AC-4、APV-08）', async () => {
  const c = await newQuotedCase('send-draft', CONTACT)
  const calls = gmailCalls.length
  const r = await quoteDoc(sales, { action: 'send', case_no: c.caseNo, quote_id: c.quoteId })
  assert.equal(r.status, 409)
  assert.equal(gmailCalls.length, calls)
  assert.deepEqual((await admin(`mail_logs?select=id&ref_id=eq.${c.quoteId}`)).data, [])
  assert.equal((await admin(`quotes?select=status&id=eq.${c.quoteId}`)).data[0].status, 'draft')
})

test('核准後寄出：只寄到測試信箱、只附 PDF、和存的檔一樣；報價變已寄出，案件階段不動（AC-5、AC-6、FLOW-03、NFR-04、DEMO-01）', async () => {
  const c = await newQuotedCase('send', CONTACT)
  await approve(c.caseNo, c.quoteId)
  const stageBefore = (await admin(`cases?select=stage&id=eq.${c.caseId}`)).data[0].stage

  // 寄出前畫面上的掃描與信件預覽
  const v = await quoteDoc(sales, { action: 'view', case_no: c.caseNo })
  assert.equal(v.status, 200, JSON.stringify(v.body))
  assert.deepEqual([v.body.scan.ok, v.body.scan.items], [true, []], JSON.stringify(v.body.scan))
  assert.equal(v.body.mail.to[0].email, 'window@client.example.test')

  // 和 W07 按「寄出」一樣：先帶入單號並存檔（真的函式），再寄出
  const saved = await prepareAndSaveFiles({ client: sales, caseNo: c.caseNo, quoteId: c.quoteId, fontBase64: FONT })
  assert.ok(saved.ok, saved.error)
  const calls = gmailCalls.length
  const r = await quoteDoc(sales, { action: 'send', case_no: c.caseNo, quote_id: c.quoteId })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(gmailCalls.length, calls + 1)

  const q = (await admin(`quotes?select=status,sent_on,mail_log_id,quote_no,files&id=eq.${c.quoteId}`)).data[0]
  assert.deepEqual([q.status, q.sent_on], ['sent', '2026-10-14'])
  const log = (await admin(`mail_logs?select=id,status,kind,client_code,case_id,actual_to,original_to,sent_on&ref_id=eq.${c.quoteId}`)).data
  assert.equal(log.length, 1)
  assert.deepEqual([log[0].id, log[0].status, log[0].kind, log[0].client_code, log[0].case_id, log[0].actual_to, log[0].original_to, log[0].sent_on],
    [q.mail_log_id, 'sent', 'quote', 'T1', c.caseId, [BOX], ['window@client.example.test'], '2026-10-14'])

  const raw = gmailCalls.at(-1)
  const who = recipientsOf(raw)
  assert.deepEqual([...new Set([...who.to, ...who.cc, ...who.other])], [BOX])
  const files = attachmentsOf(raw)
  assert.equal(files.length, 1, '只附一個檔')
  assert.match(files[0].head, /application\/pdf/)
  assert.match(files[0].head, new RegExp(`${q.quote_no}\\.pdf`))
  assert.equal(sha(files[0].bytes), q.files.pdf.sha256)
  assert.equal((await admin(`cases?select=stage&id=eq.${c.caseId}`)).data[0].stage, stageBefore)

  // 再按一次：已寄出，不會再寄
  const again = await quoteDoc(sales, { action: 'send', case_no: c.caseNo, quote_id: c.quoteId })
  assert.equal(again.status, 409)
  assert.equal(gmailCalls.length, calls + 1)
  console.log(`\n已寄出的展示案件：${c.caseNo}（W07 會顯示「已寄出」與寄出日 2026-10-14）。`)
})

test('手動項目名稱有「成本」：寄前掃描擋下，不能送核，指出是哪一欄（AC-3、QUOTE-01）', async () => {
  const c = await newQuotedCase('scan', CONTACT)
  const added = await callCalc(sales, { action: 'add_item', case_no: c.caseNo, name: '人力成本補貼', amount: 1000 })
  assert.ok(added.ok && added.data.status === 'ok', added.error)
  const q = await loadQuote({ client: sales, caseNo: c.caseNo })
  const quoteId = q.data.quote.id

  const v = await quoteDoc(sales, { action: 'view', case_no: c.caseNo })
  assert.equal(v.body.scan.ok, false)
  assert.ok(v.body.scan.items.some((it) => it.message.includes('項目明細')), JSON.stringify(v.body.scan.items))

  const r = await quoteDoc(sales, { action: 'submit', case_no: c.caseNo, quote_id: quoteId })
  assert.equal(r.status, 409)
  assert.equal((await admin(`quotes?select=status&id=eq.${quoteId}`)).data[0].status, 'draft')
})

test('寄出後改價 → 核准 → 再寄：沿用原單號加 -R1，舊版保留已寄出紀錄（QUOTE-05、AC-4）', async () => {
  const c = await newQuotedCase('send-r1', CONTACT)
  await approve(c.caseNo, c.quoteId)
  assert.ok((await prepareAndSaveFiles({ client: sales, caseNo: c.caseNo, quoteId: c.quoteId, fontBase64: FONT })).ok)
  const first = await quoteDoc(sales, { action: 'send', case_no: c.caseNo, quote_id: c.quoteId })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  const firstNo = (await admin(`quotes?select=quote_no&id=eq.${c.quoteId}`)).data[0].quote_no

  const repriced = await callCalc(sales, { action: 'reprice', case_no: c.caseNo, price: 90000, reason: '客戶加需求' })
  assert.ok(repriced.ok, repriced.error)
  const v2 = (await loadQuote({ client: sales, caseNo: c.caseNo })).data.quote
  assert.notEqual(v2.id, c.quoteId)
  await approve(c.caseNo, v2.id)
  assert.ok((await prepareAndSaveFiles({ client: sales, caseNo: c.caseNo, quoteId: v2.id, fontBase64: FONT })).ok)
  const second = await quoteDoc(sales, { action: 'send', case_no: c.caseNo, quote_id: v2.id })
  assert.equal(second.status, 200, JSON.stringify(second.body))

  const rows = (await admin(`quotes?select=id,version_no,status,quote_no&case_id=eq.${c.caseId}&order=version_no`)).data
  assert.deepEqual(rows.map((q) => [q.version_no, q.quote_no]), [[1, firstNo], [2, `${firstNo}-R1`]])
  assert.deepEqual(rows.map((q) => q.status), ['sent', 'sent'])
  // 舊版已寄出，不能再寄
  const old = await quoteDoc(sales, { action: 'send', case_no: c.caseNo, quote_id: c.quoteId })
  assert.equal(old.status, 409)
})
