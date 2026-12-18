// 後端函式 weekly-report：主管週報的讀取、產出、寄出、重寄、給 W01 的報價三類、每天的排程（步驟 7-c，T-7；設計 A-120 R-7、R-8、R-9）。
// 六個動作：
//   view         W09 讀已存的週報：業務主管與總經理都能看，業務不行（PERM-01）
//   generate     業務主管按「產出週報」：存好內容並經寄信出口寄出；這一份已經寄過就只更新內容、不再寄（R-7、AC-7）
//   resend       業務主管按「重寄」：用最新資料重算、存回、再寄一封（FLOW-03）
//   quote_todos  給 W01 的報價三類（違規、已過期、快到期）與寄送失敗（FUP-08），和週報 ⑦ 用同一支 classify；業務也能呼叫，只拿到自家的（R-9、AC-11）
//   daily        排程每天呼叫一次（e-4 的 pg_cron）：每天檢查報價與追問、寫一行執行紀錄；基準日是這家的產出日才產出並寄出（R-8；追問部分為 e-4 設計 A-135 R-1）
// 規則：RPT-01、RPT-04、FLOW-03、FUP-08、NFR-04、DEMO-01、PERM-01、PERM-02、PERM-03、CORE-03、CORE-05、QUOTE-04、STG-04、TECH-02、TECH-03、NFR-01
// 數字（件數、金額、到期、違規）全部在 rules.js 算；這裡只把結果存起來、寄出去、轉給畫面（CORE-03、設計 INV-2）。
// 寄信一律經過唯一寄信出口（mail.sendMail，NFR-04）；這支檔案不碰 Gmail 與密鑰（設計 INV-4）。
import { ReportSetupError } from './data.js'
import { classify, rangeLabel, reportText, buildReport } from './rules.js'

const ACTIONS = new Set(['view', 'generate', 'resend', 'quote_todos', 'daily'])
const QUOTE_CATEGORIES = new Set(['違規', '已過期報價', '快到期']) // QUOTE-04、STG-04
const SEND_FAILED = '寄送失敗' // FUP-08：rules.js mailFailureRows 的 label
const CRON_SRC = Object.freeze({ cron: true })

const response = (status, body) => ({ status, body })
const problem = (status, error) => response(status, { ok: false, error })

// 規則算不出來（例如產業設定沒有提醒天數）：說明寫給業務主管看，整份不產出（CORE-01、設計 R-4）
class RuleError extends Error {}
const guard = (run) => {
  try {
    return run()
  } catch (error) {
    throw new RuleError(error?.message ?? '週報算不出來')
  }
}

// 比對密鑰：先各自取雜湊值再比，不洩漏猜對了幾個字（同寄信出口）
async function same(a, b) {
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
  const [x, y] = await Promise.all([hash(a), hash(b)])
  return x.reduce((diff, v, i) => diff | (v ^ y[i]), 0) === 0
}

// CORE-05：星期幾由日期字串算（1＝週一…7＝週日），不看電腦時間
const isoWeekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7

const reportKey = (content) => ({ range_start: content.range.start, range_end: content.range.end })

// W09 的寄送紀錄：Gmail 端的失敗只給代碼，原因文字不原樣給畫面（TECH-03）
const mailOf = (log) => (log ? {
  status: log.status,
  to: log.original_to ?? [], cc: log.original_cc ?? [], actual_to: log.actual_to ?? [], actual_cc: log.actual_cc ?? [],
  subject: log.subject ?? null, sent_on: log.sent_on ?? null, sent_at: log.sent_at ?? null,
  error_code: log.error_code ?? null,
  error: String(log.error_code ?? '').startsWith('gmail_') ? null : log.error ?? null,
} : null)

const mailErrorOf = (result) => ({ code: result.code ?? 'unknown', message: result.message ?? '寄信沒有成功', unknown: result.unknown === true })

// 存週報 → 經寄信出口寄出 → 記下寄信紀錄（R-7）。mode：
//   button  業務主管按「產出週報」：這一份已寄過（有寄信紀錄）就只更新內容、不寄
//   resend  業務主管按「重寄」：一律再寄
//   cron    排程：這一家這個基準日已經有週報就整份不動（系統自動寄最多一次，FUP-08、設計 INV-4）
async function publish({ db, mail, creds, code, base, data, mode, existing }) {
  if (mode === 'cron' && existing) return { skipped: 'already_exists', report: existing, sent: false, mail_error: null }
  const content = guard(() => buildReport(data, base))
  const report = await db.saveReport(code, { base_date: base, ...reportKey(content), content })
  if (mode === 'button' && existing?.mail_log_id) return { report, sent: false, already_sent: true, mail_error: null }

  // 寄信出口只收這幾個欄位，多傳會被退回（docs/寄信出口.md）
  const result = await mail.sendMail({
    kind: 'weekly_report', refId: report.id, subject: `主管週報 ${content.range.label}`, text: reportText(content),
    ...(mode === 'cron' ? { cronSecret: creds.cronSecret } : { token: creds.token }),
  })
  if (result.ok || result.code === 'already_sent') {
    // already_sent：上次信寄出了、這一段沒記完，補記
    if (result.mailLogId) await db.setMailLog(code, report.id, result.mailLogId)
    return { report, sent: result.ok === true, already_sent: result.ok !== true, mail_error: null }
  }
  // FUP-08：寄失敗不自動重寄；原因交給畫面，業務主管修好後自己再按
  return { report, sent: false, already_sent: false, mail_error: mailErrorOf(result) }
}

const publishBody = ({ report, sent, already_sent: already, mail_error: mailError }) => ({
  ok: true,
  report: { id: report.id, base_date: report.base_date },
  sent, already_sent: already === true, mail_error: mailError,
})

// ctx：mail ＝ 唯一寄信出口 { sendMail }；expectedCronSecret()＝伺服器設定的排程密鑰；log、logError 預設寫到執行紀錄（測試換成假的）
export async function handleReport(db, creds, args, ctx) {
  const action = args?.action
  if (!ACTIONS.has(action)) return problem(400, '請提供支援的週報操作')
  const log = ctx.log ?? ((line) => console.log(line))
  const logError = ctx.logError ?? ((...a) => console.error(...a))
  try {
    if (action === 'daily') return await daily({ db, ctx, creds, log, logError })

    if (!creds?.token) return problem(401, '請先登入')
    const who = await db.whoami(creds.token)
    if (!who?.person?.id || !who.client?.code) return problem(403, '請先登入或在頁首選身分')
    // PERM-02：只用登入者自己公司的代碼；args 裡寫別家的代碼不理
    const run = { db, mail: ctx.mail, creds, src: { token: creds.token }, code: who.client.code, role: who.role }

    if (action === 'quote_todos') return await quoteTodos(run)
    if (!['manager', 'gm'].includes(who.role)) return problem(403, '只有業務主管與總經理可以看主管週報')
    if (action === 'view') return await view(run, args)
    if (who.role !== 'manager') return problem(403, '只有業務主管可以產出或重寄週報')
    return action === 'generate' ? await generate(run) : await resend(run, args)
  } catch (error) {
    if (error?.status === 401) return problem(401, '登入已失效，請重新登入')
    if (error instanceof RuleError || error instanceof ReportSetupError) return problem(422, error.message)
    logError('weekly-report 處理失敗', error)
    return problem(500, '週報處理失敗，請稍後再試')
  }
}

// ---- view ----
async function view({ db, src, code, role }, args) {
  const [reports, baseDate] = await Promise.all([db.listReports(src, code), db.readBaseDate(src)])
  const wanted = args.report_id ?? reports[0]?.id ?? null
  const row = wanted ? await db.readReport(src, code, { id: wanted }) : null
  if (args.report_id && !row) return problem(404, '找不到這份週報')
  const mail = row ? await db.lastMail(src, code, row.id) : null
  return response(200, {
    ok: true, role, can_manage: role === 'manager', base_date: baseDate,
    reports: reports.map((r) => ({ id: r.id, base_date: r.base_date, label: rangeLabel({ start: r.range_start, end: r.range_end }) })),
    report: row ? {
      id: row.id, base_date: row.base_date, label: rangeLabel({ start: row.range_start, end: row.range_end }),
      content: row.content, text: reportText(row.content), sent: Boolean(row.mail_log_id), mail: mailOf(mail),
    } : null,
  })
}

// ---- generate、resend ----
async function generate({ db, mail, creds, src, code }) {
  const base = await db.readBaseDate(src)
  const [data, existing] = await Promise.all([db.loadData(src, code, base), db.readReport(src, code, { base_date: base })])
  return response(200, publishBody(await publish({ db, mail, creds, code, base, data, mode: 'button', existing })))
}

async function resend({ db, mail, creds, src, code }, args) {
  if (!args.report_id) return problem(400, '請指定要重寄的週報')
  const existing = await db.readReport(src, code, { id: args.report_id })
  if (!existing) return problem(404, '找不到這份週報')
  // CORE-05：用這份週報自己的基準日重算
  const data = await db.loadData(src, code, existing.base_date)
  return response(200, publishBody(await publish({ db, mail, creds, code, base: existing.base_date, data, mode: 'resend', existing })))
}

// ---- quote_todos（R-9）：和週報 ⑦ 同一支 classify，只留報價三類與寄送失敗（FUP-08，W01 照 mockup 列「寄送失敗」）----
// 追問類由 followup-manage 給 W01，這裡不帶，免得列兩次
async function quoteTodos({ db, src, code }) {
  const base = await db.readBaseDate(src)
  const data = await db.loadData(src, code)
  const rows = guard(() => classify(data, base)).filter((r) => QUOTE_CATEGORIES.has(r.category) || r.label === SEND_FAILED)
  return response(200, {
    ok: true, base_date: base,
    rows: rows.map(({ owner_id: ownerId, owner, category, label, case_no: caseNo, customer, date, todo }) => ({ owner_id: ownerId, owner, category, label, case_no: caseNo, customer, date, todo })),
  })
}

// ---- daily（R-8）：排程每天呼叫一次。逐家：每天檢查 → 寫一行執行紀錄 → 基準日是產出日才產出並寄出 ----
async function daily({ db, ctx, creds, log, logError }) {
  // 密鑰沒設定或不相同，一律擋下（PERM-02）；密鑰也交給寄信出口再比對一次
  const expected = ctx.expectedCronSecret?.()
  const allowed = typeof expected === 'string' && expected !== '' && typeof creds?.cronSecret === 'string' && await same(creds.cronSecret, expected)
  if (!allowed) return problem(403, '沒有權限')

  const results = []
  for (const code of await db.listClients()) {
    try {
      const { base_date: base, report_weekday: weekday } = await db.readClock(CRON_SRC, code)
      const isDay = isoWeekday(base) === weekday
      // 每天都照基準日讀追問分類：每日檢查包含追問到期與逾期（TECH-02、FUP-04；e-4 設計 A-135 R-1）
      const data = await db.loadData(CRON_SRC, code, base)
      const rows = guard(() => classify(data, base))
      const count = (category) => rows.filter((r) => r.category === category).length
      const counts = {
        expiring: count('快到期'), expired: count('已過期報價'), violation: count('違規'), // QUOTE-03、QUOTE-04、STG-04
        followup_overdue: count('追問逾期'), followup_due_today: count('今天到期'), // FUP-04
      }
      // 每天檢查的結果只寫執行紀錄，不存表（Q-121-1）
      log(`weekly-report daily｜基準日 ${base}｜公司 ${code}｜快到期 ${counts.expiring}、已過期 ${counts.expired}、違規 ${counts.violation}、追問逾期 ${counts.followup_overdue}、追問今天到期 ${counts.followup_due_today}｜${isDay ? '今天是週報產出日' : '今天不是週報產出日，不產出週報'}`)
      const result = { client_code: code, base_date: base, counts, generated: false, sent: false }
      if (isDay) {
        const existing = await db.readReport(CRON_SRC, code, { base_date: base })
        const out = await publish({ db, mail: ctx.mail, creds, code, base, data, mode: 'cron', existing })
        Object.assign(result, { generated: !out.skipped, sent: out.sent, mail_error: out.mail_error, ...(out.skipped ? { skipped: out.skipped } : {}) })
        if (out.mail_error) log(`weekly-report daily｜公司 ${code}｜週報寄送失敗：${out.mail_error.code}`)
      }
      results.push(result)
    } catch (error) {
      // 一家失敗不影響其他家；失敗原因寫進執行紀錄才查得到
      const known = error instanceof RuleError || error instanceof ReportSetupError
      if (!known) logError('weekly-report daily 處理失敗', code, error)
      const message = known ? error.message : '處理失敗，請看函式執行紀錄'
      log(`weekly-report daily｜公司 ${code}｜失敗：${message}`)
      results.push({ client_code: code, generated: false, sent: false, error: message })
    }
  }
  return response(200, { ok: true, results })
}
