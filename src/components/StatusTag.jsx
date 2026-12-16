// 標籤（照 mockup js/app.js 的 status()、tag()、tagCell()）。
// 語意狀態一律「圖示＋文字」：success 成功、warning 警示、danger 錯誤、info 資訊；
// 其他分類（例如案件階段）用中性標籤 neutral。
import Icon from './Icon.jsx'

// 表格裡常見的狀態文字 → 標籤顏色（mockup 2026-12-14 決定）。
// 錯誤＝逾期、必填缺漏；警示＝資料衝突、即將到期；資訊＝待確認、待核准；成功＝已確認、已核准。
const STATUS_KIND = {
  已逾期: 'danger',
  追問逾期: 'danger',
  已過期報價: 'danger',
  待補: 'danger',
  待補資料: 'danger',
  缺窗口信箱: 'danger',
  衝突: 'warning',
  快到期報價: 'warning',
  待指派: 'info',
  已核准: 'success',
  已整理: 'success',
  生效中: 'success',
  進行中: 'neutral',
  已略過: 'neutral',
  草稿: 'neutral',
  新案: 'neutral',
  既有: 'neutral',
  線索: 'neutral',
}

// 指定顏色的標籤。kind：success｜warning｜danger｜info｜neutral（預設 neutral）。
export function StatusTag({ kind = 'neutral', className: extra, children, ...rest }) {
  // 外面傳的 className 加在後面，不會蓋掉標籤本身的樣式。
  const add = extra ? ` ${extra}` : ''
  if (kind === 'neutral') {
    return (
      <span className={`cd-stage${add}`} {...rest}>
        {children}
      </span>
    )
  }
  return (
    <span className={`cd-status cd-status-${kind}${add}`} {...rest}>
      <Icon name={kind} />
      {children}
    </span>
  )
}

// 依文字自動選顏色；表裡沒有的文字（例如「—」）照文字顯示，不加標籤。
export function Tag({ text, ...rest }) {
  const kind = STATUS_KIND[text]
  if (!kind) return <>{text}</>
  return (
    <StatusTag kind={kind} {...rest}>
      {text}
    </StatusTag>
  )
}

// 一格放多個標籤加說明：parts 是陣列，字串直接顯示，{ tag: '衝突' } 轉成標籤。
// 例：<TagCell parts={[{ tag: '已整理' }, { tag: '衝突' }, '燈光 要 → 不要']} />
export function TagCell({ parts }) {
  if (!Array.isArray(parts)) return <Tag text={parts} />
  return (
    <span className="app-tagcell">
      {parts.map((p, i) => (typeof p === 'string' ? <span key={i}>{p}</span> : <Tag key={i} text={p.tag} />))}
    </span>
  )
}
