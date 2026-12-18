// RPT-03、FUP-03～FUP-07：給主管週報讀追問分類要的資料。只讀一家公司（PERM-02、RPT-04）。
import { configNameOf } from '../config-import/config-book.js'
import { followupTodos } from './classify.js'
import { shiftDay } from './workdays.js'

const PAGE = 500 // 和 W01 的讀法相同，超過接著讀（NFR-01：不能少讀）

// list(table, params) 回傳一頁資料列；用登入權杖還是排程金鑰由呼叫的人決定
export async function readFollowupTodos(list, code, baseDate) {
  const all = async (table, params) => {
    const rows = []
    for (let offset = 0; ; offset += PAGE) {
      const page = await list(table, { order: 'id', ...params, limit: String(PAGE), offset: String(offset) })
      rows.push(...page)
      if (page.length < PAGE) return rows
    }
  }
  const mine = { client_code: `eq.${code}` }
  const [cases, followups, requirements, configs, clients] = await Promise.all([
    all('cases', { ...mine, status: 'in.(進行中,待補資料)', select: 'id,case_no,owner_person_id,contact_email,note,status,created_on,industry_config_id' }),
    all('followups', { ...mine, sent_on: 'not.is.null', select: 'id,case_id,seq,sent_on,due_date,replied_on,reply_version_no,requirement_version_id,is_imported' }),
    all('requirement_versions', { ...mine, select: 'id,case_id,industry_config_id,version_no,lead_status' }),
    all('industry_configs', { ...mine, select: 'id,config_name,status,reminders:content->reminders' }),
    list('clients', { code: `eq.${code}`, select: 'config_file', order: 'code', limit: '1' }),
  ])
  const start = followups.reduce((date, row) => (row.sent_on < date ? row.sent_on : date), baseDate)
  const and = `(date.gte.${start},date.lte.${shiftDay(baseDate, 370)})`
  const [holidays, custom] = await Promise.all([
    all('holidays', { select: 'date,is_holiday', and, order: 'date' }),
    all('client_holidays', { ...mine, select: 'date', and, order: 'date' }),
  ])
  return followupTodos({
    cases, followups, requirements, configs,
    activeName: configNameOf(clients[0]?.config_file),
    official: new Map(holidays.map((row) => [row.date, row.is_holiday])),
    custom: new Set(custom.map((row) => row.date)),
  }, baseDate)
}
