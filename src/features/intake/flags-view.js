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

const by = (name, at) => [name ?? '業務', at ? dateTime(at) : ''].filter(Boolean).join(' ')

// 換窗口那一半的狀態（SEC-03）；這封信沒有換窗口要求時回 null
export function swapStatus(m) {
  if (!m.contact_change) return null
  if (m.contact_decision === 'changed') return { kind: 'success', text: `已確認換窗口：${by(m.decided_by?.name, m.contact_decided_at)}` }
  if (m.contact_decision === 'kept') return { kind: 'info', text: `查證後不換：${by(m.decided_by?.name, m.contact_decided_at)}` }
  if (!m.case_id) return { kind: 'warning', text: '先指定歸戶' }
  return { kind: 'warning', text: '換窗口待查證' }
}

export function flagStatus(m) {
  if (!m.suspicious) return swapStatus(m)
  if (m.suspicious_handled_at) return { kind: 'success', text: `已處理：${by(m.handled_by?.name, m.suspicious_handled_at)}` }
  if (!m.case_id) return { kind: 'warning', text: '先指定歸戶' }
  return { kind: 'danger', text: '待處理' }
}

// 只有這個案件的負責業務能按；畫面只決定要不要給按鈕，資料庫會再檢查一次（PERM-03）
const owns = (m, cases, personId, role) => ['sales', 'manager'].includes(role) && Boolean(personId) && cases.some((c) => c.id === m.case_id && c.owner_person_id === personId)

export const canHandle = (m, cases, personId, role) => Boolean(m.suspicious) && !m.suspicious_handled_at && owns(m, cases, personId, role)

export const canDecide = (m, cases, personId, role) => Boolean(m.contact_change) && !m.contact_decision && owns(m, cases, personId, role)

// 可以選的新信箱：程式從信裡抓到的，扣掉目前的窗口信箱（SEC-03）
export function newAddressChoices(m, caseRow) {
  const current = String(caseRow?.contact_email ?? '').toLowerCase()
  return (m.contact_change?.emails ?? []).filter((email) => email.toLowerCase() !== current)
}

// 按下「確認換窗口」（changed）或「不換」（kept）前要齊的東西；齊了回 null（SEC-03）
export function decisionProblem({ decision, email, checkedAt, result, phone }) {
  if (!checkedAt) return '請填查證時間'
  if (!String(result ?? '').trim()) return '請填查證結果'
  if (decision !== 'changed') return null
  if (!phone) return '找不到原窗口的電話，請先到需求單補上'
  if (!email) return '請選新的信箱'
  return null
}

// datetime-local 欄位沒有時區；系統一律用台北時間顯示，存的時候也當台北時間（NFR-01）
export const taipeiTime = (local) => `${local}:00+08:00`

// 需求單的電話欄位可能寫了不只一支。資料庫只比對過第一支（連續 8 碼以上），畫面也只給那一支，
// 免得信裡給的號碼跟著被當成原電話（SEC-03）
export function originalNumber(shown) {
  if (!shown) return null
  return String(shown).normalize('NFKC').match(/(?:\+|\()?\d[\d ()-]{6,}\d/)?.[0] ?? String(shown)
}
