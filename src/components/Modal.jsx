// 對話框（照 mockup js/app.js 的 modal()）。
// open 為 true 時打開；按「關閉」、按 Esc 都會呼叫 onClose，由畫面把 open 改回 false。
// size：預設（一般寬度）或 'md'（較寬）。footer：底部按鈕。
import { useEffect, useId, useRef } from 'react'
import Button from './Button.jsx'

export default function Modal({ open, title, size, onClose, footer, children, ...rest }) {
  const ref = useRef(null)
  const titleId = useId()

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className={size === 'md' ? 'cd-modal app-modal-md' : 'cd-modal'}
      aria-labelledby={titleId}
      onClose={() => onClose && onClose()}
      {...rest}
    >
      <div className="app-modal-head">
        <h2 id={titleId}>{title}</h2>
        <Button kind="text" onClick={() => ref.current && ref.current.close()}>
          關閉
        </Button>
      </div>
      <div className="cd-modal-body">{children}</div>
      {footer && <div className="app-modal-foot">{footer}</div>}
    </dialog>
  )
}
