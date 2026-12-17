// 寄信出口驗收（m-b，T-5）：真的登入、真的資料庫與列級權限，只有 Gmail 是假的，不會寄出任何信。
// 規則：NFR-04、DEMO-01、FUP-02、FUP-08、PERM-02、PERM-03、FLOW-03、CORE-05；設計 A-057 AC-7～AC-10、INV-5、INV-7
//
// 只在本機跑，會寫入本機資料庫，所以不跟著 node --test 一起跑。步驟：
//   1. supabase db reset            （回到 seed.sql 的虛構公司 T1～T3）
//   2. node --test tests/acceptance/mail.js
//   3. supabase db reset            （清掉測試留下的資料）
import assert from 'node:assert/strict'
import { afterEach, before, test } from 'node:test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createStore } from '../../supabase/functions/_shared/mail/data.js'
import { createGmail } from '../../supabase/functions/_shared/mail/gmail.js'
import { createMailer } from '../../supabase/functions/_shared/mail/mailer.js'
import { recipientsOf } from '../../supabase/functions/_shared/mail/message.js'

// 本機 Supabase 的網址與金鑰（每台電腦都一樣的示範值，只能連本機）
const local = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString())
const { API_URL: URL_, PUBLISHABLE_KEY: KEY, SECRET_KEY: ADMIN } = local
const BOX = 'box@example.test'
const CRON = 'cron-for-acceptance'

async function http(path, { key = KEY, token, method = 'POST', body, headers = {} } = {}) {
  const raw = body instanceof Uint8Array
  const res = await fetch(`${URL_}${path}`, {
    method,
    headers: { apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  })
  return { status: res.status, data: await res.json().catch(() => null) }
}
const admin = async (path, options = {}) => {
  const r = await http(`/rest/v1/${path}`, { key: ADMIN, headers: { Prefer: 'return=representation' }, ...options })
  assert.ok(r.status < 300, `${path}：${JSON.stringify(r.data)}`)
  return r.data
}
const add = async (table, row) => (await admin(table, { body: row }))[0]
const logs = (filter = '') => admin(`mail_logs?select=*&order=created_at${filter}`, { method: 'GET' })

async function login(email) {
  const link = await http('/auth/v1/admin/generate_link', { key: ADMIN, body: { type: 'magiclink', email } })
  const session = await http('/auth/v1/verify', { body: { type: link.data?.verification_type, token_hash: link.data?.hashed_token } })
  assert.ok(session.data?.access_token, `本機登入失敗：${email}`)
  return session.data.access_token
}

// 假的 Gmail：記下每一封，回應由測試決定
const gmailCalls = []
const ok = () => new Response(JSON.stringify({ id: `gm-${gmailCalls.length}`, threadId: `th-${gmailCalls.length}` }))
let answer = ok
const gmailFetch = async (url, init) => {
  if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'fake' }))
  gmailCalls.push(init.body)
  return answer()
}
const { previewMail, sendMail } = createMailer({
  store: createStore({ fetch, url: URL_, anonKey: KEY, serviceKey: ADMIN }),
  gmail: createGmail({ fetch: gmailFetch, env: () => 'fake' }),
  cronSecret: () => CRON,
})

const token = {}
const person = {}
const row = {}
let seq = 0
// 每個測試用新的一筆追問，互不影響
const newFollowup = (extra = {}) => add('followups', { client_code: 'T1', case_id: row.case1.id, seq: ++seq, ...extra })
const letter = (f, who = 't1-sales', extra = {}) => ({ kind: f.kind, refId: f.id, token: token[who], subject: 'T1-MAIL-1 想再跟您確認', text: '您好：\n想請您補充日期。', ...extra })

before(async () => {
  assert.match(URL_, /^http:\/\/(127\.0\.0\.1|localhost):/, '只能對本機跑')
  assert.deepEqual([await admin('cases?select=id', { method: 'GET' }), await logs()], [[], []], '本機資料庫不是乾淨的：先執行 supabase db reset')
  for (const p of await admin('people?select=id,email', { method: 'GET' })) person[p.email.split('@')[0]] = p.id
  const second = await add('people', { client_code: 'T1', name: '業務一號乙', system_role: 'sales', email: 't1-sales2@example.test' })
  person['t1-sales2'] = second.id
  for (const who of ['t1-sales', 't1-sales2', 't1-manager', 't1-gm', 't2-sales', 't2-manager', 'demo', 'outsider']) token[who] = await login(`${who}@example.test`)
  await admin('system_settings?id=eq.1', { method: 'PATCH', body: { test_mailbox: BOX } })

  row.case1 = await add('cases', { client_code: 'T1', case_no: 'T1-MAIL-1', customer_name: '甲乙活動有限公司', contact_name: '王小明', contact_email: 'window@client.example.test', owner_person_id: person['t1-sales'] })
  row.case2 = await add('cases', { client_code: 'T2', case_no: 'T2-MAIL-9', customer_name: '丙丁貿易有限公司', contact_name: '李小華', contact_email: 'secret-window@other.example.test', owner_person_id: person['t2-sales'] })
  await add('cases', { client_code: 'T1', case_no: 'T1-MAIL-3', customer_name: '戊己工坊', owner_person_id: person['t1-sales'] }) // 同公司、同一位業務的另一個案件
  row.other = await add('followups', { client_code: 'T2', case_id: row.case2.id })
  await add('requirement_versions', { client_code: 'T2', case_id: row.case2.id, version_no: 1, field_values: { budget: { value: 777000, raw: '77.7 萬' } } })
})

// 每個情境結束都核對：Gmail 被呼叫的次數＝已寄出＋結果不明＋被拒絕（抓「寄了沒紀錄」「沒寄卻顯示已寄」）
afterEach(async () => {
  const all = await logs()
  const called = all.filter((l) => ['sent', 'sending'].includes(l.status) || l.error_code === 'gmail_rejected')
  assert.equal(gmailCalls.length, called.length, 'Gmail 呼叫次數和寄信紀錄對不上')
  for (const raw of gmailCalls) { const r = recipientsOf(raw); assert.deepEqual([...new Set([...r.to, ...r.cc, ...r.other])], [BOX]) }
  answer = ok
})

test('負責業務寄追問信 → 一筆 sent，欄位都對，寄出日是基準日（AC-8、R-6、R-8）', async () => {
  const f = await newFollowup()
  const p = await previewMail(letter(f))
  assert.deepEqual([p.ok, p.sentOn, p.to[0].email, p.cc[0].email], [true, '2026-10-14', 'window@client.example.test', 't1-sales@example.test'])
  const r = await sendMail(letter(f))
  assert.equal(r.ok, true, r.message)
  const [l] = await logs(`&ref_id=eq.${f.id}`)
  assert.deepEqual(
    [l.id, l.status, l.client_code, l.case_id, l.kind, l.original_to, l.original_cc, l.actual_to, l.actual_cc, l.sent_by_person_id, l.gmail_message_id, l.gmail_thread_id, l.sent_on, l.subject],
    [r.mailLogId, 'sent', 'T1', row.case1.id, 'followup', ['window@client.example.test'], ['t1-sales@example.test'], [BOX], [BOX], person['t1-sales'], r.gmailMessageId, r.gmailThreadId, '2026-10-14', '[測試] T1-MAIL-1 想再跟您確認'])
  assert.equal(r.sentOn, p.sentOn)
})

test('不是負責業務、別家、名單外、沒登入、不存在的編號 → 預覽和寄出都只回 not_allowed，三家都沒有多紀錄（AC-7、INV-7）', async () => {
  const f = await newFollowup()
  const count = (await logs()).length
  const tries = [...['t1-sales2', 't1-manager', 't1-gm', 't2-sales', 't2-manager', 'demo', 'outsider'].map((who) => letter(f, who)),
    letter(row.other), letter(f, 't1-sales', { refId: '99999999-9999-4999-8999-999999999999' }), letter(f, 't1-sales', { token: 'not-a-token' }), letter(f, 't1-sales', { token: KEY })]
  for (const mail of tries) for (const run of [previewMail, sendMail]) {
    assert.deepEqual(await run(mail), { ok: false, code: 'not_allowed', message: '找不到這筆資料，或你沒有權限寄這封信' })
  }
  assert.equal((await logs()).length, count)
})

test('展示帳號切換成負責業務就能寄，切換成別人就不行（DEMO-02）', async () => {
  const f = await newFollowup()
  const be = (who) => http('/rest/v1/rpc/switch_identity', { token: token.demo, body: { p_person_id: person[who] } })
  await be('t1-manager')
  assert.equal((await sendMail(letter(f, 'demo'))).code, 'not_allowed')
  await be('t1-sales')
  assert.equal((await sendMail(letter(f, 'demo'))).ok, true)
})

test('同一封同時按兩次 → Gmail 只被呼叫一次；寄過再按 → already_sent 並附上原本的紀錄（AC-9、INV-5）', async () => {
  const f = await newFollowup()
  const before_ = gmailCalls.length
  answer = async () => { await new Promise((r) => setTimeout(r, 150)); return ok() }
  const both = await Promise.all([sendMail(letter(f)), sendMail(letter(f)), sendMail(letter(f))])
  assert.equal(gmailCalls.length - before_, 1)
  const good = both.find((r) => r.ok)
  for (const r of both.filter((x) => !x.ok)) assert.deepEqual([r.code, r.unknown, r.mailLogId], ['send_unknown', true, good.mailLogId])
  const again = await sendMail(letter(f))
  assert.deepEqual([again.code, again.unknown, again.mailLogId, again.sentOn], ['already_sent', false, good.mailLogId, '2026-10-14'])
  // 催辦是另一筆，可以寄（FUP-04）
  const overdue = await newFollowup({ kind: 'overdue' })
  assert.equal((await sendMail(letter(overdue))).ok, true)
})

test('Gmail 拒絕 → 可以再寄；逾時或 503 → 結果不明，再按也不會再寄，人工改狀態後才繼續（AC-10、FUP-08）', async () => {
  const a = await newFollowup()
  answer = () => new Response('{}', { status: 400 })
  assert.equal((await sendMail(letter(a))).code, 'gmail_rejected')
  answer = ok
  assert.equal((await sendMail(letter(a))).ok, true)

  const b = await newFollowup()
  answer = () => new Response('{}', { status: 503 })
  const first = await sendMail(letter(b))
  assert.deepEqual([first.code, first.unknown], ['send_unknown', true])
  answer = ok
  const n = gmailCalls.length
  const second = await sendMail(letter(b))
  assert.deepEqual([second.code, second.unknown, second.mailLogId, gmailCalls.length], ['send_unknown', true, first.mailLogId, n])
  // 查過寄件備份：有這封 → 後台改成 sent，再按就拿到當時的寄出日
  await admin(`mail_logs?id=eq.${first.mailLogId}`, { method: 'PATCH', body: { status: 'sent' } })
  const third = await sendMail(letter(b))
  assert.deepEqual([third.code, third.mailLogId, third.sentOn], ['already_sent', first.mailLogId, '2026-10-14'])
})

test('週報：排程跑兩次只寄一次，主管可以重寄，業務不行；排程不能寄追問信（AC-7、AC-9、FLOW-03）', async () => {
  const w = await add('weekly_reports', { client_code: 'T1', base_date: '2026-10-14' })
  const report = { kind: 'weekly_report', refId: w.id, subject: '主管週報 10/8–10/14', text: 'T1-MAIL-1 甲乙活動：成本 12,345\nT1-MAIL-3 戊己工坊' }
  const job = { ...report, cronSecret: CRON }
  const r = await sendMail(job)
  assert.equal(r.ok, true, r.message)
  const [l] = await logs(`&ref_id=eq.${w.id}`)
  assert.deepEqual([l.original_to, l.original_cc, l.sent_by_person_id, l.case_id], [['t1-manager@example.test'], ['t1-gm@example.test'], null, null])
  assert.equal((await sendMail(job)).code, 'already_sent')
  assert.equal((await sendMail({ ...report, token: token['t1-manager'] })).ok, true)
  assert.equal((await sendMail(job)).code, 'already_sent', '主管重寄之後，排程重跑也不再寄')
  for (const who of ['t1-sales', 't1-gm', 't2-manager']) assert.equal((await sendMail({ ...report, token: token[who] })).code, 'not_allowed', who)
  assert.equal((await sendMail({ ...report, cronSecret: 'wrong' })).code, 'not_allowed')
  assert.equal((await sendMail({ ...letter(await newFollowup()), token: undefined, cronSecret: CRON })).code, 'not_allowed')
  const leak = await add('weekly_reports', { client_code: 'T1', base_date: '2026-10-07' })
  assert.equal((await sendMail({ ...job, refId: leak.id, text: '丙丁貿易也在談' })).code, 'other_case_data')
})

test('內文有別家的客戶、案件編號、金額 → 擋下並留紀錄，訊息不說是誰（SEC-04、INV-4）', async () => {
  for (const text of ['戊己工坊也在問', '同 T1-MAIL-3', '丙丁貿易上次的做法', '和 T2-MAIL-9 一樣', '預算 77.7 萬', '虛構二號公司']) {
    const r = await sendMail(letter(await newFollowup(), 't1-sales', { text }))
    assert.equal(r.code, 'other_case_data', text)
    const [l] = await logs(`&id=eq.${r.mailLogId}`)
    assert.deepEqual([l.status, l.error_code, l.actual_to, l.sent_on], ['failed', 'other_case_data', [], null])
    assert.doesNotMatch(JSON.stringify([r, l]), /戊己|T1-MAIL-3|丙丁|T2-MAIL|777000|虛構二號/)
  }
})

test('窗口信箱：待確認版本的新信箱不採用；已確認版本不同就擋（FUP-02、SEC-03、AC-2）', async () => {
  const req = await add('requirement_versions', { client_code: 'T1', case_id: row.case1.id, version_no: 1, field_values: { contact_email: { value: 'new@evil.example.test' } } })
  const p = await previewMail(letter(await newFollowup()))
  assert.deepEqual([p.ok, p.to[0].email], [true, 'window@client.example.test'])
  await admin(`requirement_versions?id=eq.${req.id}`, { method: 'PATCH', body: { status: 'confirmed' } })
  assert.equal((await sendMail(letter(await newFollowup()))).code, 'recipient_mismatch')
  await admin(`requirement_versions?id=eq.${req.id}`, { method: 'PATCH', body: { field_values: { contact_email: { value: 'window@client.example.test' } } } })
  assert.equal((await sendMail(letter(await newFollowup()))).ok, true)
})

test('報價信：從儲存區讀 PDF、重算雜湊值；檔案被換掉就不寄；寄過再按 → already_sent（AC-6、APV-08）', async () => {
  const pdf = new TextEncoder().encode('%PDF-1.7\n虛構報價單\n%%EOF')
  const path = 'T1/T1-MAIL-1/v1/quote.pdf'
  const put = (bytes) => http(`/storage/v1/object/quotes/${path}`, { key: ADMIN, body: bytes, headers: { 'Content-Type': 'application/pdf', 'x-upsert': 'true' } })
  assert.equal((await put(pdf)).status, 200)
  const q = await add('quotes', {
    client_code: 'T1', case_id: row.case1.id, version_no: 1, status: 'submitted', price_net: 80880, tax: 4044, gross: 84924, quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-10-29',
    files: { pdf: { path, sha256: createHash('sha256').update(pdf).digest('hex') } },
  })
  await add('calc_results', { client_code: 'T1', case_id: row.case1.id, status: 'ok', cost: 50550, mgmt_fee: 6066, suggested_price: 80880, floor_price: 69044, gross: 84924, items: [{ name: '人力', amount: 20550 }] })
  const mail = { kind: 'quote', refId: q.id, token: token['t1-sales'], subject: '報價單 Q-T1-261014-01', text: '您好：\n未稅 80,880、稅 4,044、含稅 84,924。' }
  const set = (body) => admin(`quotes?id=eq.${q.id}`, { method: 'PATCH', body })

  assert.equal((await sendMail(mail)).code, 'quote_not_approved')
  await set({ status: 'approved', quote_date: '2026-10-13' })
  assert.equal((await sendMail(mail)).code, 'quote_not_ready')
  await set({ quote_date: '2026-10-14' })
  await put(new TextEncoder().encode('%PDF-1.7 被換掉'))
  assert.equal((await sendMail(mail)).code, 'attachment_invalid')
  await put(pdf)
  for (const text of ['底價是多少', '共 69,044 元', '人力 20,550 元']) assert.equal((await sendMail({ ...mail, text })).code, 'internal_data', text)
  const r = await sendMail(mail)
  assert.equal(r.ok, true, r.message)
  assert.ok(gmailCalls.at(-1).includes('filename="Q-T1-261014-01.pdf"') && gmailCalls.at(-1).includes(Buffer.from(pdf).toString('base64')))
  await set({ status: 'sent', sent_on: r.sentOn, mail_log_id: r.mailLogId })
  assert.deepEqual([(await sendMail(mail)).code, (await sendMail(mail)).mailLogId], ['already_sent', r.mailLogId])
})

test('匯入的舊追問沒有寄信紀錄 → already_sent，寄出日用那一筆的（FUP-07）', async () => {
  const f = await newFollowup({ status: 'sent', sent_on: '2026-10-06', is_imported: true })
  const r = await sendMail(letter(f))
  assert.deepEqual([r.code, r.mailLogId, r.sentOn], ['already_sent', null, '2026-10-06'])
})

test('測試信只有業務主管能寄，收件人是主管、副本總經理（AC-13 的本機版）', async () => {
  const mail = { kind: 'test', subject: '寄信出口測試', text: '這是一封測試信。' }
  assert.equal((await sendMail({ ...mail, token: token['t1-sales'] })).code, 'not_allowed')
  const r = await sendMail({ ...mail, token: token['t1-manager'] })
  assert.equal(r.ok, true, r.message)
  const [l] = await logs(`&id=eq.${r.mailLogId}`)
  assert.deepEqual([l.kind, l.client_code, l.original_to, l.original_cc], ['test', 'T1', ['t1-manager@example.test'], ['t1-gm@example.test']])
})

test('超過 1000 筆案件時，最後面的客戶名稱也比對得到（SEC-04；資料庫一次最多回 1000 筆）', async () => {
  await admin('cases', { body: Array.from({ length: 1001 }, (_, i) => ({ client_code: 'T3', case_no: `T3-BULK-${i}`, customer_name: `大量客戶${String(i).padStart(4, '0')}號` })) })
  // 每一行寫一個別家客戶，每一行都要被抓到；少讀一頁就會漏掉幾行
  const text = Array.from({ length: 1001 }, (_, i) => `大量客戶${String(i).padStart(4, '0')}號`).join('\n')
  const p = await previewMail(letter(await newFollowup(), 't1-sales', { text }))
  assert.deepEqual([p.problems.length, new Set(p.problems.map((x) => x.code)).size], [1001, 1])
})
