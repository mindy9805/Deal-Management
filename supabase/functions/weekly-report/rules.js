// 主管週報的規則（步驟 7-a、7-b；設計 A-120 R-1、R-3～R-6）：區間、①～⑨ 的內容與順序、⑦ 的分組排序、
// 報價快到期／已過期／違規、信件純文字。
// 規則：RPT-01（區間）、RPT-02、18.5（內容與順序）、RPT-03（業務要去做什麼）、RPT-04（每家一份）、RPT-05、RPT-06、RPT-07、
//       QUOTE-03、QUOTE-04（報價到期）、STG-04（違規）、CORE-01（提醒天數讀產業設定）、
//       STG-05、STG-06、FUP-09、INT-07、CORE-05（系統的今天＝基準日）、NFR-01（同一份資料同一個基準日，結果完全一樣）。
// 純函式：不讀資料庫、不用 AI、不看電腦時間；件數與金額都在這裡算，前端只顯示（CORE-03、SYS-INV-001、設計 INV-2）。
// 後端函式 weekly-report（Deno）與 node --test 共用，所以不 import 任何東西。
//
// 輸入 data（由 data.js 讀好；可以混了別家的資料，這裡只取 data.client_code 那一家，PERM-02、設計 INV-1）：
//   client_code, people, cases, quotes, approvals, audit_logs, mail_logs, materials, calc_results, industry_configs,
//   followup_todos（Mindy 4-b 的追問分類 [{ case_id, category, date, note }]；還沒接上時為 null，設計 R-6）,
//   holidays_last_date（假日表最後一天，沒有資料為 null）
// 欄位名照資料庫（cases、quotes、approvals、audit_logs、mail_logs、materials、calc_results）。
// data.js 要讀齊（不先依日期篩，因為 12 月在系統裡做的動作算基準日當天，Q-120-6）：
//   - cases：要讀 is_imported（資料庫 not null default false；待指派新案靠它排除匯入的舊案，STG-05）
//   - people：含已停用的人員（負責業務停用了，案件仍屬於他那一段）
//   - audit_logs：這一家 entity='cases' 的 status 與 manual 紀錄（② 本週成交／未成交結案、⑧ 人工操作）
//   - mail_logs：這一家有 case_id 的追問、催辦、報價信紀錄（含 error_code）
//   - 報價到期要的欄位（7-b，QUOTE-03、QUOTE-04）：cases.industry_config_id；quotes.valid_until、calc_result_id、summary；
//     calc_results.industry_config_id；industry_configs 的 id、client_code、content（只用 content.reminders）。
//     calc_results 要讀這一家的全部（至少每個報價 calc_result_id 指到的那幾筆，不能只讀本週）：
//     報價記了試算、資料裡卻找不到，整份週報會失敗（不默默改用別層設定）

const STAGES = ['可行性評估', '提案', '範圍確認', '議價', '簽約'] // STG-01
const OPEN = new Set(['進行中', '待補資料']) // RPT-05：未結案
const UNASSIGNED = '待指派' // RPT-03

// RPT-03：段內依急迫程度排
export const TODO_ORDER = Object.freeze(['違規', '追問逾期', '今天到期', '已過期報價', '快到期', '已回覆待更新', '補件與各種失敗'])
const RANK = new Map(TODO_ORDER.map((c, i) => [c, i]))
const FAILURES = '補件與各種失敗' // FUP-03、FUP-08、INT-08、CALC-09、SEC-01（可疑信）

// Mindy 4-b 的追問分類 → ⑦ 的類別與要做的事（設計 R-6；FUP-03～FUP-07）
const FOLLOWUP = {
  追問逾期: { category: '追問逾期', todo: '追問已逾期：寄逾期催辦信或打電話' }, // FUP-04、FUP-06
  今天到期: { category: '今天到期', todo: '追問今天到期：確認客戶有沒有回覆' }, // FUP-04
  已回覆待更新: { category: '已回覆待更新', todo: '客戶已回覆：更新需求單' }, // FUP-07
  電話補件: { category: FAILURES, todo: '打電話向客戶補件' }, // FUP-03
}

// 會列「寄送失敗」的信（FUP-08）；週報信不屬於任何案件，在 W09 的寄送紀錄看
const MAIL_KINDS = { followup: '追問信', overdue: '逾期催辦信', quote: '報價信' }
// 只有 Gmail 端的失敗才是「寄送失敗」；其他代碼是寄前就擋下，信沒有送出去（docs/寄信出口.md、FUP-08）
const isGmailFailure = (m) => m.status === 'failed' && String(m.error_code ?? '').startsWith('gmail_')
const NOT_IN_ROSTER = '（不在人員名單）'

// ---- 日期（字串 YYYY-MM-DD；用 UTC 算整數天數，不受電腦時區影響，NFR-01） ----
const DAY = 86400000
function dayMs(s) {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(String(s)) ? Date.parse(`${s}T00:00:00Z`) : NaN
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) throw new Error(`日期要是 YYYY-MM-DD：${s}`)
  return t
}
const toDay = (ms) => new Date(ms).toISOString().slice(0, 10)
const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`

// 系統裡動作的時間 → 台北日期（台灣沒有夏令時間，固定 +8）
function taipeiDate(ts) {
  const t = Date.parse(ts)
  if (Number.isNaN(t)) throw new Error(`看不懂的時間：${ts}`)
  return toDay(t + 8 * 3600000)
}
// Q-120-6、CORE-05：系統裡的動作用台北日期和基準日比，取較早那天（教學模式 12 月做的動作算基準日當天）
const effectiveDate = (ts, base) => {
  const d = taipeiDate(ts)
  return d < base ? d : base
}

// RPT-01：基準日往前 6 天到基準日（含頭尾，共 7 天）
export function reportRange(baseDate) {
  const end = dayMs(baseDate)
  return { start: toDay(end - 6 * DAY), end: toDay(end) }
}
export const rangeLabel = ({ start, end }) => `${md(start)}–${md(end)}`

const inRange = (d, r) => typeof d === 'string' && d >= r.start && d <= r.end

// 完整排序鍵用的比較（字串照字碼比，不用語系排序，Node 與 Deno 結果一樣；空值排最後，設計 INV-3）
function cmp(a, b) {
  if (a === b) return 0
  if (a === null || a === undefined) return 1
  if (b === null || b === undefined) return -1
  return a < b ? -1 : 1
}
const by = (...keys) => (x, y) => {
  for (const k of keys) {
    const c = cmp(k(x), k(y))
    if (c) return c
  }
  return 0
}

// 千分位（信件文字用；數字本身已經是程式算好的整數元）
const money = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

// ---- 讀出這一家的資料（PERM-02、RPT-04、設計 INV-1） ----
function scope(data, baseDate) {
  const code = data?.client_code
  if (typeof code !== 'string' || code === '') throw new Error('client_code 必填：週報一份只含一家（RPT-04）')
  const mine = (list) => (list ?? []).filter((x) => x.client_code === code)
  const cases = mine(data.cases)
  const caseById = new Map(cases.map((c) => [c.id, c]))
  const nameById = new Map(mine(data.people).map((p) => [p.id, p.name]))
  return {
    code,
    base: baseDate,
    range: reportRange(baseDate),
    cases,
    caseById,
    // 負責業務：沒有指派 → 待指派；有指派但名單裡找不到 → 照樣自成一段，不混進待指派（RPT-03）
    ownerOf: (c) => (c?.owner_person_id
      ? { id: c.owner_person_id, name: nameById.get(c.owner_person_id) ?? NOT_IN_ROSTER }
      : { id: null, name: null }),
    nameOf: (id) => (id ? nameById.get(id) ?? null : null),
    quotes: mine(data.quotes).filter((q) => caseById.has(q.case_id)),
    approvals: mine(data.approvals),
    audit: mine(data.audit_logs).filter((a) => a.case_id === null || a.case_id === undefined || caseById.has(a.case_id)),
    mailLogs: mine(data.mail_logs),
    materials: mine(data.materials),
    calcResults: mine(data.calc_results),
    configs: mine(data.industry_configs),
    // 追問分類沒有 client_code：只收這一家案件的列
    followups: data.followup_todos === null || data.followup_todos === undefined
      ? null
      : data.followup_todos.filter((f) => caseById.has(f.case_id)),
    holidaysLast: data.holidays_last_date ?? null,
  }
}

// STG-04：報價有寄出日、但沒有任何核准紀錄（含匯入的「匯入，無明細」）就是違規
const isViolation = (s, q) => !s.approvals.some((a) => a.quote_id === q.id && a.decision === 'approved')

// RPT-05：這一案「現在的狀態」是哪一天變成的。
// 系統裡改過狀態 → 最新那筆狀態異動紀錄（Q-120-6）；匯入後沒改過 → 追蹤表的最後更新日（STG-05）
function statusDate(s, c) {
  const logs = s.audit.filter((a) => a.entity === 'cases' && a.case_id === c.id && a.action === 'status' && a.to_value === c.status)
    .sort(by((a) => a.at, (a) => String(a.id ?? '')))
  if (logs.length) return effectiveDate(logs.at(-1).at, s.base)
  return c.is_imported ? c.last_updated_on ?? null : null
}

// ---- ⑦ 業務要去做什麼的每一列（RPT-03） ----
function row(s, c, category, label, date, todo, note = null) {
  const owner = c ? s.ownerOf(c) : { id: null, name: null }
  return {
    owner_id: owner.id,
    owner: owner.name,
    category,
    label,
    case_no: c?.case_no ?? null,
    customer: c?.customer_name ?? null,
    date,
    todo,
    note,
  }
}

// 追問四類：來自 Mindy 4-b 的追問分類，週報不自己算工作天與到期日（設計 R-6、Q-120-1）
function followupRows(s) {
  if (!s.followups) return []
  return s.followups.map((f) => {
    const m = FOLLOWUP[f.category]
    if (!m) throw new Error(`不認得的追問分類：${f.category}`)
    dayMs(f.date) // 日期要是 YYYY-MM-DD，否則整份週報產出失敗並說明，不猜（設計 R-6 介面）
    return row(s, s.caseById.get(f.case_id), m.category, f.category, f.date, m.todo, f.note ?? null)
  })
}

// ---- 報價三類：違規、已過期報價、快到期（7-b；QUOTE-03、QUOTE-04、STG-04；設計 R-4、R-5） ----
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// QUOTE-04、CORE-01：提醒天數讀這一版用的產業設定「提醒設定」quote_remind_days。
// 找設定版本的順序和 6-a 的 app.quote_valid_days()、quote-doc/data.js 相同（APV-08）：
// 試算記下的版本 → 改價時摘要記下的版本（要是 uuid）→ 案件的版本。只用這一家的設定（PERM-02）。
// 找不到或不是正整數（和 6-a 的有效天數同一個檢查）：整份週報產出失敗並說明，不自己補數字。
// 匯入的案件沒有設定版本：Eric 的 e-2f 補有效期限時要一併記下設定版本，否則這裡會失敗（設計 R-4、T-0）。
function remindDays(s, q, c) {
  const calc = q.calc_result_id ? s.calcResults.find((r) => r.id === q.calc_result_id) : null
  // 資料庫有外鍵，記了試算就一定有那一筆；找不到代表資料沒讀齊，不默默改用下一層設定
  if (q.calc_result_id && !calc) throw new Error(`找不到報價記下的試算結果：${c.case_no} 第 ${q.version_no} 版，週報無法產出`)
  const summaryId = UUID.test(String(q.summary?.industry_config_id ?? '')) ? q.summary.industry_config_id : null
  const configId = calc?.industry_config_id ?? summaryId ?? c.industry_config_id ?? null
  const config = configId ? s.configs.find((x) => x.id === configId) : null
  const reminders = Array.isArray(config?.content?.reminders) ? config.content.reminders : []
  const text = String(reminders.find((r) => r?.code === 'quote_remind_days')?.value ?? '').trim()
  if (!/^[0-9]{1,4}$/.test(text) || Number(text) <= 0) {
    throw new Error(`產業設定沒有正確的報價提醒天數（提醒設定 quote_remind_days）：${c.case_no} 第 ${q.version_no} 版，週報無法產出`)
  }
  return Number(text)
}

// 到基準日為止已寄出的版本（CORE-05：系統的今天＝基準日；基準日之後才寄的，在這個基準日還不存在）
const sentBy = (s, q) => typeof q.sent_on === 'string' && q.sent_on <= s.base

// STG-04：已寄出、沒有核准紀錄的報價，只要案子還沒結案就一直列，給業務主管決定後續；不擋、不改報價
function violationRows(s) {
  return s.quotes.filter((q) => sentBy(s, q) && OPEN.has(s.caseById.get(q.case_id).status) && isViolation(s, q))
    .map((q) => row(s, s.caseById.get(q.case_id), '違規', '違規', q.sent_on,
      `報價第 ${q.version_no} 版未核准就寄出：由業務主管決定後續`))
}

// QUOTE-04：只看「提案」階段、狀態「進行中」的案件，每案看最新一個已寄出的版本（寄出新版本，舊版就不列）。
//   有效期限前 quote_remind_days 天起到有效期限當天（含）→ 快到期；過了有效期限 → 已過期。
//   案子離開提案、結案或寄出新版本就不再列；不另做「已跟進」按鈕（Q-120-3）。不自動結案。
// QUOTE-03：有效期限讀存好的 valid_until（寄出時帶入）；匯入的還沒補（Eric e-2f）就不分類，
//   改列「報價沒有有效期限，無法判斷到期」，不自己補日期（設計 AC-12）
function expiryRows(s) {
  const latestSent = new Map()
  for (const q of s.quotes.filter((x) => sentBy(s, x)).sort(by((x) => x.case_id, (x) => x.version_no))) latestSent.set(q.case_id, q)
  const base = dayMs(s.base)
  const rows = []
  for (const q of latestSent.values()) {
    const c = s.caseById.get(q.case_id)
    if (c.stage !== '提案' || c.status !== '進行中') continue
    if (!q.valid_until) {
      rows.push(row(s, c, FAILURES, '報價沒有有效期限', null, `報價沒有有效期限，無法判斷到期（第 ${q.version_no} 版）：請補上有效期限`))
      continue
    }
    const until = dayMs(q.valid_until)
    if (base > until) {
      rows.push(row(s, c, '已過期報價', '已過期報價', q.valid_until, `報價已過有效期限：重新報價（開新版本）或結案`))
    } else if (base >= until - remindDays(s, q, c) * DAY) {
      rows.push(row(s, c, '快到期', '快到期', q.valid_until, `報價有效期限 ${md(q.valid_until)} 快到了：在期限前跟客戶確認`))
    }
  }
  return rows
}

function quoteRows(s) {
  return [...violationRows(s), ...expiryRows(s)]
}

// 待指派的新案（RPT-03、FUP-02）：不是匯入的、還沒結案、還沒指派負責業務，另列「待指派」一段，要業務主管去指派。
// 文件沒有定這一類在急迫順序的位置（mockup 的急迫欄是「—」），排在最後的「補件與各種失敗」（推論，設計 Q-127-1）
function unassignedRows(s) {
  return s.cases.filter((c) => !c.is_imported && OPEN.has(c.status) && !c.owner_person_id)
    .map((c) => row(s, c, FAILURES, '待指派新案', c.created_on ?? null, '業務主管指派負責業務（指派前不能寄追問信）'))
}

// 報價還沒送核（RPT-07：還沒送核的不算「等待核准」，列在業務要去做什麼）：未結案的案件，最新一版報價還是草稿。
// 已送核的在 ④；核完還沒寄的、已寄出的不是這一類。位置同上（推論，設計 Q-127-1）
function draftQuoteRows(s) {
  const latest = new Map()
  for (const q of [...s.quotes].sort(by((x) => x.case_id, (x) => x.version_no))) latest.set(q.case_id, q)
  return [...latest.values()]
    .filter((q) => q.status === 'draft' && OPEN.has(s.caseById.get(q.case_id).status))
    .map((q) => row(s, s.caseById.get(q.case_id), FAILURES, '報價未送核', null, `報價第 ${q.version_no} 版還沒送核：確認金額後送核`))
}

// 寄送失敗（FUP-08）：每案每種信看最新一次真的送到 Gmail 的結果（寄出成功，或 gmail_ 開頭的失敗），
// 最新一次是失敗才列；寄前就擋下的不算。已結案的不列。不自動重寄
function mailFailureRows(s) {
  const latest = new Map()
  const logs = s.mailLogs.filter((m) => MAIL_KINDS[m.kind] && s.caseById.has(m.case_id) && (m.status === 'sent' || isGmailFailure(m)))
    .sort(by((m) => m.sent_at, (m) => String(m.id ?? ''), (m) => m.status))
  for (const m of logs) latest.set(`${m.case_id}|${m.kind}`, m)
  return [...latest.values()]
    .filter((m) => isGmailFailure(m) && OPEN.has(s.caseById.get(m.case_id).status))
    .map((m) => row(s, s.caseById.get(m.case_id), FAILURES, '寄送失敗', effectiveDate(m.sent_at, s.base),
      `${MAIL_KINDS[m.kind]}寄送失敗（${m.error_code}）：確認信箱後手動重寄`))
}

// 素材讀取失敗（INT-08）：不屬於任何案件，放「待指派」那一段（設計假設）
function materialFailureRows(s) {
  return s.materials.filter((m) => m.status === 'failed').map((m) =>
    row(s, null, FAILURES, '讀取失敗', effectiveDate(m.uploaded_at, s.base),
      `素材「${m.file_name}」讀不進來（${m.error?.message ?? m.error?.code ?? '原因不明'}）：到處理失敗清單查看`))
}

// 可疑信（SEC-01）：負責業務查看後標「已處理」才解除；未處理、有案件、案件未結案的才列，寫案件與檔名。
// 文件沒有定這一類在急迫順序的位置，照「報價未送核」的前例放在最後的「補件與各種失敗」（推論，設計 A-166 S-2）
function suspiciousRows(s) {
  return s.materials
    .filter((m) => m.suspicious === true && !m.suspicious_handled_at && s.caseById.has(m.case_id) && OPEN.has(s.caseById.get(m.case_id).status))
    .sort(by((m) => m.material_date ?? '', (m) => m.file_name ?? '', (m) => String(m.id ?? '')))
    .map((m) => row(s, s.caseById.get(m.case_id), FAILURES, '可疑信', m.material_date ?? null,
      `素材「${m.file_name}」標為可疑：信中要求的事不照做，到進件匣查看後標「已處理」`))
}

// 試算失敗（CALC-09）：每案看最新一次試算，失敗才列；已結案的不列
function calcFailureRows(s) {
  const latest = new Map()
  const list = s.calcResults.filter((r) => s.caseById.has(r.case_id)).sort(by((r) => r.created_at, (r) => String(r.id ?? '')))
  for (const r of list) latest.set(r.case_id, r)
  return [...latest.values()]
    .filter((r) => r.status === 'failed' && OPEN.has(s.caseById.get(r.case_id).status))
    .map((r) => row(s, s.caseById.get(r.case_id), FAILURES, '試算失敗', effectiveDate(r.created_at, s.base), calcFailureTodo(s, r)))
}

// CALC-09：分兩種原因，決定誰去修。設定檔錯 → 寫設定檔名、分頁、列號，請匯入那一版的業務主管修；
// 需求單缺資料 → 寫缺的欄位代碼，業務補齊後重算，不提主管。分不出來的照原本寫法。
// config_error 由 data.js 用 calc/config-failure.js 的 isConfigError 標好（和 W01 主管待辦同一支判斷，NFR-01）。
function calcFailureTodo(s, r) {
  const e = r.error ?? {}
  const reason = e.reason ?? '原因不明'
  if (r.config_error === true) {
    const config = s.configs.find((c) => c.id === r.industry_config_id)
    const name = config?.config_name ? `${config.config_name}${config.version_no ? ` v${config.version_no}` : ''}` : e.config_name ?? '設定檔'
    const where = [e.sheet, e.row ? `第 ${e.row} 列` : '', e.code ? ` ${e.code}` : ''].join('')
    const manager = s.nameOf(config?.imported_by_person_id)
    return `設定檔錯誤（${name}${where ? `，${where}` : ''}：${reason}）：請匯入這份設定檔的業務主管${manager ? ` ${manager}` : ''}修正後重新匯入`
  }
  const fields = (e.missing_fields ?? []).filter(Boolean)
  if (fields.length || e.sheet === '需求欄位') {
    return `需求單資料不足（${fields.length ? `缺 ${fields.join('、')}` : reason}）：補齊需求單後重新試算`
  }
  return `試算失敗（${reason}）：修正後重新試算`
}

// RPT-03：先依負責業務（姓名，同名再依人員 id），待指派最後；段內依急迫程度 → 日期 → 案件編號（完整排序鍵，NFR-01）
const todoOrder = by(
  (x) => (x.owner_id === null ? null : x.owner),
  (x) => x.owner_id,
  (x) => RANK.get(x.category),
  (x) => x.date,
  (x) => x.case_no,
  (x) => x.label,
  (x) => x.todo,
  (x) => x.note,
)

function checkCategory(x) {
  if (!RANK.has(x.category)) throw new Error(`不認得的類別：${x.category}（只能是 ${TODO_ORDER.join('、')}）`)
  // 分段靠人員 id；沒有負責業務要明寫 null（待指派），漏了這個欄位會把業務的列分錯段
  if (x.owner_id === undefined) throw new Error('⑦ 的每一列都要有 owner_id（沒有負責業務時是 null）')
}

// ⑦ 的每一列，排好順序（W01 的報價三類之後也用這一支，設計 R-9）
export function classify(data, baseDate) {
  const s = scope(data, baseDate)
  const rows = [...quoteRows(s), ...followupRows(s), ...unassignedRows(s), ...draftQuoteRows(s), ...mailFailureRows(s), ...materialFailureRows(s), ...calcFailureRows(s), ...suspiciousRows(s)]
  rows.forEach(checkCategory)
  return rows.sort(todoOrder)
}

// RPT-03：依負責業務分段（用人員 id 分，同名的人不會併在一起），每人一段；
// 沒有負責業務的另列「待指派」，放最後，沒有就不顯示
export function groupTodos(rows) {
  rows.forEach(checkCategory)
  const groups = []
  for (const { owner_id: id, owner, ...rest } of [...rows].sort(todoOrder)) {
    const ownerId = id ?? null
    const last = groups.at(-1)
    if (!last || last.owner_id !== ownerId) groups.push({ owner_id: ownerId, owner: ownerId === null ? UNASSIGNED : owner, rows: [] })
    groups.at(-1).rows.push(rest)
  }
  return groups
}

// ---- 週報內容（RPT-02、18.5：①～⑨ 依序） ----
export function buildReport(data, baseDate) {
  const s = scope(data, baseDate)
  const { range: r } = s

  // ① 新進案件：不是匯入、建立日落在區間內（STG-05、INT-07：沒有就是 0 件）
  const newCases = s.cases.filter((c) => !c.is_imported && inRange(c.created_on, r)).sort(by((c) => c.case_no))

  // ② 各階段件數：只算未結案，五個階段都列（RPT-05）；另列本週成交、本週未成交結案
  const open = s.cases.filter((c) => OPEN.has(c.status))
  const closedThisWeek = (status) => s.cases.filter((c) => c.status === status && inRange(statusDate(s, c), r)).length

  // ③ 本週寄出報價：寄出日在區間內的每一個版本；寄送失敗沒有寄出日，不算（RPT-06、FUP-08）；違規照算並標出（STG-04）
  const sent = s.quotes.filter((q) => inRange(q.sent_on, r))
    .map((q) => {
      if (!Number.isSafeInteger(q.price_net)) throw new Error(`報價未稅金額要是整數元：${q.id}`)
      const c = s.caseById.get(q.case_id)
      return {
        case_no: c.case_no, customer: c.customer_name, version_no: q.version_no, quote_no: q.quote_no ?? null,
        sent_on: q.sent_on, price_net: q.price_net, violation: isViolation(s, q),
      }
    })
    .sort(by((x) => x.sent_on, (x) => x.case_no, (x) => x.version_no))

  // ④ 等待核准：已送核、還沒核完（RPT-07）
  const waiting = s.quotes.filter((q) => q.status === 'submitted')
    .map((q) => {
      const c = s.caseById.get(q.case_id)
      return { case_no: c.case_no, customer: c.customer_name, version_no: q.version_no, price_net: q.price_net }
    })
    .sort(by((x) => x.case_no, (x) => x.version_no))

  const rows = classify(data, baseDate)

  // ⑤ 已逾期的追問：窗口休假的註記照追問分類給的（FUP-04、FUP-06）；還沒接上 4-b 就照實寫（設計 R-6）
  const overdue = s.followups === null
    ? { connected: false, count: 0, items: [], text: '追問分類尚未接上' }
    : (() => {
        const items = rows.filter((x) => x.label === '追問逾期')
          .map((x) => ({ case_no: x.case_no, customer: x.customer, owner: x.owner, date: x.date, note: x.note }))
          .sort(by((x) => x.date, (x) => x.case_no))
        return { connected: true, count: items.length, items, text: null }
      })()

  // ⑥ 快到期的報價（QUOTE-04）：和 ⑦ 的快到期同一批（設計 R-4）
  const expiring = rows.filter((x) => x.category === '快到期')
    .map((x) => ({ case_no: x.case_no, customer: x.customer, owner: x.owner, date: x.date }))
    .sort(by((x) => x.date, (x) => x.case_no))

  // ⑧ 本週人工操作件數：補登填的完成日落在區間內（STG-06；日期認定同 ②，Q-120-6）
  const manual = s.audit.filter((a) => a.entity === 'cases' && a.action === 'manual' && inRange(effectiveDate(a.detail?.done_at ?? a.at, s.base), r))

  return {
    client_code: s.code,
    base_date: baseDate,
    range: { ...r, label: rangeLabel(r) },
    new_cases: { count: newCases.length, items: newCases.map((c) => ({ case_no: c.case_no, customer: c.customer_name })) },
    stages: {
      counts: STAGES.map((stage) => ({ stage, count: open.filter((c) => c.stage === stage).length })),
      won_this_week: closedThisWeek('已成交'),
      lost_this_week: closedThisWeek('未成交結案'),
    },
    sent_quotes: { count: sent.length, total_net: sent.reduce((n, x) => n + x.price_net, 0), items: sent },
    awaiting_approval: { count: waiting.length, items: waiting },
    overdue_followups: overdue,
    expiring_quotes: { count: expiring.length, items: expiring },
    todos: groupTodos(rows),
    manual_ops: { count: manual.length },
    // ⑨ 最後一行：假日表涵蓋到哪一天（FUP-09）
    holidays: s.holidaysLast
      ? { last_date: s.holidaysLast, text: `假日表涵蓋到 ${s.holidaysLast}` }
      : { last_date: null, text: '假日表還沒有資料' },
  }
}

// ---- 信件純文字（RPT-02、18.5 的順序；只排版，不再算任何數字） ----
export function reportText(c) {
  const L = []
  const caseText = (x) => [x.case_no, x.customer].filter(Boolean).join(' ')
  L.push(`主管週報 ${c.range.label}（基準日 ${c.base_date}）`, '')

  L.push(`① 新進案件：${c.new_cases.count} 件`)
  for (const x of c.new_cases.items) L.push(`   ${caseText(x)}`)

  const st = c.stages
  L.push(`② 各階段件數（未結案）：${st.counts.map((x) => `${x.stage} ${x.count}`).join('、')}；本週成交 ${st.won_this_week}、本週未成交結案 ${st.lost_this_week}`)

  L.push(`③ 本週寄出報價：${c.sent_quotes.count} 份，未稅合計 ${money(c.sent_quotes.total_net)} 元`)
  for (const x of c.sent_quotes.items) {
    L.push(`   ${md(x.sent_on)} ${caseText(x)} 第 ${x.version_no} 版 ${money(x.price_net)} 元${x.violation ? '（違規）' : ''}`)
  }

  L.push(`④ 等待核准的報價：${c.awaiting_approval.count} 件`)
  for (const x of c.awaiting_approval.items) L.push(`   ${caseText(x)} 第 ${x.version_no} 版 ${money(x.price_net)} 元`)

  const ov = c.overdue_followups
  if (!ov.connected) L.push(`⑤ 已逾期的追問：${ov.text}`)
  else {
    L.push(`⑤ 已逾期的追問：${ov.count} 件`)
    for (const x of ov.items) L.push(`   ${caseText(x)}（${x.owner ?? UNASSIGNED}）到期 ${md(x.date)}${x.note ? `；${x.note}` : ''}`)
  }

  L.push(`⑥ 快到期的報價：${c.expiring_quotes.count} 件`)
  for (const x of c.expiring_quotes.items) L.push(`   ${caseText(x)}（${x.owner ?? UNASSIGNED}）有效期限 ${md(x.date)}`)

  L.push('⑦ 業務要去做什麼')
  if (!c.todos.length) L.push('   沒有要做的事')
  for (const g of c.todos) {
    L.push(`   【${g.owner}】`)
    g.rows.forEach((x, i) => {
      const parts = [x.label, caseText(x) || null, x.date ? md(x.date) : null, x.todo, x.note].filter(Boolean)
      L.push(`   ${i + 1}. ${parts.join('｜')}`)
    })
  }

  L.push(`⑧ 本週人工操作：${c.manual_ops.count} 件`)
  L.push(`⑨ ${c.holidays.text}`)
  return `${L.join('\n')}\n`
}
