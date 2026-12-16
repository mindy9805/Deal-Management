// W10 設定的規則：頁籤、誰能改哪一列、輸入檢查（PERM-04、設計 R-9、INV-9；1-c）。
// 只決定畫面怎麼顯示；真正擋資料的是資料庫的列級權限與觸發器 app.guard_people_gm()（1-a）。
// 不做金額計算（CORE-03）：這裡只把使用者輸入的百分比、千分位換成資料庫的格式。
import { pathOf } from '../../lib/roles.js'

// 頁籤（設計「W10 設定」表；mockup w10.js）。who：哪個角色能開；其他角色反灰（盤點 A11）。
const TABS = [
  { key: 'configs', label: '產業設定檔', who: ['manager', 'gm'] },
  { key: 'people', label: '試用客戶設定與人員名單', who: ['manager'] },
  { key: 'aliases', label: '公司別名', who: ['manager'] },
  { key: 'holidays', label: '假日表與自訂放假日', who: ['manager'] },
  { key: 'thresholds', label: '核准門檻', who: ['gm'], managerLabel: '核准門檻（唯讀）' },
  { key: 'system', label: '系統設定', who: ['manager'] },
]
const DEFAULT_TAB = 'configs' // 兩個角色預設都開產業設定檔（mockup）

// 網址的 ?tab= 不能開（反灰、打錯、沒給）時回到預設頁籤
export function resolveTab(role, requested) {
  const tab = TABS.find((t) => t.key === requested)
  return tab && tab.who.includes(role) ? tab.key : DEFAULT_TAB
}

// 給 Tabs 元件的 items（頁籤用網址 ?tab= 切換，設計「路由表」）
export function tabsFor(role, current) {
  const selected = resolveTab(role, current)
  return TABS.map((t) => {
    const allowed = t.who.includes(role)
    const label = role === 'manager' && t.managerLabel ? t.managerLabel : t.label
    return allowed
      ? { key: t.key, label, selected: t.key === selected, to: `${pathOf('w10')}?tab=${t.key}` }
      : { key: t.key, label, selected: false, disabled: true }
  })
}

// ---- 人員名單（R-9、PERM-04、CORE-07） ----

export const ROLE_LABELS = { sales: '業務', manager: '業務主管', gm: '總經理' }

// 業務主管維護人員名單，但總經理那一列只有總經理能改（A-024）
export function canEditPerson(role, person) {
  return role === 'manager' && person.system_role !== 'gm'
}

// 自己那一列不能改系統角色、不能停用（PERM-04）：改了會馬上被鎖在外面，
// 最後一位業務主管這樣做，全公司就沒人能維護人員名單（總經理也被觸發器擋），只能從後端救。
// 改的人一定是使用中的業務主管，所以鎖住自己這一列，公司就一定還有一位業務主管。
export function lockedFields(person, me) {
  return person.id && me?.id && person.id === me.id ? ['system_role', 'active'] : []
}

// 業務主管不能把任何人（包括自己）改成總經理（A-024）
export function roleOptions(role) {
  const values = role === 'manager' ? ['sales', 'manager'] : []
  return values.map((value) => ({ value, label: ROLE_LABELS[value] }))
}

const blank = (v) => typeof v !== 'string' || v.trim() === ''
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// 回傳 { 欄位: 錯誤訊息 }，沒錯誤是空物件。信箱小寫由資料庫觸發器處理。
export function validatePerson(p) {
  const errors = {}
  if (blank(p.name)) errors.name = '請填姓名'
  if (blank(p.email)) errors.email = '請填信箱（登入帳號）'
  else if (!EMAIL.test(p.email.trim())) errors.email = '信箱格式不對'
  if (!Object.hasOwn(ROLE_LABELS, p.system_role)) errors.system_role = '系統角色只能選業務、業務主管、總經理'
  return errors
}

// ---- 公司別名（INT-04） ----

export function validateAlias(a) {
  const errors = {}
  if (blank(a.canonical_name)) errors.canonical_name = '請填正式名稱'
  if (blank(a.alias)) errors.alias = '請填別名'
  else if (!blank(a.canonical_name) && a.alias.trim() === a.canonical_name.trim()) errors.alias = '別名和正式名稱一樣，不用另外加'
  return errors
}

// 資料庫一個別名一列；畫面依正式名稱分組
export function groupAliases(rows) {
  const map = new Map()
  for (const r of rows) {
    if (!map.has(r.canonical_name)) map.set(r.canonical_name, [])
    map.get(r.canonical_name).push(r)
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'zh-Hant'))
    .map(([canonical_name, list]) => ({ canonical_name, rows: list }))
}

// ---- 假日表（FUP-05） ----

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function isRealDate(s) {
  const m = typeof s === 'string' && s.match(ISO_DATE)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
}

export function validateCustomHoliday(h) {
  return isRealDate(h.date) ? {} : { date: '請選一個日期' }
}

// 官方日曆 is_holiday：2＝放假、0＝上班；畫面只列放假的日子
export function officialHolidays(rows) {
  return rows.filter((r) => Number(r.is_holiday) === 2).sort((a, b) => a.date.localeCompare(b.date))
}

// 官方假日表涵蓋到哪一天（FUP-09：超過就只跳週末並標註）
export function coverageEnd(rows) {
  return rows.reduce((max, r) => (max === null || r.date > max ? r.date : max), null)
}

// ---- 核准門檻（APV-02、APV-03） ----

// 把小數點往左或往右移 shift 位，用字串做，避開浮點誤差（CALC-03 同樣的原則）
function shiftDecimal(text, shift) {
  const [int, frac = ''] = text.split('.')
  let digits = int + frac
  let point = int.length + shift
  if (point <= 0) {
    digits = '0'.repeat(1 - point) + digits
    point = 1
  }
  if (point > digits.length) digits += '0'.repeat(point - digits.length)
  const head = digits.slice(0, point).replace(/^0+(?=\d)/, '')
  const tail = digits.slice(point).replace(/0+$/, '')
  return tail ? `${head}.${tail}` : head
}

// 「15」「15%」「14.96」→「0.15」「0.15」「0.1496」；不合法或超出 0～100 回 null
export function percentToDecimal(input) {
  const s = String(input ?? '').trim().replace(/%$/, '').trim()
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  const value = shiftDecimal(s, -2)
  return Number(value) > 1 ? null : value
}

// 0.15 →「15」：顯示用
export function decimalToPercent(value) {
  if (value === null || value === undefined || value === '') return ''
  const s = String(value)
  return /^\d+(\.\d+)?$/.test(s) ? shiftDecimal(s, 2) : ''
}

// 「2,000,000」→ 2000000；不是正整數回 null
export function parseAmount(input) {
  const s = String(input ?? '').trim()
  if (!/^\d{1,3}(,\d{3})*$|^\d+$/.test(s)) return null
  const n = Number(s.replace(/,/g, ''))
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

// ---- 系統設定（FLOW-03、RPT-01）：值和資料庫的檢查條件一致 ----

export const SEND_MODE_OPTIONS = [
  { value: 'preview', label: '預覽後寄出' },
  { value: 'auto', label: '自動寄出' },
]

// 測試信箱模式（DEMO-01、NFR-04）：照系統設定顯示；資料庫規定一定是開
export const testModeLabel = (on) => (on ? '開' : '關')

export const WEEKDAY_OPTIONS = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'].map((label, i) => ({ value: i + 1, label }))
