// 線索／待補判定（LEAD-01、LEAD-02；設計 R-8、R-7）。補完預設值之後再判。
// 規則：標「窗口」「啟動時間」「預算」的欄位都有值，而且必填欄位都有值 → 線索；否則 → 待補資料。
// 約值、選項外、待確認都算有值；必填的是否欄位沒提到不預設「否」；值是 0 也算有值。
// `missing` 存 [{field_code, name, lead_key, reason}]，步驟 4 的追問信直接用。
// 選項外的值被設定檔公式引用時，另列 `blockers` 擋住試算（REQ-14），判定不變。
// 只看設定檔，不看產業名稱或欄位代碼（CORE-01、INV-5）。純 JavaScript：後端函式（Deno）與 node --test 共用。

// 有值：有數字、日期、文字，或被歸為選項外（REQ-14）
export function isFilled(f) {
  if (!f) return false
  if (f.off_option) return true
  return f.value !== null && f.value !== undefined && f.value !== ''
}

// schema：buildSchema 的結果；fields：{ 欄位代碼: 欄位物件 }
export function judge(schema, fields) {
  const missing = []
  const blockers = []
  for (const def of schema.fields) {
    const f = fields[def.code]
    if ((def.required || def.lead_key) && !isFilled(f)) {
      const reason = f && f.missing_reason ? `缺${f.missing_reason}` : f && f.unreadable ? '原句看不懂，請業務填' : '素材沒有提到'
      missing.push({ field_code: def.code, name: def.name, lead_key: def.lead_key || '', reason })
    }
    if (f && f.off_option && schema.referenced.has(def.code)) {
      blockers.push({ field_code: def.code, name: def.name, reason: '客戶的說法在選項外，而且試算公式會用到這一欄，要先歸類才能試算' })
    }
  }
  return { verdict: missing.length === 0 ? 'lead' : 'incomplete', missing, blockers }
}
