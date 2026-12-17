// W03 案件清單的顯示規則：把資料庫存好的案件、需求單、異動紀錄變成畫面文字。
// 規則：INT-05（新案＝不在案件追蹤表；既有＝上線時匯入）、FUP-02（新案先待指派）、LEAD-01、LEAD-02（判定用後端存好的結果）、
// STG-05（既有案件有一筆「系統匯入」紀錄）、INT-04（搜尋含公司別名）。只顯示，不計算金額（CORE-03）。
import { dateShort, dateTime } from '../../lib/format.js'

const LEAD = { lead: '線索', missing: '待補' }

// 判定：取最新一版需求單後端存好的 lead_status（LEAD-01、LEAD-02）。既有案件不判定（STG-05）；還沒有需求單顯示「—」
export function leadText(c, reqs) {
  if (c.is_imported) return '—'
  const latest = reqs.filter((r) => r.case_id === c.id).reduce((a, b) => (!a || b.version_no > a.version_no ? b : a), null)
  return LEAD[latest?.lead_status] ?? '—'
}

// 下一步：只寫規則算得出的。新案沒有負責業務時，要等業務主管指派（FUP-02）；其他情況這一步還不顯示
export function nextText(c) {
  if (!c.owner_person_id && !c.is_imported) return '等業務主管指派負責業務'
  return '—'
}

// 既有案件的「系統匯入」紀錄（STG-05）：讀異動紀錄 action=import 那一筆
export function importNote(c, audits) {
  if (!c.is_imported) return null
  const log = audits.find((a) => a.case_id === c.id && a.action === 'import')
  return log ? `${log.detail?.operator ?? '系統匯入'} ${dateShort(log.at)}` : '系統匯入紀錄找不到'
}

// 一列一件案件，新案排前面（INT-05），同類依案件編號
export function caseRows({ cases, people, audits, reqs }) {
  const nameOf = (id) => people.find((p) => p.id === id)?.name
  const names = Object.fromEntries(people.map((p) => [p.id, p.name]))
  // 最近一筆指派或改派紀錄（STG-03）
  const lastOwnerLog = (c) => {
    const log = audits.filter((a) => a.case_id === c.id && a.action === 'owner').reduce((a, b) => (!a || b.at > a.at ? b : a), null)
    return log ? ownerLogText({ ...log, acting: names[log.acting_person_id] }, names) : null
  }
  return [...cases]
    .sort((a, b) => Number(a.is_imported) - Number(b.is_imported) || a.case_no.localeCompare(b.case_no))
    .map((c) => ({
      ...c,
      kind: c.is_imported ? '既有' : '新案',
      owner: (c.owner_person_id && nameOf(c.owner_person_id)) || (c.owner_person_id ? '—' : '待指派'),
      lead: leadText(c, reqs),
      next: nextText(c),
      importNote: importNote(c, audits),
      ownerLog: lastOwnerLog(c),
    }))
}

// 篩選與搜尋。filters：{ kind, stage, lead, owner（'none'＝待指派）, q }；aliases：[{ customer_name, alias }]（INT-04）
export function filterCases(rows, filters, aliases = []) {
  const q = filters.q?.trim().toLowerCase()
  const hit = (r) => {
    if (!q) return true
    const names = [r.case_no, r.customer_name, ...aliases.filter((a) => a.customer_name === r.customer_name).map((a) => a.alias)]
    return names.some((n) => n?.toLowerCase().includes(q))
  }
  return rows.filter(
    (r) =>
      (!filters.kind || r.kind === filters.kind) &&
      (!filters.stage || r.stage === filters.stage) &&
      (!filters.lead || r.lead === filters.lead) &&
      (!filters.owner || (filters.owner === 'none' ? !r.owner_person_id : r.owner_person_id === filters.owner)) &&
      hit(r),
  )
}

export function ownerOptions(people) {
  return [{ value: '', label: '全部（含待指派）' }, { value: 'none', label: '待指派' }, ...people.map((p) => ({ value: p.id, label: p.name }))]
}

export function listSummary(rows) {
  const fresh = rows.filter((r) => !r.is_imported)
  return `共 ${rows.length} 件：新案 ${fresh.length} 件（待指派 ${fresh.filter((r) => !r.owner_person_id).length} 件）、既有案件 ${rows.length - fresh.length} 件`
}

// ── 指派與改派負責業務（FUP-02、PERM-03、STG-03）：寫入由資料庫函式 assign_case_owner 做，這裡只決定畫面 ──
const CLOSED = ['已成交', '未成交結案'] // STG-02：結案的不再指派

// 按鈕文字；不能指派時回 null。只有業務主管能指派與改派（FUP-02、PERM-03）
export function assignAction(role, c) {
  if (role !== 'manager' || CLOSED.includes(c.status)) return null
  return c.owner_person_id ? '改派' : '指派'
}

// 可以選的人：同公司在職的業務與業務主管，扣掉目前的負責業務（資料庫會再檢查一次）
export const assignChoices = (people, c) => people.filter((p) => p.active && ['sales', 'manager'].includes(p.system_role) && p.id !== c.owner_person_id)

// 異動紀錄 action=owner 寫成白話（STG-03）。log：{ from_value, to_value, acting, at }；nameOf：人員代碼 → 姓名
export function ownerLogText(log, nameOf) {
  const who = (id) => nameOf[id] ?? '已移除的人員'
  const what = log.from_value ? `從 ${who(log.from_value)} 改派給 ${who(log.to_value)}` : `指派給 ${who(log.to_value)}`
  return `${dateTime(log.at)} ${log.acting ?? '系統'} ${what}`
}
