// 身分切換［展示用］（照 mockup js/app.js 的 identitySelect()；DEMO-02）。
// groups：[{ label: '範例公司 A', options: [{ value, label, disabled }] }]，依試用客戶分組。
// compact 為 true 時是手機版頁首的短版。placeholder：還沒選身分時顯示的提示（value 是空字串時）。
// 這裡只負責下拉選單；切換後能看到哪些資料由列級權限決定（PERM-02），在步驟 1-a、1-b 做。
import { useId } from 'react'

export default function IdentitySwitch({ groups, value, onChange, placeholder, compact = false }) {
  const id = useId()
  return (
    <div className="cd-field">
      <label htmlFor={id}>{compact ? '身分：' : '身分切換［展示用］'}</label>
      <select id={id} className="cd-select" value={value} onChange={(e) => onChange && onChange(e.target.value)}>
        {placeholder && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {groups.map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.options.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {compact && <span>［展示用］</span>}
    </div>
  )
}
