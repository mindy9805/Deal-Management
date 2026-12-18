// EXT-01、INT-10：W02 的「客戶回信」卡片（wireframe wf02）。只顯示，收信由後端做。
import Button from '../../components/Button.jsx'
import { Notice } from '../settings/ui.jsx'

export default function ReplyPanel({ lastFetchedText, intervalText, busy, disabled, note, result, onFetch }) {
  return (
    <section className="cd-card app-stack-sm" aria-labelledby="w02-reply" data-rule="EXT-01、INT-10">
      <h2 id="w02-reply" className="app-h3">客戶回信</h2>
      <div className="app-row"><Button kind="primary" disabled={busy || disabled} onClick={onFetch}>{busy ? '收取中' : '收取回信'}</Button></div>
      {note && <p className="app-sm app-muted">{note}</p>}
      {result && <Notice kind={result.kind} label="收信結果">{result.text}</Notice>}
      <p className="app-sm">{lastFetchedText ? `最後收信 ${lastFetchedText}` : '還沒收過信'}</p>
      {intervalText && <p className="app-sm">排程：{intervalText}（設定值）</p>}
    </section>
  )
}
