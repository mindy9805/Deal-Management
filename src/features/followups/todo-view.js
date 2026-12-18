// W01 今日待辦的分組與排序（PRD 18.5、RPT-03、PERM-03）。純函式：件數與日期都用後端給的（CORE-03）。

// RPT-03：物件的順序就是急迫程度，畫面照這個順序分表
export const CATEGORIES = {
  violation: '違規', overdue: '追問逾期', due_today: '今天到期', quote_expired: '已過期報價', quote_due: '快到期報價',
  reply_pending: '已回覆，待更新需求單', phone: '業務電話補件', send_failed: '寄送失敗', due_unknown: '期限待確認',
  suspicious: '可疑信', requirement: '待確認需求單', negotiation: '議價中',
}
// QUOTE-04、STG-04：週報後端 quote_todos 的分類。date 在違規是寄出日，其他兩類是有效期限；寄送失敗另外認（FUP-08）
const QUOTE_KINDS = { 違規: 'violation', 已過期報價: 'quote_expired', 快到期: 'quote_due' }

// FUP-08：寄送失敗的說明以信的種類開頭（weekly-report/rules.js mailFailureRows），報價信回 W07，追問與催辦回 W05
const kindOf = (row) => (row.label === '寄送失敗' ? 'send_failed' : QUOTE_KINDS[row.category])

export function quoteItems(rows) {
  return rows.filter(kindOf).map((row, index) => {
    const kind = kindOf(row)
    if (kind === 'send_failed') {
      return {
        id: `${row.case_no}:${kind}:${index}`, kind, page: String(row.todo).startsWith('報價信') ? 'w07' : 'w05',
        case_no: row.case_no, customer_name: row.customer, owner_id: row.owner_id, owner: row.owner, note: row.todo, sent_on: row.date,
      }
    }
    return {
      id: `${row.case_no}:${kind}:${index}`, kind, page: 'w07',
      case_no: row.case_no, customer_name: row.customer, owner_id: row.owner_id, owner: row.owner, note: row.todo,
      ...(kind === 'violation' ? { sent_on: row.date } : { due_date: row.date }),
    }
  })
}

const METRICS = ['overdue', 'due_today', 'reply_pending', 'phone']
const priority = new Map(Object.keys(CATEGORIES).map((kind, index) => [kind, index]))
const urgency = (a, b) => (priority.get(a.kind) ?? 99) - (priority.get(b.kind) ?? 99)
  || String(a.due_date ?? '').localeCompare(String(b.due_date ?? ''))
  || a.case_no.localeCompare(b.case_no)

// DEMO-02：展示帳號的身分各視窗共用。別處切換後，後端照新身分回資料（總經理是 actions，業務與主管是 items），
// 和這個畫面的角色對不上就不能拿來畫。
export const fitsRole = (todo, role) => Array.isArray(role === 'gm' ? todo.actions : todo.items)

export function todoView({ data, role, personId, scope }) {
  // PERM-03：業務預設看自己的，可切到全公司
  const mine = role === 'sales' && scope === 'mine'
  const items = [...data.items, ...data.quote_items]
    .filter((item) => !mine || item.owner_id === personId)
    .sort(urgency)

  const groups = new Map()
  for (const item of items) {
    if (role === 'manager' && !item.owner_id) continue // RPT-03：主管的未指派案件只列在「待指派新案」
    const key = item.owner_id ?? 'unassigned'
    if (!groups.has(key)) groups.set(key, { key, name: mine ? null : item.owner ?? '待指派', items: [] })
    groups.get(key).items.push(item)
  }

  // SEC-01：還沒指派的案件收到可疑信，沒有負責業務可通知，主管要在待指派區看到
  const flagged = new Map(items.filter((item) => item.kind === 'suspicious').map((item) => [item.case_no, item.note]))

  return {
    items,
    groups: [...groups.values()].sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), 'zh-TW')),
    counts: Object.fromEntries(METRICS.map((kind) => [kind, items.filter((item) => item.kind === kind).length])),
    unassigned: data.unassigned.map((row) => ({ ...row, suspicious: flagged.get(row.case_no) ?? null })),
  }
}
