// 試算失敗是不是設定檔的錯（步驟 8 8-h）。CALC-09、PERM-04、NFR-01。純函式：不讀寫資料庫。
// 注意：前端 W06（src/features/calc/w06-view.js）與週報（weekly-report/data.js）也 import 這個檔案，只能放純 JavaScript，不能用 Deno 專用的東西。

// 引擎記下的每個問題都有分頁名；只有「需求欄位」是需求單缺資料，其他分頁（衍生計算、計價項目、試算參數、範圍項目）是設定檔的錯。
export const isConfigError = (error) => Boolean(error?.sheet && error.sheet !== '需求欄位') || (error?.problems ?? []).some((p) => p.sheet !== '需求欄位')

// R-2：上一次試算因設定檔錯誤失敗、用的就是現在綁的版本、而且同名設定已有別的生效版 → 重新整理時改用生效版。
// 算成功過的案件不換版（NFR-01）。
export const shouldUpgrade = ({ calc, boundId, activeId }) => Boolean(activeId) && activeId !== boundId
  && calc?.status === 'failed' && calc.industry_config_id === boundId && isConfigError(calc.error)

// R-1：今日待辦要列的案件。cases＝進行中案件；calcs＝試算紀錄（新到舊）。
// 匯入那一版的人是在職的業務主管 → 只給他看；匯入者空的、停用或已不是主管 → 這家每位業務主管都看得到。
export function configFailureRows({ cases, calcs, configs, people }, meId) {
  const latest = new Map()
  for (const c of calcs) if (!latest.has(c.case_id)) latest.set(c.case_id, c)
  return cases.flatMap((k) => {
    const calc = latest.get(k.id)
    if (calc?.status !== 'failed' || !isConfigError(calc.error)) return []
    const config = configs.find((c) => c.id === calc.industry_config_id)
    const importer = people.find((p) => p.id === config?.imported_by_person_id)
    if (importer?.active && importer.system_role === 'manager' && importer.id !== meId) return []
    const e = calc.error
    return [{
      case_no: k.case_no, customer_name: k.customer_name,
      config: config ? `${config.config_name} v${config.version_no}` : e.config_name ?? '—',
      where: [e.sheet, e.row ? `第 ${e.row} 列` : '', e.code ? ` ${e.code}` : ''].join(''),
      reason: e.reason,
    }]
  })
}
