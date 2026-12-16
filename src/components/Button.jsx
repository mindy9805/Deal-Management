// 按鈕（照 mockup js/app.js 的 btn()）。
// 有 to（站內網址）或 href（站外網址）而且沒有停用時，畫成連結；其他畫成一般按鈕。
import { Link } from 'react-router-dom'

// kind：primary 主要｜secondary 次要（預設）｜text 文字｜danger 危險
export default function Button({
  kind = 'secondary',
  to,
  href,
  disabled = false,
  onClick,
  iconBefore,
  iconAfter,
  type = 'button',
  className: extra,
  children,
  ...rest
}) {
  // 外面傳的 className 加在後面，不會蓋掉按鈕本身的樣式。
  const className = extra ? `cd-btn cd-btn-${kind} ${extra}` : `cd-btn cd-btn-${kind}`
  const inner = (
    <>
      {iconBefore}
      {children}
      {iconAfter}
    </>
  )
  if (to && !disabled) {
    return (
      <Link className={className} to={to} onClick={onClick} {...rest}>
        {inner}
      </Link>
    )
  }
  if (href && !disabled) {
    return (
      <a className={className} href={href} onClick={onClick} {...rest}>
        {inner}
      </a>
    )
  }
  return (
    <button type={type} className={className} disabled={disabled} onClick={onClick} {...rest}>
      {inner}
    </button>
  )
}
