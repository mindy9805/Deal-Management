// W09 主管週報：把後端 weekly-report 的回應轉成畫面要的資料（步驟 7-c，T-8）。
// 規則：RPT-01～RPT-07、RPT-03（業務要去做什麼）、RPT-04（每家一份）、DEMO-01、FLOW-03、FUP-04、FUP-06、FUP-08、FUP-09、STG-04、STG-06、INT-07、PERM-01、CORE-03
// 只轉換、只排版：件數、金額、日期、順序都是後端算好存好的（CORE-03、SYS-INV-001、設計 INV-2），這裡不做任何加減乘除。
import { dateFull, dateShort, money } from '../../lib/format.js'

const list = (items) => items.join('、')
const caseText = (x) => [x.case_no, x.customer].filter(Boolean).join(' ')

// W09 的寄送紀錄提示框（RPT-04、DEMO-01、FUP-08）
function noticeOf(report) {
  const mail = report.mail
  if (!mail) return { kind: 'info', title: '寄送紀錄', text: '這份週報還沒有寄出紀錄。' }
  if (mail.status === 'sending') {
    return { kind: 'warning', title: '寄送紀錄', text: '這封週報信正在寄，或上次的結果還不確定。先不要再寄，請系統管理員查寄件備份。' }
  }
  if (mail.status === 'failed') {
    const reason = mail.error ?? '這封信沒有寄出去'
    return { kind: 'warning', title: '寄送紀錄', text: `寄送失敗（${mail.error_code ?? '原因不明'}）：${reason}。確定沒有寄出，請找系統管理員，修好後按「重寄」；系統不會自動重寄。` }
  }
  const copy = mail.cc.length ? `，原副本 ${list(mail.cc)}` : ''
  return {
    kind: 'info', title: '寄送紀錄',
    text: `已寄出（${dateShort(mail.sent_on)}）。原收件人 ${list(mail.to)}${copy}。測試信箱模式：實際寄到 ${list(mail.actual_to)}。`,
  }
}

// ①～⑥：每項一行，下面可以展開幾列明細
function linesOf(c) {
  const sentItems = c.sent_quotes.items.map((x) => `${dateShort(x.sent_on)} ${caseText(x)} 第 ${x.version_no} 版 ${money(x.price_net)} 元${x.violation ? '（違規）' : ''}`)
  const overdue = c.overdue_followups
  return [
    { key: 'n1', rule: 'RPT-02、INT-07', text: `① 新進案件：${c.new_cases.count} 件`, items: c.new_cases.items.map(caseText) },
    {
      key: 'n2', rule: 'RPT-05',
      text: `② 各階段件數（未結案）：${list(c.stages.counts.map((x) => `${x.stage} ${x.count}`))}；本週成交 ${c.stages.won_this_week}、本週未成交結案 ${c.stages.lost_this_week}`,
      items: [],
    },
    { key: 'n3', rule: 'RPT-06、STG-04', text: `③ 本週寄出報價：${c.sent_quotes.count} 份，未稅合計 ${money(c.sent_quotes.total_net)} 元`, items: sentItems },
    {
      key: 'n4', rule: 'RPT-07', text: `④ 等待核准的報價：${c.awaiting_approval.count} 件`,
      items: c.awaiting_approval.items.map((x) => `${caseText(x)} 第 ${x.version_no} 版 ${money(x.price_net)} 元`),
    },
    overdue.connected
      ? {
          key: 'n5', rule: 'FUP-04、FUP-06', text: `⑤ 已逾期的追問：${overdue.count} 件`,
          items: overdue.items.map((x) => `${caseText(x)}（${x.owner ?? '待指派'}）到期 ${dateShort(x.date)}${x.note ? `；${x.note}` : ''}`),
        }
      : { key: 'n5', rule: 'FUP-04', text: `⑤ 已逾期的追問：${overdue.text}`, items: [] },
    {
      key: 'n6', rule: 'QUOTE-04', text: `⑥ 快到期的報價：${c.expiring_quotes.count} 件`,
      items: c.expiring_quotes.items.map((x) => `${caseText(x)}（${x.owner ?? '待指派'}）有效期限 ${dateShort(x.date)}`),
    },
  ]
}

// ⑦ 業務要去做什麼：後端已經依負責業務分段、段內依急迫程度排好，照順序攤平成表格列（RPT-03）
function todosOf(c) {
  const rows = c.todos.flatMap((g) => g.rows.map((x, i) => ({
    key: `${g.owner_id ?? 'unassigned'}-${i}-${x.case_no ?? ''}-${x.label}`,
    owner: g.owner, urgency: x.label, caseLabel: caseText(x), unassigned: g.owner_id === null,
    todo: x.note ? `${x.todo}（${x.note}）` : x.todo,
  })))
  return { title: '業務要去做什麼', rows, empty: rows.length ? null : '這週沒有要做的事' }
}

// body：後端 view 的回應。busy：處理中（產出、重寄都不能再按，避免連按寄兩封）
export function buildW09({ body, busy = false }) {
  const report = body.report
  const canManage = body.can_manage === true
  const locked = report?.mail?.status === 'sending'
  const lockedReason = locked ? '上一次寄信的結果還不確定，請系統管理員確認後再按' : null
  const buttons = {
    generate: { visible: canManage, enabled: !busy && !locked, kind: report ? 'secondary' : 'primary', label: '產出週報', reason: lockedReason },
    resend: { visible: canManage && Boolean(report), enabled: !busy && !locked, label: '重寄', reason: lockedReason },
    download: { visible: Boolean(report), enabled: Boolean(report), label: '下載' },
  }
  const range = {
    selectedId: report?.id ?? null,
    options: body.reports.map((r) => ({ id: r.id, label: `${r.base_date.slice(0, 4)}/${r.label}`, selected: r.id === report?.id })),
  }
  const base = { canManage, range, buttons } // 基準日由頁首顯示，這裡不重複（CORE-05）
  if (!report) return { ...base, empty: '這週還沒有產出週報', notice: null, lines: [], todos: null, line8: null, line9: null, download: null }

  const c = report.content
  return {
    ...base,
    empty: null,
    notice: noticeOf(report),
    lines: linesOf(c),
    todos: todosOf(c),
    line8: { key: 'n8', rule: 'STG-06', text: `⑧ 本週人工操作：${c.manual_ops.count} 件` },
    line9: { key: 'n9', rule: 'FUP-09', text: c.holidays.last_date ? `⑨ 假日表涵蓋到 ${dateFull(c.holidays.last_date)}` : `⑨ ${c.holidays.text}` },
    download: { fileName: `主管週報_${report.base_date}.txt`, text: report.text },
  }
}

// 按「產出週報」「重寄」後要顯示的訊息（R-7、FUP-08）
export function describePublish(result) {
  if (!result.ok) return { kind: 'error', text: result.error }
  const { sent, already_sent: already, mail_error: mailError } = result.data
  if (mailError) {
    return mailError.unknown
      ? { kind: 'warning', text: `週報已產出，但寄信結果不確定：${mailError.message}。先不要再寄，請找系統管理員查寄件備份。` }
      : { kind: 'warning', text: `週報已產出，但寄送失敗：${mailError.message}` }
  }
  if (already) return { kind: 'info', text: '這一份已經寄過，只更新了內容；要再寄請按「重寄」。' }
  return sent
    ? { kind: 'success', text: '週報已產出並寄出（測試信箱模式：實際寄到組內測試信箱）。' }
    : { kind: 'info', text: '週報已更新。' }
}
