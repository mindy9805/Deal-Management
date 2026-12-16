// 試算參數變動判斷（PERM-04、INV-10；設計 R-10 第 4 步）：和目前生效版比，有變動就要總經理覆核才生效。
// 數值用文字比，不經過浮點（CALC-03 同樣的原則）。純 JavaScript：後端函式與 node --test 共用。

// 「0.10」「0.1」視為相同：去掉多餘的 0 與正負號
export function normalizeDecimal(text) {
  const s = String(text ?? '').trim()
  const m = s.match(/^(-?)(\d+)(?:\.(\d+))?$/)
  if (!m) return s
  const int = m[2].replace(/^0+(?=\d)/, '')
  const frac = (m[3] || '').replace(/0+$/, '')
  const body = frac ? `${int}.${frac}` : int
  return m[1] && body !== '0' ? `-${body}` : body
}

// oldParams、newParams：[{ code, value, … }]。回傳 [{ code, old, new }]：
// 改了值、新增（old 是 null）、刪除（new 是 null）都算；照新檔的順序，刪除的排最後。
// 還沒有生效版（第一次匯入）時沒有可比較的，回空陣列（AC-10：第一次匯入直接生效，推論）。
export function diffParams(oldParams, newParams) {
  if (!Array.isArray(oldParams)) return []
  const before = new Map(oldParams.map((p) => [p.code, p.value]))
  const after = new Map(newParams.map((p) => [p.code, p.value]))
  const changes = []
  for (const p of newParams) {
    if (!before.has(p.code)) changes.push({ code: p.code, old: null, new: p.value })
    else if (normalizeDecimal(before.get(p.code)) !== normalizeDecimal(p.value)) changes.push({ code: p.code, old: before.get(p.code), new: p.value })
  }
  for (const p of oldParams) {
    if (!after.has(p.code)) changes.push({ code: p.code, old: p.value, new: null })
  }
  return changes
}
