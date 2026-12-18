// 週報後端入口的檢查（步驟 7-c，T-7；設計 A-120 R-7、R-8、R-9、AC-7、AC-9、AC-11、INV-1、INV-4）。執行：node --test
// 規則：RPT-01、RPT-04、FLOW-03、FUP-08、NFR-04、DEMO-01、PERM-01、PERM-02、PERM-03、CORE-03、CORE-05、QUOTE-04、STG-04
// 資料層與寄信出口都換成假的；全部用虛構的範例資料（TECH-03）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { handleReport } from './handlers.js'
import { buildReport, classify, reportText } from './rules.js'

const BASE = '2026-10-14' // 週三
const SECRET = 'cron-secret-example'
const W1 = '11111111-1111-4111-8111-111111111111'

// ---- 假資料：T1 有一份違規＋快到期的報價、一份已過期的報價 ----
const kase = (o) => ({
  client_code: 'T1', owner_person_id: 'p-a', stage: '提案', status: '進行中',
  created_on: '2026-09-20', last_updated_on: '2026-10-01', is_imported: false, industry_config_id: 'cfg-1', ...o,
})
const quote = (o) => ({ client_code: 'T1', version_no: 1, status: 'sent', price_net: 100000, sent_on: null, valid_until: null, quote_no: null, calc_result_id: null, summary: null, ...o })
const dataOf = (code, over = {}) => ({
  client_code: code,
  people: [{ id: 'p-a', client_code: code, name: '範例業務' }],
  cases: [
    kase({ client_code: code, id: 'c1', case_no: `${code}-2610-001`, customer_name: '範例食品' }),
    kase({ client_code: code, id: 'c2', case_no: `${code}-2610-002`, customer_name: '虛構科技' }),
  ],
  quotes: [
    quote({ client_code: code, id: 'q1', case_id: 'c1', sent_on: '2026-10-08', valid_until: '2026-10-15', price_net: 186000, quote_no: 'Q-1' }), // 沒有核准紀錄 → 違規；有效期限 10/15 → 快到期
    quote({ client_code: code, id: 'q2', case_id: 'c2', sent_on: '2026-10-05', valid_until: '2026-10-12', price_net: 50000, quote_no: 'Q-2' }), // 已過期
  ],
  approvals: [{ client_code: code, quote_id: 'q2', step: 'manager', decision: 'approved', is_imported: false }],
  audit_logs: [], mail_logs: [], materials: [], calc_results: [],
  industry_configs: [{ id: 'cfg-1', client_code: code, content: { reminders: [{ code: 'quote_remind_days', value: '2' }] } }],
  followup_todos: null, holidays_last_date: '2026-12-31',
  ...over,
})
const QUOTE_CATEGORIES = new Set(['違規', '已過期報價', '快到期'])

// ---- 假連線：資料層、寄信出口都記下被呼叫的內容 ----
function fixture({ role = 'manager', code = 'T1', clients = ['T1'], weekday = 3, base = BASE, datasets = {}, saved = [], mailReplies = [] } = {}) {
  const store = { reports: new Map(saved.map((r) => [`${r.client_code}|${r.base_date}`, { ...r }])), logs: [], reads: [], mails: [], saves: [], n: 0 }
  const made = {} // 同一家每次讀到同一份資料；測試可以直接改它，模擬資料變了
  const dataFor = (c) => datasets[c] ?? (made[c] ??= dataOf(c))
  const db = {
    whoami: async (token) => {
      if (token === 'expired') throw Object.assign(new Error('jwt'), { status: 401 })
      return { person: { id: 'person-1' }, client: { code }, role }
    },
    listClients: async () => clients,
    readBaseDate: async () => base,
    readClock: async (src, c) => ({ base_date: base, report_weekday: typeof weekday === 'object' ? weekday[c] : weekday }),
    loadData: async (src, c, baseDate) => { store.reads.push({ src, code: c, baseDate }); return dataFor(c) },
    listReports: async (src, c) => [...store.reports.values()].filter((r) => r.client_code === c).sort((a, b) => (a.base_date < b.base_date ? 1 : -1)),
    readReport: async (src, c, key) => [...store.reports.values()].find((r) => r.client_code === c && (key.id ? r.id === key.id : r.base_date === key.base_date)) ?? null,
    lastMail: async (src, c, id) => store.logs.filter((l) => l.ref_id === id).at(-1) ?? null,
    saveReport: async (c, row) => {
      const key = `${c}|${row.base_date}`
      const old = store.reports.get(key)
      const next = { id: old?.id ?? `00000000-0000-4000-8000-${String(++store.n).padStart(12, '0')}`, client_code: c, mail_log_id: null, ...old, ...row }
      store.reports.set(key, next)
      store.saves.push(structuredClone(next))
      return next
    },
    setMailLog: async (c, id, logId) => {
      const r = [...store.reports.values()].find((x) => x.id === id && x.client_code === c)
      r.mail_log_id = logId
    },
  }
  const mail = {
    sendMail: async (req) => {
      store.mails.push(structuredClone(req))
      const next = mailReplies.shift() ?? { ok: true }
      if (!next.ok) return { ok: false, unknown: false, ...next }
      const logId = `aaaaaaaa-0000-4000-8000-${String(store.mails.length).padStart(12, '0')}`
      store.logs.push({ id: logId, ref_id: req.refId, status: 'sent', original_to: ['manager@example.com'], original_cc: ['gm@example.com'], actual_to: ['test@example.com'], actual_cc: [], sent_at: '2026-12-18T01:00:00Z', sent_on: base, error_code: null, error: null })
      return { ok: true, mailLogId: logId, sentOn: base }
    },
  }
  const lines = []
  const ctx = { mail, expectedCronSecret: () => SECRET, log: (line) => lines.push(line), logError: () => {} }
  const call = (args, auth = { token: 'user-token' }) => handleReport(db, auth, args, ctx)
  const cron = (args = { action: 'daily' }, secret = SECRET) => call(args, { cronSecret: secret })
  return { store, db, mail, lines, call, cron, dataFor }
}

// ---- 入口與權限（PERM-01、PERM-02） ----
test('沒登入、登入失效、不認得的動作都擋下，什麼都不讀不寫（PERM-02）', async () => {
  const f = fixture()
  assert.equal((await f.call({ action: 'view' }, {})).status, 401)
  assert.equal((await f.call({ action: 'view' }, { token: 'expired' })).status, 401)
  assert.equal((await f.call({ action: 'steal' })).status, 400)
  assert.equal((await f.call(undefined)).status, 400)
  assert.equal(f.store.reads.length, 0)
  assert.equal(f.store.saves.length, 0)
})

test('業務不能看、產出、重寄週報；總經理只能看（PERM-01、AC-7）', async () => {
  const sales = fixture({ role: 'sales' })
  for (const action of ['view', 'generate']) assert.equal((await sales.call({ action })).status, 403)
  assert.equal((await sales.call({ action: 'resend', report_id: W1 })).status, 403)
  assert.equal(sales.store.saves.length, 0)
  assert.equal(sales.store.mails.length, 0)

  const gm = fixture({ role: 'gm' })
  assert.equal((await gm.call({ action: 'view' })).status, 200)
  assert.equal((await gm.call({ action: 'generate' })).status, 403)
  assert.equal((await gm.call({ action: 'resend', report_id: W1 })).status, 403)
  assert.equal(gm.store.saves.length, 0)
  assert.equal(gm.store.mails.length, 0)
})

// ---- view（R-7、W09 讀取） ----
test('還沒有任何週報：view 回空狀態，業務主管看得到產出按鈕（W09 空狀態）', async () => {
  const f = fixture()
  const { status, body } = await f.call({ action: 'view' })
  assert.equal(status, 200)
  assert.deepEqual(body.reports, [])
  assert.equal(body.report, null)
  assert.equal(body.can_manage, true)
  assert.equal(body.base_date, BASE)
})

test('view：回最新一份的內容、信件純文字與寄送紀錄；內容由後端存好的，不重算（CORE-03、RPT-04）', async () => {
  const f = fixture()
  await f.call({ action: 'generate' })
  const { body } = await f.call({ action: 'view' })
  const expected = buildReport(f.dataFor('T1'), BASE)
  assert.deepEqual(body.report.content, expected)
  assert.equal(body.report.text, reportText(expected))
  assert.equal(body.report.sent, true)
  assert.deepEqual(body.reports.map((r) => [r.base_date, r.label]), [[BASE, '10/8–10/14']])
  assert.equal(body.report.mail.status, 'sent')
  assert.deepEqual(body.report.mail.to, ['manager@example.com'])
  assert.deepEqual(body.report.mail.cc, ['gm@example.com'])
  assert.deepEqual(body.report.mail.actual_to, ['test@example.com'])
  assert.equal(body.can_manage, true)
  // 總經理看到同一份，但不能管理
  const gm = fixture({ role: 'gm', saved: [...f.store.reports.values()] })
  gm.store.logs.push(...f.store.logs)
  const seen = await gm.call({ action: 'view' })
  assert.equal(seen.body.can_manage, false)
  assert.deepEqual(seen.body.report.content, expected)
})

test('view 指定別家或不存在的週報：找不到，不透露任何內容（PERM-02）', async () => {
  const f = fixture()
  const { status, body } = await f.call({ action: 'view', report_id: W1 })
  assert.equal(status, 404)
  assert.deepEqual(Object.keys(body).sort(), ['error', 'ok'])
})

// ---- generate（R-7、AC-7） ----
test('產出週報：存好內容並經寄信出口寄出，記下寄信紀錄（R-7、FLOW-03、NFR-04）', async () => {
  const f = fixture()
  const { status, body } = await f.call({ action: 'generate' })
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.sent, true)
  assert.equal(body.already_sent, false)

  const saved = f.store.saves[0]
  assert.equal(saved.base_date, BASE)
  assert.deepEqual([saved.range_start, saved.range_end], ['2026-10-08', '2026-10-14'])
  assert.deepEqual(saved.content, buildReport(f.dataFor('T1'), BASE))

  assert.equal(f.store.mails.length, 1)
  const req = f.store.mails[0]
  assert.deepEqual(Object.keys(req).sort(), ['kind', 'refId', 'subject', 'text', 'token'].sort()) // 多傳欄位會被寄信出口退回
  assert.equal(req.kind, 'weekly_report')
  assert.equal(req.token, 'user-token')
  assert.equal(req.refId, saved.id)
  assert.equal(req.subject, '主管週報 10/8–10/14')
  assert.equal(req.text, reportText(saved.content))
  assert.ok([...f.store.reports.values()][0].mail_log_id)
})

test('已經寄過，再按「產出週報」：只更新內容、不寄第二封（AC-7）', async () => {
  const f = fixture()
  await f.call({ action: 'generate' })
  // 資料變了：多一個新案件
  f.dataFor('T1').cases.push(kase({ id: 'c3', case_no: 'T1-2610-003', customer_name: '示範書店', created_on: '2026-10-13' }))
  const { body } = await f.call({ action: 'generate' })
  assert.equal(body.ok, true)
  assert.equal(body.sent, false)
  assert.equal(body.already_sent, true)
  assert.equal(f.store.mails.length, 1, '不能再寄')
  assert.equal(f.store.saves.at(-1).content.new_cases.count, 1)
  assert.ok([...f.store.reports.values()][0].mail_log_id, '寄信紀錄還在')
})

test('寄信失敗：週報照存，畫面拿到原因；不自動重寄，業務主管再按才會再試（FUP-08、AC-7）', async () => {
  const f = fixture({ mailReplies: [{ ok: false, code: 'gmail_auth', message: 'Gmail 授權失效，請找系統管理員', unknown: false }] })
  const first = await f.call({ action: 'generate' })
  assert.equal(first.status, 200)
  assert.equal(first.body.sent, false)
  assert.deepEqual(first.body.mail_error, { code: 'gmail_auth', message: 'Gmail 授權失效，請找系統管理員', unknown: false })
  assert.equal([...f.store.reports.values()][0].mail_log_id, null)
  assert.equal(f.store.mails.length, 1, '只試了一次')
  // 主管修好後再按，就會再寄
  const again = await f.call({ action: 'generate' })
  assert.equal(again.body.sent, true)
  assert.equal(f.store.mails.length, 2)
})

test('寄信結果不確定：回 unknown，畫面不能讓人再按（FUP-08）', async () => {
  const f = fixture({ mailReplies: [{ ok: false, code: 'send_unknown', message: '上次結果不確定', unknown: true }] })
  const { body } = await f.call({ action: 'generate' })
  assert.equal(body.mail_error.unknown, true)
})

test('規則算不出來（例如產業設定沒有提醒天數）：整份不產出、不存、不寄，說明原因（CORE-01、設計 R-4）', async () => {
  const bad = dataOf('T1', { industry_configs: [{ id: 'cfg-1', client_code: 'T1', content: { reminders: [] } }] })
  const f = fixture({ datasets: { T1: bad } })
  const { status, body } = await f.call({ action: 'generate' })
  assert.equal(status, 422)
  assert.match(body.error, /提醒天數/)
  assert.equal(f.store.saves.length, 0)
  assert.equal(f.store.mails.length, 0)
})

test('資料庫壞掉：回一般說明，不把內部錯誤給畫面（TECH-03）', async () => {
  const f = fixture()
  f.db.loadData = async () => { throw Object.assign(new Error('relation "secret_table" does not exist'), { status: 500 }) }
  const { status, body } = await f.call({ action: 'generate' })
  assert.equal(status, 500)
  assert.ok(!/secret_table/.test(body.error))
})

test('只用登入者自己公司的資料；args 裡寫別家的代碼也不理（PERM-02、INV-1）', async () => {
  const f = fixture()
  await f.call({ action: 'generate', client_code: 'T2' })
  assert.deepEqual(f.store.reads.map((r) => r.code), ['T1'])
  assert.deepEqual(f.store.reads[0].src, { token: 'user-token' })
  assert.ok([...f.store.reports.values()].every((r) => r.client_code === 'T1'))
})

// ---- resend ----
test('重寄：用最新資料重算、存回、再寄一封，換成新的寄信紀錄（R-7、FLOW-03）', async () => {
  const f = fixture()
  await f.call({ action: 'generate' })
  const report = [...f.store.reports.values()][0]
  const first = report.mail_log_id
  f.dataFor('T1').cases.push(kase({ id: 'c3', case_no: 'T1-2610-003', customer_name: '示範書店', created_on: '2026-10-13' }))
  const { status, body } = await f.call({ action: 'resend', report_id: report.id })
  assert.equal(status, 200)
  assert.equal(body.sent, true)
  assert.equal(f.store.mails.length, 2)
  assert.equal(f.store.mails[1].token, 'user-token')
  assert.ok(!('cronSecret' in f.store.mails[1]))
  assert.equal(f.store.mails[1].text, reportText(f.store.saves.at(-1).content))
  assert.equal(f.store.saves.at(-1).content.new_cases.count, 1)
  assert.notEqual([...f.store.reports.values()][0].mail_log_id, first)
})

test('重寄：用這份週報自己的基準日重算，不是今天的基準日（CORE-05）', async () => {
  const older = { id: W1, client_code: 'T1', base_date: '2026-10-07', range_start: '2026-10-01', range_end: '2026-10-07', content: {}, mail_log_id: null }
  const f = fixture({ saved: [older] })
  await f.call({ action: 'resend', report_id: W1 })
  assert.equal(f.store.saves.at(-1).base_date, '2026-10-07')
  assert.equal(f.store.saves.at(-1).content.range.label, '10/1–10/7')
  assert.match(f.store.mails[0].subject, /10\/1–10\/7/)
})

test('重寄不存在或別家的週報：找不到，不寄（PERM-02）', async () => {
  const f = fixture()
  assert.equal((await f.call({ action: 'resend', report_id: W1 })).status, 404)
  assert.equal((await f.call({ action: 'resend' })).status, 400)
  assert.equal(f.store.mails.length, 0)
})

test('追問分類照週報的基準日讀：產出、排程用當天，重寄用那份週報自己的，W01 報價提醒不讀（CORE-05、設計 R-6）', async () => {
  const older = { id: W1, client_code: 'T1', base_date: '2026-10-07', range_start: '2026-10-01', range_end: '2026-10-07', content: {}, mail_log_id: null }
  const f = fixture({ saved: [older] })
  await f.call({ action: 'generate' })
  await f.call({ action: 'resend', report_id: W1 })
  await f.cron()
  await f.call({ action: 'quote_todos' })
  assert.deepEqual(f.store.reads.map((r) => r.baseDate), [BASE, '2026-10-07', BASE, undefined])

  // 不是產出日的每日檢查也照當天讀追問：每日檢查包含追問到期與逾期（TECH-02、FUP-04；e-4 設計 A-135 R-1，A-139 Q-138-1 改）
  const offDay = fixture({ weekday: 5 })
  await offDay.cron()
  assert.deepEqual(offDay.store.reads.map((r) => r.baseDate), [BASE])
})

// ---- quote_todos（R-9、AC-11） ----
test('AC-11 給 W01 的報價三類：和同一個基準日週報 ⑦ 的報價三類完全相同，業務也能呼叫（R-9、QUOTE-04、STG-04）', async () => {
  const f = fixture({ role: 'sales' })
  const { status, body } = await f.call({ action: 'quote_todos' })
  assert.equal(status, 200)
  assert.equal(body.base_date, BASE)

  const fromReport = buildReport(f.dataFor('T1'), BASE).todos.flatMap((g) => g.rows).filter((r) => QUOTE_CATEGORIES.has(r.category))
  assert.ok(fromReport.length >= 3, '假資料要有違規、已過期、快到期')
  assert.deepEqual(body.rows.map(({ category, case_no: no, customer, date, todo }) => ({ category, case_no: no, customer, date, todo })),
    fromReport.map(({ category, case_no: no, customer, date, todo }) => ({ category, case_no: no, customer, date, todo })))
  // 每一列都有負責業務，W01 才能篩「只看我的」
  assert.ok(body.rows.every((r) => 'owner_id' in r && 'owner' in r))
  // 只有報價三類，沒有追問或失敗類（這份假資料沒有寄送失敗；寄送失敗另見下一個測試，FUP-08）
  assert.ok(body.rows.every((r) => QUOTE_CATEGORIES.has(r.category)))
  // 也和 classify（週報 ⑦ 與 W01 共用的那一支）一致
  assert.equal(body.rows.length, classify(f.dataFor('T1'), BASE).filter((r) => QUOTE_CATEGORIES.has(r.category)).length)
})

test('FUP-08：給 W01 的清單也帶「寄送失敗」，和週報 ⑦ 同一支判斷；寄前擋下的、其他失敗類與追問不帶', async () => {
  const mail_logs = [
    { client_code: 'T1', case_id: 'c2', kind: 'followup', status: 'failed', error_code: 'gmail_rejected', error: '拒收', sent_at: '2026-10-13T02:00:00Z' },
    { client_code: 'T1', case_id: 'c1', kind: 'quote', status: 'failed', error_code: 'no_contact', error: '沒有窗口信箱', sent_at: '2026-10-13T02:00:00Z' },
  ]
  const materials = [{ client_code: 'T1', file_name: '壞掉.m4a', status: 'failed', error: { code: 'read' }, case_id: null, uploaded_at: '2026-10-13T01:00:00Z' }]
  const f = fixture({ role: 'sales', datasets: { T1: dataOf('T1', { mail_logs, materials }) } })
  const { body } = await f.call({ action: 'quote_todos' })
  const failed = body.rows.filter((r) => r.label === '寄送失敗')
  const fromReport = classify(f.dataFor('T1'), BASE).filter((r) => r.label === '寄送失敗')
  assert.equal(failed.length, 1)
  assert.deepEqual(failed.map(({ case_no: no, date, todo }) => ({ case_no: no, date, todo })), fromReport.map(({ case_no: no, date, todo }) => ({ case_no: no, date, todo })))
  assert.match(failed[0].todo, /^追問信寄送失敗/)
  assert.ok(body.rows.every((r) => QUOTE_CATEGORIES.has(r.category) || r.label === '寄送失敗'), '讀取失敗、追問類不從這裡帶')
})

test('給 W01 的報價三類：只拿到自家的資料，讀的是登入者的公司（PERM-02、INV-1）', async () => {
  const f = fixture({ role: 'sales', code: 'T1', datasets: { T1: dataOf('T1', { cases: [...dataOf('T1').cases, kase({ client_code: 'T2', id: 'x1', case_no: 'T2-2610-001', customer_name: '別家客戶' })] }) } })
  const { body } = await f.call({ action: 'quote_todos', client_code: 'T2' })
  assert.deepEqual(f.store.reads.map((r) => r.code), ['T1'])
  assert.ok(body.rows.every((r) => r.case_no.startsWith('T1-')))
})

// ---- daily（R-8、AC-7、INV-4） ----
test('排程：沒帶或帶錯密鑰一律擋下，什麼都不讀（PERM-02、R-8）', async () => {
  const f = fixture()
  assert.equal((await f.call({ action: 'daily' }, {})).status, 403)
  assert.equal((await f.cron({ action: 'daily' }, 'wrong')).status, 403)
  assert.equal((await f.cron({ action: 'daily' }, '')).status, 403)
  // 伺服器沒設定密鑰時，連空字串都不能通過
  const none = fixture()
  const ctx = { mail: none.mail, expectedCronSecret: () => undefined, log: () => {}, logError: () => {} }
  assert.equal((await handleReport(none.db, { cronSecret: '' }, { action: 'daily' }, ctx)).status, 403)
  assert.equal((await handleReport(none.db, { cronSecret: undefined }, { action: 'daily' }, ctx)).status, 403)
  assert.equal(f.store.reads.length, 0)
  assert.equal(f.store.mails.length, 0)
  // 排程密鑰只能用在排程動作，不能拿來冒充登入者
  assert.equal((await f.cron({ action: 'generate' })).status, 401)
  assert.equal((await f.cron({ action: 'view' })).status, 401)
})

test('排程：基準日不是產出日，只做每天檢查、寫一行執行紀錄，不產出、不寄（R-8、AC-7）', async () => {
  const f = fixture({ base: '2026-10-15' }) // 週四，產出日是週三
  const { status, body } = await f.cron()
  assert.equal(status, 200)
  assert.equal(f.store.saves.length, 0)
  assert.equal(f.store.mails.length, 0)
  assert.equal(body.results[0].client_code, 'T1')
  assert.equal(body.results[0].generated, false)
  assert.equal(f.lines.length, 1)
  assert.match(f.lines[0], /2026-10-15/)
  assert.match(f.lines[0], /T1/)
  assert.match(f.lines[0], /快到期 1/)
  assert.match(f.lines[0], /已過期 1/)
  assert.match(f.lines[0], /違規 1/)
})

test('排程：每天檢查也算追問逾期與今天到期，不是產出日也照基準日讀追問（TECH-02、FUP-04、e-4 AC-5）', async () => {
  const followups = [
    { case_id: 'c1', category: '追問逾期', date: '2026-10-13', note: null },
    { case_id: 'c2', category: '今天到期', date: '2026-10-15', note: null },
    { case_id: 'c2', category: '已回覆待更新', date: '2026-10-10', note: null },
  ]
  const f = fixture({ base: '2026-10-15', datasets: { T1: dataOf('T1', { followup_todos: followups }) } })
  const { status, body } = await f.cron()
  assert.equal(status, 200)
  assert.deepEqual(f.store.reads.map((r) => r.baseDate), ['2026-10-15'], '不是產出日也帶基準日讀追問')
  assert.deepEqual(body.results[0].counts, { expiring: 1, expired: 1, violation: 1, followup_overdue: 1, followup_due_today: 1 })
  assert.equal(f.lines.length, 1)
  assert.match(f.lines[0], /追問逾期 1、追問今天到期 1/)
  // 只檢查、不產出、不寄、不存（Q-121-1）
  assert.equal(f.store.saves.length, 0)
  assert.equal(f.store.mails.length, 0)
})

test('排程：基準日是產出日，三家各產出一份並用排程密鑰寄出（R-8、RPT-01、DEMO-01）', async () => {
  const f = fixture({ clients: ['T1', 'T2', 'T3'] })
  const { body } = await f.cron()
  assert.deepEqual(body.results.map((r) => [r.client_code, r.generated, r.sent]), [['T1', true, true], ['T2', true, true], ['T3', true, true]])
  assert.equal(f.store.mails.length, 3)
  for (const m of f.store.mails) {
    assert.equal(m.kind, 'weekly_report')
    assert.equal(m.cronSecret, SECRET)
    assert.ok(!('token' in m))
    assert.equal(m.subject, '主管週報 10/8–10/14')
  }
  assert.deepEqual(f.store.reads.map((r) => r.code), ['T1', 'T2', 'T3'], '每家只讀一次，檢查與產出共用同一份資料')
  assert.ok(f.store.reads.every((r) => r.src.cron === true))
  // 每一份只含這一家（RPT-04）
  for (const r of f.store.reports.values()) assert.ok(r.content.todos.every((g) => g.rows.every((x) => x.case_no.startsWith(`${r.client_code}-`))))
  assert.equal(f.lines.length, 3)
})

test('排程呼叫兩次：只寄一封，第二次不碰已寄出的週報（R-7、INV-4、AC-7）', async () => {
  const f = fixture()
  await f.cron()
  const first = structuredClone([...f.store.reports.values()])
  const again = await f.cron()
  assert.equal(f.store.mails.length, 1)
  assert.equal(again.body.results[0].generated, false)
  assert.equal(again.body.results[0].skipped, 'already_exists')
  assert.deepEqual([...f.store.reports.values()], first, '內容也不動')
  assert.equal(f.lines.length, 2, '每天檢查還是照寫一行')
})

test('排程寄失敗：同一天不自動重寄（FUP-08、INV-4）', async () => {
  const f = fixture({ mailReplies: [{ ok: false, code: 'gmail_auth', message: '授權失效' }] })
  const first = await f.cron()
  assert.equal(first.body.results[0].sent, false)
  assert.equal(first.body.results[0].mail_error.code, 'gmail_auth')
  await f.cron()
  assert.equal(f.store.mails.length, 1, '第二次排程不重寄')
})

test('排程：有一家算不出來，只有那一家失敗，其他家照常（R-8）', async () => {
  const bad = dataOf('T2', { industry_configs: [] })
  const f = fixture({ clients: ['T1', 'T2', 'T3'], datasets: { T2: bad } })
  const { status, body } = await f.cron()
  assert.equal(status, 200)
  const byCode = Object.fromEntries(body.results.map((r) => [r.client_code, r]))
  assert.equal(byCode.T1.sent, true)
  assert.equal(byCode.T3.sent, true)
  assert.equal(byCode.T2.sent, false)
  assert.match(byCode.T2.error, /提醒天數/)
  assert.equal(f.store.mails.length, 2)
  assert.ok(f.lines.some((l) => /T2/.test(l) && /失敗/.test(l)), '失敗也寫進執行紀錄，才查得到')
})

test('排程：每家的產出日各自讀設定，不是全部同一天（RPT-01）', async () => {
  const f = fixture({ clients: ['T1', 'T2'], weekday: { T1: 3, T2: 5 } })
  const { body } = await f.cron()
  assert.deepEqual(body.results.map((r) => [r.client_code, r.generated]), [['T1', true], ['T2', false]])
})

test('星期幾由日期字串算，不看電腦時間（CORE-05、NFR-01）', () => {
  const code = readFileSync(new URL('./handlers.js', import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
  assert.ok(!/Date\.now\(|new Date\(\)/.test(code), '不能用電腦現在的時間')
})

test('週報信只經過唯一寄信出口，這支檔案不碰 Gmail 或密鑰（NFR-04）', () => {
  for (const file of ['handlers.js', 'data.js']) {
    const code = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
    assert.ok(!/gmail\.googleapis|nodemailer|smtp|GMAIL_[A-Z]/.test(code.replace(/\/\/.*$/gm, '')), file)
  }
})
