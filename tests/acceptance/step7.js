// 步驟 7 驗收（里程碑 7-c，T-9）：主管週報的產出、寄出、重寄與每天排程。
// 後端 weekly-report 的處理程式在這裡直接跑，接真的登入、真的資料庫與列級權限、真的寄信出口；只有 Gmail 是假的，不會寄出任何信。
// 規則：RPT-01、RPT-04、FLOW-03、FUP-08、NFR-04、DEMO-01、PERM-01、PERM-02、PERM-03、CORE-05；設計 A-120 AC-6、AC-7、AC-8、AC-9
//
// 只在本機跑，會在本機資料庫寫入週報與寄信紀錄，所以不跟著 node --test 一起跑。步驟：
//   1. supabase start               （本機資料庫要先開著；有 seed 的虛構公司 T1～T3，基準日 2026-10-14）
//   2. node --test tests/acceptance/step7.js
//   3. 想回到乾淨狀態再執行 supabase db reset（寄信紀錄只增不刪，這裡不清）
// 測試開始與結束都會把三家 2026-10-14 的週報清掉；測試信箱沒填時，暫時填 box@example.test，跑完改回空的；
// 改過的「週報產出日」跑完會還原。
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import { createStore } from '../../supabase/functions/_shared/mail/data.js'
import { createGmail } from '../../supabase/functions/_shared/mail/gmail.js'
import { createMailer } from '../../supabase/functions/_shared/mail/mailer.js'
import { recipientsOf } from '../../supabase/functions/_shared/mail/message.js'
import { createReportData } from '../../supabase/functions/weekly-report/data.js'
import { handleReport } from '../../supabase/functions/weekly-report/handlers.js'

const local = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString())
const { API_URL: URL_, PUBLISHABLE_KEY: KEY, SECRET_KEY: ADMIN } = local
const BOX = 'box@example.test'
const CRON = 'cron-for-step7'
const BASE = '2026-10-14' // CORE-05：教學情境固定的基準日（週三）

const admin = async (path, { method = 'GET', body, prefer } = {}) => {
  const res = await fetch(`${URL_}/rest/v1/${path}`, {
    method,
    headers: { apikey: ADMIN, Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, data: text ? JSON.parse(text) : null }
}

// 一次性登入連結 → 真的登入，回傳登入權杖
async function tokenOf(email) {
  const link = await fetch(`${URL_}/auth/v1/admin/generate_link`, {
    method: 'POST', headers: { apikey: ADMIN, Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', email }),
  }).then((r) => r.json())
  const client = createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
  const { data, error } = await client.auth.verifyOtp({ token_hash: link.hashed_token, type: link.verification_type })
  assert.ok(!error && data.session, `本機登入失敗：${email}`)
  return data.session.access_token
}

// 假的 Gmail：記下每一封，成功或失敗由測試決定；寄信出口其他部分（資料庫、列級權限、寄信紀錄、測試信箱）都是真的
const gmailCalls = []
let gmailFails = false
const gmailFetch = async (url, init) => {
  if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'fake' }))
  gmailCalls.push(init.body)
  if (gmailFails) return new Response(JSON.stringify({ error: { message: 'rejected' } }), { status: 400 })
  return new Response(JSON.stringify({ id: `gm-step7-${gmailCalls.length}`, threadId: `th-${gmailCalls.length}` }))
}
const mail = createMailer({ store: createStore({ fetch, url: URL_, anonKey: KEY, serviceKey: ADMIN }), gmail: createGmail({ fetch: gmailFetch, env: () => 'fake' }), cronSecret: () => CRON })
const db = createReportData({ url: URL_, anonKey: KEY, serviceKey: ADMIN })
const logLines = []
const ctx = { mail, expectedCronSecret: () => CRON, log: (line) => logLines.push(line), logError: () => {} }
const call = (creds, args) => handleReport(db, creds, args, ctx)

let sales, manager, gm, outsider, mailboxBefore
const weekdayBefore = {}
const reports = (code) => admin(`weekly_reports?select=*&client_code=eq.${code}&base_date=eq.${BASE}`).then((r) => r.data)
// 寄信紀錄只增不刪，前幾次跑留下的舊紀錄不算：只看「這一份週報」（週報編號每次都是新的）的紀錄
const mailLogs = async (code) => {
  const [report] = await reports(code)
  return report ? admin(`mail_logs?select=*&client_code=eq.${code}&kind=eq.weekly_report&ref_id=eq.${report.id}&order=created_at`).then((r) => r.data) : []
}
const clearReports = async () => {
  for (const code of ['T1', 'T2', 'T3']) {
    const r = await admin(`weekly_reports?client_code=eq.${code}&base_date=eq.${BASE}`, { method: 'DELETE' })
    assert.ok(r.status < 300, `清掉 ${code} 的週報失敗：${JSON.stringify(r.data)}`)
  }
}

before(async () => {
  assert.match(URL_, /^http:\/\/(127\.0\.0\.1|localhost):/, '只能對本機跑')
  const settings = (await admin('system_settings?select=base_date,test_mode,test_mailbox&id=eq.1')).data[0]
  assert.equal(settings.base_date, BASE, '本機的基準日要是 2026-10-14')
  assert.equal(settings.test_mode, true, '測試信箱模式要開著')
  mailboxBefore = settings.test_mailbox
  if (!mailboxBefore) assert.equal((await admin('system_settings?id=eq.1', { method: 'PATCH', body: { test_mailbox: BOX } })).status, 204)
  for (const r of (await admin('client_settings?select=client_code,weekly_report_weekday')).data) weekdayBefore[r.client_code] = r.weekly_report_weekday
  assert.equal(weekdayBefore.T1, 3, 'T1 的週報產出日要是週三（seed）')
  ;[sales, manager, gm, outsider] = await Promise.all(['t1-new1', 't1-manager', 't1-gm', 't2-manager'].map((n) => tokenOf(`${n}@example.test`)))
  await clearReports()
})
after(async () => {
  await clearReports()
  for (const [code, weekday] of Object.entries(weekdayBefore)) await admin(`client_settings?client_code=eq.${code}`, { method: 'PATCH', body: { weekly_report_weekday: weekday } })
  if (!mailboxBefore) await admin('system_settings?id=eq.1', { method: 'PATCH', body: { test_mailbox: null } })
})

test('業務不能看、不能產出；總經理能看但不能產出、不能重寄；別家的主管看不到這家的週報（PERM-01、PERM-02）', async () => {
  const calls = gmailCalls.length
  for (const action of ['view', 'generate', 'resend']) assert.equal((await call({ token: sales }, { action, report_id: '99999999-9999-4999-8999-999999999999' })).status, 403, `業務 ${action}`)
  assert.equal((await call({ token: gm }, { action: 'view' })).status, 200)
  for (const action of ['generate', 'resend']) assert.equal((await call({ token: gm }, { action, report_id: '99999999-9999-4999-8999-999999999999' })).status, 403, `總經理 ${action}`)
  assert.equal((await call({ token: '' }, { action: 'generate' })).status, 401)
  assert.equal(gmailCalls.length, calls, 'Gmail 不該被呼叫')
  assert.deepEqual(await reports('T1'), [])
})

test('業務主管第一次產出：存好內容、只寄一封、只到測試信箱、主旨有 [測試]（AC-6、RPT-04、NFR-04、DEMO-01）', async () => {
  const before0 = gmailCalls.length
  const r = await call({ token: manager }, { action: 'generate' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.sent, true)
  assert.equal(r.body.already_sent, false)
  assert.equal(r.body.mail_error, null)
  assert.equal(gmailCalls.length, before0 + 1)

  const [report] = await reports('T1')
  assert.equal(report.base_date, BASE)
  assert.ok(report.mail_log_id, '週報要記下寄信紀錄')
  assert.equal(report.range_start <= report.range_end, true)
  const [log] = await mailLogs('T1')
  // 原本的收件人與副本都被換成測試信箱（NFR-04）；副本若有原本的人，實際也是測試信箱
  assert.deepEqual([log.status, log.id, log.ref_id, log.actual_to, log.sent_on], ['sent', report.mail_log_id, report.id, [BOX], BASE])
  assert.ok(log.actual_cc.every((x) => x === BOX), '副本也只能是測試信箱')
  assert.match(log.subject, /^\[測試\] 主管週報 /)
  assert.ok(log.original_to.length > 0, '原本的收件人（業務主管）要記在紀錄裡')
  const r0 = recipientsOf(gmailCalls.at(-1))
  assert.deepEqual([...new Set([...r0.to, ...r0.cc, ...r0.other])], [BOX], '實際只寄到測試信箱')
})

test('同一份再按「產出週報」：只更新內容，不再寄第二封（AC-7）', async () => {
  const calls = gmailCalls.length
  const [first] = await reports('T1')
  const r = await call({ token: manager }, { action: 'generate' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual([r.body.sent, r.body.already_sent], [false, true])
  assert.equal(gmailCalls.length, calls)
  const rows = await reports('T1')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, first.id)
  assert.equal(rows[0].mail_log_id, first.mail_log_id)
  assert.equal((await mailLogs('T1')).length, 1)
})

test('W09 讀取：業務主管看到已寄出與寄送紀錄；總經理也看得到、但不能操作（RPT-01、PERM-01）', async () => {
  for (const [token, canManage] of [[manager, true], [gm, false]]) {
    const r = await call({ token }, { action: 'view' })
    assert.equal(r.status, 200)
    assert.equal(r.body.can_manage, canManage)
    assert.equal(r.body.report.base_date, BASE)
    assert.equal(r.body.report.sent, true)
    assert.equal(r.body.report.mail.status, 'sent')
    assert.deepEqual(r.body.report.mail.actual_to, [BOX])
    assert.ok(r.body.report.text.length > 0)
  }
})

test('按「重寄」：用最新資料重算、再寄一封，寄信紀錄換成新的一筆（FLOW-03）', async () => {
  const calls = gmailCalls.length
  const [first] = await reports('T1')
  const r = await call({ token: manager }, { action: 'resend', report_id: first.id })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.sent, true)
  assert.equal(gmailCalls.length, calls + 1)
  const [after1] = await reports('T1')
  assert.equal(after1.id, first.id)
  assert.notEqual(after1.mail_log_id, first.mail_log_id)
  assert.equal((await mailLogs('T1')).length, 2)
  // 別家的主管拿這家的週報編號來重寄：找不到，不寄
  const stolen = await call({ token: outsider }, { action: 'resend', report_id: first.id })
  assert.equal(stolen.status, 404)
  assert.equal(gmailCalls.length, calls + 1)
})

test('排程每天呼叫：基準日是產出日的公司各自產出並寄一次；已有週報的 T1 不動；密鑰不對一律擋下（R-8、FUP-08、PERM-02）', async () => {
  const calls = gmailCalls.length
  const bad = await call({ cronSecret: 'wrong' }, { action: 'daily' })
  assert.equal(bad.status, 403)
  assert.equal((await call({ token: manager }, { action: 'daily' })).status, 403)
  assert.equal(gmailCalls.length, calls)

  logLines.length = 0
  const first = await call({ cronSecret: CRON }, { action: 'daily' })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  const byCode = Object.fromEntries(first.body.results.map((x) => [x.client_code, x]))
  assert.equal(byCode.T1.skipped, 'already_exists')
  assert.deepEqual([byCode.T2.generated, byCode.T2.sent, byCode.T3.generated, byCode.T3.sent], [true, true, true, true])
  assert.equal(gmailCalls.length, calls + 2)
  assert.equal(logLines.filter((l) => l.includes('今天是週報產出日')).length, 3)

  // 同一天再跑一次：不再多寄（INV-4）
  const second = await call({ cronSecret: CRON }, { action: 'daily' })
  assert.equal(second.status, 200)
  assert.equal(second.body.results.every((x) => x.skipped === 'already_exists'), true)
  assert.equal(gmailCalls.length, calls + 2)
  for (const code of ['T2', 'T3']) {
    assert.equal((await reports(code)).length, 1)
    assert.equal((await mailLogs(code)).length, 1)
  }
})

test('三家分開：每家的週報只含自己的資料，信也只記在自己公司（PERM-02、NFR-05）', async () => {
  const [t1, t2] = await Promise.all([reports('T1'), reports('T2')])
  assert.ok(!JSON.stringify(t2[0].content).includes('t1-'), 'T2 的週報不能有 T1 的人')
  assert.ok(!JSON.stringify(t1[0].content).includes('t2-'), 'T1 的週報不能有 T2 的人')
  for (const code of ['T1', 'T2', 'T3']) assert.ok((await mailLogs(code)).every((l) => l.client_code === code))
  // T2 主管只讀得到 T2 的週報
  const view = await call({ token: outsider }, { action: 'view' })
  assert.equal(view.body.report.id, t2[0].id)
})

test('基準日不是這一家的產出日：只寫一行執行紀錄，不產出、不寄（R-8）', async () => {
  await admin('client_settings?client_code=eq.T3', { method: 'PATCH', body: { weekly_report_weekday: 5 } })
  assert.equal((await admin(`weekly_reports?client_code=eq.T3&base_date=eq.${BASE}`, { method: 'DELETE' })).status, 204)
  const calls = gmailCalls.length
  logLines.length = 0
  const r = await call({ cronSecret: CRON }, { action: 'daily' })
  assert.equal(r.status, 200)
  const t3 = r.body.results.find((x) => x.client_code === 'T3')
  assert.deepEqual([t3.generated, t3.sent], [false, false])
  assert.deepEqual(await reports('T3'), [])
  assert.equal(gmailCalls.length, calls)
  assert.ok(logLines.some((l) => l.includes('公司 T3') && l.includes('不是週報產出日')))
})

test('寄信失敗：週報仍存好、顯示失敗原因、不自動重寄；修好後按「重寄」才寄出（FUP-08）', async () => {
  await admin(`weekly_reports?client_code=eq.T1&base_date=eq.${BASE}`, { method: 'DELETE' })
  gmailFails = true
  const calls = gmailCalls.length
  const r = await call({ token: manager }, { action: 'generate' })
  gmailFails = false
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.equal(r.body.sent, false)
  assert.ok(r.body.mail_error?.message, '要有給業務主管看的原因')
  assert.equal(gmailCalls.length, calls + 1)
  const [report] = await reports('T1')
  assert.ok(report, '週報要存好')
  assert.equal(report.mail_log_id, null)

  const view = await call({ token: manager }, { action: 'view' })
  assert.equal(view.body.report.sent, false)

  const again = await call({ token: manager }, { action: 'resend', report_id: report.id })
  assert.equal(again.body.sent, true, JSON.stringify(again.body))
  assert.ok((await reports('T1'))[0].mail_log_id)
})

test('每一封信都只到測試信箱（NFR-04、DEMO-01）', () => {
  assert.ok(gmailCalls.length > 0)
  for (const raw of gmailCalls) {
    const r = recipientsOf(raw)
    assert.deepEqual([...new Set([...r.to, ...r.cc, ...r.other])], [BOX])
  }
})
