// W02 上方三塊：上傳區、處理進度、客戶回信（INT-11、TECH-03、EXT-01；wireframe wf02）。
import { useRef } from 'react'
import Button from '../../components/Button.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { dateTime } from '../../lib/format.js'

export default function UploadPanel({ clientName, progress, busy, unfinished, onFiles, onResume }) {
  const input = useRef(null)
  const take = (fileList) => {
    const files = [...fileList]
    if (files.length && !busy) onFiles(files)
    if (input.current) input.current.value = '' // 選同一個檔案也能再上傳一次
  }
  const percent = progress?.total ? `${Math.round((progress.done / progress.total) * 100)}%` : '0%'
  return (
    <div className="app-grid-4">
      <section className="app-upload app-span-2" aria-label="上傳素材" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); take(e.dataTransfer.files) }}>
        <div className="app-row"><StatusTag>人工操作</StatusTag></div>
        <label htmlFor="w02-upload">拖曳檔案到這裡，或</label>
        <input id="w02-upload" ref={input} type="file" multiple accept=".txt,.eml" disabled={Boolean(busy)} onChange={(e) => take(e.target.files)} />
        <p className="app-muted">支援 .txt（錄音逐字稿、業務筆記）與 .eml（客戶來信），每份 1 MB 以內；其他格式列入處理失敗</p>
        <p className="app-muted">上傳後歸屬：{clientName}（頁首的試用客戶）</p>
      </section>
      <section className="cd-card app-stack-sm" aria-labelledby="w02-progress">
        <h2 id="w02-progress" className="app-h3">處理進度</h2>
        {progress ? (
          <>
            <p className="app-sm">最近一次上傳 {progress.total} 份（{dateTime(progress.uploaded_at)}）</p>
            <div className={progress.done === progress.total ? 'cd-progress is-complete' : 'cd-progress'} role="img" aria-label={`${progress.done}／${progress.total} 完成`}>
              <span style={{ '--progress-demo': percent }} />
            </div>
            <p className="app-sm">{progress.done}／{progress.total} 完成</p>
          </>
        ) : (
          <p className="app-sm app-muted">還沒有上傳過素材</p>
        )}
        {busy && <p className="app-sm" role="status">{busy}</p>}
        {!busy && unfinished > 0 && <div className="app-row"><Button onClick={onResume}>繼續處理（剩 {unfinished} 份）</Button></div>}
      </section>
      <section className="cd-card app-stack-sm" aria-labelledby="w02-reply">
        <h2 id="w02-reply" className="app-h3">客戶回信</h2>
        <div className="app-row"><Button kind="primary" disabled>收取回信</Button></div>
        <p className="app-sm app-muted">還沒開放</p>
      </section>
    </div>
  )
}
