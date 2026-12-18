// FUP-03～FUP-07、RPT-03：一個案件在基準日屬於哪一種追問待辦。W01 今日待辦和主管週報共用，兩邊才不會各算各的（NFR-01）。
// 純函式：不讀資料庫、不看電腦時間。
import { addWorkdays, trackingStatus, uncoveredNote } from './workdays.js'
import { reminderDays, replyPending, vacationMessage } from './rules.js'

const OPEN = new Set(['進行中', '待補資料']) // RPT-05：未結案
// 週報 ⑦ 認得的名稱。期限待確認（due_unknown，只剩假日表完全沒資料或日期壞掉）不列；超出假日表的照算並加註（FUP-09）。
const CATEGORY = { overdue: '追問逾期', due_today: '今天到期', reply_pending: '已回覆待更新', phone: '電話補件' }

export function followupKinds({ c, last, requirement, days, baseDate, official, custom }) {
  const kinds = []
  if (last?.replied_on) {
    if (replyPending(last, requirement)) kinds.push({ kind: 'reply_pending', date: last.replied_on, note: null })
  } else if (last) {
    const due = last.due_date ?? addWorkdays(last.sent_on, days, official, custom)
    const kind = trackingStatus(due, baseDate, official, custom)
    // FUP-06：休假不暫停計算，只在逾期時加註。FUP-09：用到假日表外的日子時，註記排在前面
    const notes = [uncoveredNote(last.sent_on, due, official), kind === 'overdue' ? vacationMessage(c.note, baseDate) : null].filter(Boolean)
    if (kind !== 'waiting') kinds.push({ kind, date: due, note: notes.length ? notes.join('；') : null })
  }
  // FUP-03：沒有窗口信箱的待補案改用電話。日期用建案日，同一份資料結果固定
  if (c.owner_person_id && !c.contact_email && requirement?.lead_status === 'missing') {
    kinds.push({ kind: 'phone', date: c.created_on, note: null })
  }
  return kinds
}

// 每一案取最後一輪（seq 最大）和最新一版需求單，不依賴資料讀進來的順序
function latest(rows, field) {
  const result = new Map()
  for (const row of rows) if (!result.has(row.case_id) || row[field] > result.get(row.case_id)[field]) result.set(row.case_id, row)
  return result
}

// 回傳週報要的 [{ case_id, category, date, note }]（weekly-report/rules.js 的 followup_todos）
export function followupTodos({ cases, followups, requirements, configs, activeName, official, custom }, baseDate) {
  const lastByCase = latest(followups.filter((row) => row.sent_on), 'seq')
  const requirementByCase = latest(requirements, 'version_no')
  const configById = new Map(configs.map((config) => [config.id, { content: { reminders: config.reminders } }]))
  const active = configs.find((config) => config.status === 'active' && config.config_name === activeName)
  return cases.filter((c) => OPEN.has(c.status))
    .sort((a, b) => String(a.case_no).localeCompare(String(b.case_no)))
    .flatMap((c) => {
      const requirement = requirementByCase.get(c.id)
      const days = reminderDays(configById.get(requirement?.industry_config_id ?? c.industry_config_id ?? active?.id))
      return followupKinds({ c, last: lastByCase.get(c.id), requirement, days, baseDate, official, custom })
        .filter(({ kind }) => CATEGORY[kind])
        .map(({ kind, date, note }) => ({ case_id: c.id, category: CATEGORY[kind], date, note }))
    })
}
