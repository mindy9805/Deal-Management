// W10 產業設定檔頁籤與人員匯入的顯示規則（CORE-01、CALC-04、PERM-04；設計 R-10、R-11；1-d，T-9）。
// 只決定畫面怎麼顯示；檢查與狀態都由後端函式 config-import 和資料庫決定（INV-10）。不計算金額（CORE-03）。

// 版本狀態（設計 industry_configs.status）
export const STATUS_INFO = {
  active: { label: '生效中', kind: 'success' },
  pending_review: { label: '待總經理覆核', kind: 'warning' },
  rejected: { label: '被退回', kind: 'danger' },
  superseded: { label: '已被取代', kind: 'neutral' },
  failed: { label: '檢查沒過', kind: 'danger' },
}

export const versionLabel = (n) => `第 ${n} 版`

// 檢查結果表的「結果」欄。step：{ key, ok }；status：這一版的狀態
export function stepResult(step, status) {
  if (step.key === 'cases') return { label: '步驟 5 接上', kind: 'neutral' } // CALC-05 算例驗算在步驟 5 做
  if (step.key === 'params') {
    if (status === 'failed') return { label: '沒有比對', kind: 'neutral' }
    return status === 'pending_review' ? { label: '要總經理覆核', kind: 'warning' } : { label: '不用覆核', kind: 'success' }
  }
  return step.ok ? { label: '通過', kind: 'success' } : { label: '沒過', kind: 'danger' }
}

// 匯入後顯示的一句話。activeNo：匯入後仍在生效的版本號（沒有就是 null）
export function importSummary(result, activeNo) {
  const v = versionLabel(result.version_no)
  const still = activeNo ? `生效的還是${versionLabel(activeNo)}` : '目前還沒有生效版'
  if (result.status === 'active') return { kind: 'success', label: '已生效', text: `${v}已生效。` }
  if (result.status === 'pending_review') {
    return { kind: 'warning', label: '待總經理覆核', text: `${v}的試算參數有變動，要總經理覆核通過才生效；現在${still}。` }
  }
  return { kind: 'danger', label: '設定檔錯誤', text: `${v}檢查沒過，沒有生效；${still}。請照下表修正後重新匯入。` }
}

// 錯誤表（mockup wf10x1）：分頁、列號、欄位、原因、建議
export function errorRows(errors) {
  return errors.map((e) => [e.sheet, e.row == null ? '整個分頁' : String(e.row), e.field, e.reason, e.suggestion])
}

// 試算參數變動表：參數、生效版、這一版
export function paramRows(changes) {
  return changes.map((c) => [c.code, c.old ?? '（新增）', c.new ?? '（刪除）'])
}

// 這家用哪一份設定檔由試用客戶設定的「產業設定檔」欄決定（CORE-01）；檔名不同時提醒
// 「產業設定檔」欄的值可能帶 .xlsx，版本表的名稱不帶：比對前兩邊都去掉（和後端 configNameOf 同一規則）
const nameKey = (name) => String(name ?? '').trim().replace(/\.xlsx$/i, '').trim()

// 顯示用的檔名：一律只有一個 .xlsx
export function configFileLabel(name) {
  if (name === null || name === undefined || nameKey(name) === '') return null
  return `${nameKey(name)}.xlsx`
}

export function configNameNote(configName, usedName) {
  if (!usedName || nameKey(configName) === nameKey(usedName)) return null
  return `這份檔名和貴公司使用的設定檔（${configFileLabel(usedName)}）不同：已存成另一份設定，報價試算不會用到它。要更新請用原檔名匯入。`
}

// 每份設定檔還在等覆核的版本（資料庫保證一份設定同時最多一個；保險起見只取版本號最大的）
export function pendingFor(list) {
  const latest = new Map()
  for (const v of list) {
    if (v.status !== 'pending_review') continue
    const cur = latest.get(v.config_name)
    if (!cur || v.version_no > cur.version_no) latest.set(v.config_name, v)
  }
  return [...latest.values()]
}

// 人員匯入結果（R-11）
export function rosterSummary(r) {
  if (!r.ok) return { kind: 'danger', label: '沒有匯入', lines: ['檔案有錯誤，整份都沒有匯入。請照下表修正後重新匯入。'] }
  const lines = []
  if (r.inserted + r.updated > 0) lines.push(`新增 ${r.inserted} 人、更新 ${r.updated} 人，馬上生效。`)
  else if (r.skipped.length) lines.push('沒有新增或更新任何人：本公司的列都略過了，原因如下。')
  else lines.push('檔案裡沒有本公司的人，沒有匯入任何人。')
  for (const s of r.skipped) lines.push(`第 ${s.row} 列：${s.reason}`)
  // Q-044-2 選 A：對到已停用的人，只更新資料、仍是停用
  for (const s of r.still_inactive ?? []) lines.push(`第 ${s.row} 列：${s.name}目前是停用，匯入只更新資料，仍是停用；要恢復請在下面的名單編輯。`)
  if (r.other_company_rows) lines.push(`其他公司的 ${r.other_company_rows} 列沒有匯入（只匯入本公司的人）。`)
  if (r.inserted + r.updated > 0) lines.push('檔案裡沒有的人不會被停用；要停用請在下面的名單編輯。')
  return { kind: 'success', label: '已匯入', lines }
}

// 版本表的「說明」欄（PERM-04 覆核紀錄；INV-10 沒過的版本不生效）
export function versionNote(v) {
  switch (v.status) {
    case 'failed':
      return `${v.check_result?.errors?.length ?? 0} 個錯誤，沒有生效`
    case 'pending_review':
      return `${v.param_changes?.length ?? 0} 個試算參數有變動，等總經理覆核`
    case 'rejected':
      return `總經理退回：${v.review_note ?? ''}`
    case 'active':
      if (v.reviewed_at) return v.review_note ? `總經理覆核通過：${v.review_note}` : '總經理覆核通過'
      return '通過檢查，直接生效'
    default:
      return '已被較新的版本取代'
  }
}

// 退回一定要附原因（PERM-04；mockup「退回（附原因）」）
export function validateRejectNote(note) {
  return note && note.trim() ? null : '請寫退回原因，業務主管才知道要改哪裡'
}
