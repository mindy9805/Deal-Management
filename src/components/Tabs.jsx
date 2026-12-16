// 頁籤（照 mockup js/app.js 的 tabs()）。
// items：[{ key, label, selected, disabled, to }]
// 有 to 的頁籤會換頁；沒有 to 的按下去呼叫 onSelect(key)。
import { Link } from 'react-router-dom'

export default function Tabs({ items, onSelect, ...rest }) {
  return (
    <div className="app-tabs" role="tablist" {...rest}>
      {items.map((t) => {
        const selected = t.selected ? 'true' : 'false'
        if (t.disabled) {
          return (
            <span key={t.key} className="app-tab" role="tab" aria-selected="false" aria-disabled="true">
              {t.label}
            </span>
          )
        }
        if (t.to) {
          return (
            <Link key={t.key} className="app-tab" role="tab" aria-selected={selected} to={t.to}>
              {t.label}
            </Link>
          )
        }
        return (
          <button
            key={t.key}
            type="button"
            className="app-tab"
            role="tab"
            aria-selected={selected}
            onClick={() => onSelect && onSelect(t.key)}
          >
            {t.label}
          </button>
        )
      })}
    </div>
  )
}
