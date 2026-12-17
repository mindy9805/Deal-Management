// 步驟 6 驗收（里程碑 6-b）：走真的登入、真的 calc 與 quote-doc 函式、真的資料庫與儲存區，
// 資料層用前端同一份 src/features/quote/api.js（W07 只是把這些結果畫出來）。
// 規則：QUOTE-01、QUOTE-03、QUOTE-05、QUOTE-06、TECH-02、APV-08、PERM-02、CORE-03
//
// 只在本機跑，會在本機資料庫（虛構公司 T1）新增案件、報價與檔案，所以不跟著 node --test 一起跑。步驟：
//   1. supabase start               （本機資料庫要先開著；有 seed 的虛構公司 T1～T3、T1 有「示範設定一」）
//   2. supabase functions serve     （另開一個終端機，開著不關）
//   3. node --test tests/acceptance/step6.js
// 每次執行都用新的案件編號（E6-時間）；最後留下一件已存檔的展示案件，印出在 Supabase Studio 看檔案的位置。
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { callCalc, decideQuote } from '../../src/features/calc/api.js'
import { callQuoteDoc, loadQuote, prepareAndSaveFiles, toBase64 } from '../../src/features/quote/api.js'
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

let sales, manager, outsider, people, configId
const personId = (email) => people.find((p) => p.email === email).id

// 建一件已確認需求單的案件，試算（算例 A），回傳案件編號與最新一版報價
async function newQuotedCase(suffix) {
  const caseNo = `${RUN}-${suffix}`
  const c = await admin('cases', { method: 'POST', prefer: 'return=representation', body: { client_code: 'T1', case_no: caseNo, customer_name: '驗收範例公司', owner_person_id: personId(SALES), industry_config_id: configId } })
  assert.equal(c.status, 201, JSON.stringify(c.data))
  const r = await admin('requirement_versions', {
    method: 'POST', prefer: 'return=representation',
    body: { client_code: 'T1', case_id: c.data[0].id, version_no: 1, status: 'confirmed', industry_config_id: configId, field_values: A.field_values, lead_status: 'lead' },
  })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  const ran = await callCalc(sales, { action: 'run', case_no: caseNo })
  assert.ok(ran.ok && ran.data.status === 'ok', ran.error)
  const q = await loadQuote({ client: sales, caseNo })
  assert.ok(q.ok, q.error)
  return { caseNo, quoteId: q.data.quote.id }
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
