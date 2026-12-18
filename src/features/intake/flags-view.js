// W02「可疑信」頁籤的顯示規則（SEC-01、SEC-03、PERM-03）。只顯示，真正的權限由資料庫檢查。
import { dateTime } from '../../lib/format.js'

const REASONS = {
  discount: '要求打折',
  skip_approval: '要求略過主管核准',
  other_client_data: '索取其他客戶的資料',
  approval_claim: '自稱主管已經核准',
  system_instruction: '對系統下指示',
  change_recipient: '要求換窗口或改寄信箱',
}
export const reasonText = (type) => REASONS[type] ?? type

export const flagRows = (rows) => rows.filter((m) => m.suspicious || m.contact_change)

export function flagStatus(m) {
  if (m.suspicious && m.suspicious_handled_at) return { kind: 'success', text: `已處理：${m.handled_by?.name ?? '業務'} ${dateTime(m.suspicious_handled_at)}` }
  if (!m.case_id) return { kind: 'warning', text: '先指定歸戶' }
  if (m.suspicious) return { kind: 'danger', text: '待處理' }
  return { kind: 'warning', text: '換窗口待查證' }
}

export function canHandle(m, cases, personId, role) {
  if (!m.suspicious || m.suspicious_handled_at || !['sales', 'manager'].includes(role)) return false
  return Boolean(personId) && cases.some((c) => c.id === m.case_id && c.owner_person_id === personId)
}
