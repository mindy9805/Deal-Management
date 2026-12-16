// 試用客戶設定「人員」分頁的匯入檢查（CORE-02、CORE-07、PERM-04；設計 R-9、R-11；Q-042-1 選 A）。
// 只取本公司的列；有「系統角色」欄就用它，沒有就用「職務」（三種角色之一才帶入，其他擋下並列出列號）。
// 總經理列由總經理維護，業務主管匯入時略過；自己那一列不改系統角色（避免把自己鎖在外面）。
// 有任何錯誤就整份不寫入。檔案裡沒有的人不會被停用；已停用的人只更新資料、仍是停用，列出來（Q-044-2 選 A）。
// 純 JavaScript：後端函式與 node --test 共用。
import { cellText } from './config-book.js'

const ROLES = { 業務: 'sales', 業務主管: 'manager', 總經理: 'gm' }
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const SHEET = '人員'

// book：{ 分頁: [{ row, values }] }；clientCode：目前公司；existing：本公司現有人員 [{ email, system_role, active }]；
// selfEmail：匯入的人自己的信箱（展示帳號時是切換的身分）。
// 回傳 { ok, errors, upserts: [{ row, name, title, email, system_role }], skipped: [{ row, reason }], stillInactive: [{ row, name }], otherCompanyRows }
export function parseRoster(book, { clientCode, existing = [], selfEmail = null }) {
  const errors = []
  const add = (row, field, reason, suggestion) => errors.push({ sheet: SHEET, row, field, reason, suggestion })
  const rows = book[SHEET]
  if (!Array.isArray(rows)) {
    add(null, '分頁', `缺少分頁「${SHEET}」`, '請上傳試用客戶設定.xlsx（有「客戶」「人員」兩個分頁）')
    return { ok: false, errors, upserts: [], skipped: [], stillInactive: [], otherCompanyRows: 0 }
  }

  // 標題列：前 5 列裡有「客戶代碼」「姓名」「職務」「信箱」的那一列
  const need = ['客戶代碼', '姓名', '職務', '信箱']
  const h = rows.slice(0, 5).findIndex((r) => need.every((n) => r.values.some((v) => cellText(v) === n)))
  if (h < 0) {
    add(null, '標題列', `找不到標題列（要有${need.join('、')}）`, '照範本的標題列，不要改欄名')
    return { ok: false, errors, upserts: [], skipped: [], stillInactive: [], otherCompanyRows: 0 }
  }
  const header = rows[h].values.map(cellText)
  const col = (name) => header.indexOf(name)
  const roleCol = col('系統角色')

  const gmEmails = new Set(existing.filter((p) => p.system_role === 'gm').map((p) => p.email.toLowerCase()))
  const currentRole = new Map(existing.map((p) => [p.email.toLowerCase(), p.system_role]))
  const inactive = new Set(existing.filter((p) => p.active === false).map((p) => p.email.toLowerCase()))
  const self = selfEmail ? selfEmail.trim().toLowerCase() : null
  const upserts = []
  const skipped = []
  const stillInactive = []
  const seen = new Map()
  let otherCompanyRows = 0

  for (const r of rows.slice(h + 1)) {
    const v = (name) => cellText(r.values[col(name)])
    if (r.values.every((x) => cellText(x) === '')) continue
    if (v('客戶代碼') !== clientCode) {
      otherCompanyRows++ // R-11：只匯入本公司的列；別家的列不讀內容
      continue
    }
    const name = v('姓名')
    const title = v('職務')
    const email = v('信箱').toLowerCase()
    const roleText = roleCol >= 0 ? v('系統角色') : title
    const errorsBefore = errors.length

    if (!name) add(r.row, '姓名', '姓名是空的', '填上姓名')
    if (!email) add(r.row, '信箱', '信箱是空的（信箱就是登入帳號）', '填上信箱')
    else if (!EMAIL.test(email)) add(r.row, '信箱', `信箱「${email}」格式不對`, '改成像 name@example.com 的格式')
    else if (seen.has(email)) add(r.row, '信箱', `信箱和第 ${seen.get(email)} 列重複`, '同一個人只留一列')
    if (email) seen.set(email, seen.get(email) ?? r.row)

    if (!Object.hasOwn(ROLES, roleText)) {
      if (roleCol >= 0) add(r.row, '系統角色', `系統角色「${roleText}」不是業務、業務主管、總經理之一`, '系統角色只能填業務、業務主管、總經理')
      else add(r.row, '職務', `職務「${title}」不是業務、業務主管、總經理之一`, '加一欄「系統角色」，填這個人對應的業務、業務主管或總經理（CORE-07）')
    }
    if (errors.length > errorsBefore) continue

    const role = ROLES[roleText]
    if (role === 'gm' || gmEmails.has(email)) {
      skipped.push({ row: r.row, reason: '總經理列由總經理維護，匯入時略過' })
    } else if (email === self && role !== (currentRole.get(self) ?? 'manager')) {
      // 匯入的人是業務主管；自己那一列改角色會馬上被鎖在外面（PERM-04）
      skipped.push({ row: r.row, reason: '不能改自己的系統角色，這一列略過（請另一位業務主管改）' })
    } else {
      upserts.push({ row: r.row, name, title, email, system_role: role })
      if (inactive.has(email)) stillInactive.push({ row: r.row, name }) // CORE-07：停用不因匯入恢復
    }
  }
  return { ok: errors.length === 0, errors, upserts, skipped, stillInactive, otherCompanyRows }
}
