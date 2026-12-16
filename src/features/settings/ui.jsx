// W10 各頁籤共用的小元件：提示框、讀取中、表單欄位（1-c）。讀資料與錯誤訊息在 data.js。
// 只給 W10 用，所以放 src/features/settings/；樣式用 Design System 的 class（cd-*、app-*）。
import { StatusTag } from '../../components/StatusTag.jsx'
import { cloneElement, isValidElement } from 'react'
import Icon from '../../components/Icon.jsx'

export function Notice({ kind = 'info', label, children }) {
  return (
    <div className="cd-notice" role={kind === 'danger' ? 'alert' : 'status'}>
      <StatusTag kind={kind}>{label}</StatusTag>
      {children && <p>{children}</p>}
    </div>
  )
}

export function Loading() {
  return (
    <div className="cd-loading" role="status">
      <Icon name="loading" />
      讀取中…
    </div>
  )
}

// 有標籤、錯誤訊息的欄位；children 是 input 或 select（id 要和 htmlFor 一樣）
export function Field({ id, label, error, hint, children }) {
  return (
    <div className="cd-field">
      <label htmlFor={id}>{label}</label>
      {isValidElement(children) && error ? cloneElement(children, { 'aria-describedby': `${id}-error` }) : children}
      {hint && <p className="app-sm app-muted">{hint}</p>}
      {error && (
        <p className="cd-field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  )
}
