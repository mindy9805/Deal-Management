/* 階段與異動紀錄卡（步驟 6-d，T-11；結案在步驟 9 補做）：給 W04 引用
   用法：<StageMarks caseNo={caseNo} />（整張卡）；W04 已經有自己的異動紀錄，用
         <StageMarks caseNo={caseNo} showHistory={false} onChanged={reload} />，只放按鈕，標記或結案後通知 W04 重讀。
   規則：STG-01（後三段業務標記、依序）、STG-02（成交→已成交；任何階段都可以結案，寫未成交原因）、STG-03（異動紀錄只能新增）、
         PERM-02、PERM-03、FLOW-02（結案是人工操作）、DEMO-02
   - 版面照 mockup w04 的「階段與異動紀錄」區塊；「改派負責業務」不在這張卡。
   - 每個按鈕都先跳確認框；真正的檢查在後端 mark_case_stage、close_case，被擋下時照實顯示後端的原因。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '../../components/Button.jsx'
import Modal from '../../components/Modal.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { dateTime } from '../../lib/format.js'
import { supabase } from '../../lib/supabase.js'
import { useSession } from '../../lib/session.js'
import { buildStageMarks, closeCase, loadStageMarks, markStage, reasonError } from './stage-marks.js'

export default function StageMarks({ caseNo, showHistory = true, onChanged }) {
  const { person } = useSession()
  const personId = person?.id ?? null
  // 讀到的結果連同它屬於哪個案件、哪個身分一起存；換案件或換身分（DEMO-02）時舊結果不算數
  const key = `${caseNo}|${personId}`
  const keyRef = useRef(key)
  useEffect(() => {
    keyRef.current = key
  }, [key])
  const [entry, setEntry] = useState({ key: null, error: null, data: null })
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(null)
  const [closing, setClosing] = useState(false) // 結案對話框開著
  const [reason, setReason] = useState('')
  const [reasonTouched, setReasonTouched] = useState(false)
  const [message, setMessage] = useState(null)

  const fetchData = useCallback(
    () => (supabase ? loadStageMarks({ client: supabase, caseNo }) : Promise.resolve({ ok: false, error: '尚未連上資料庫，請檢查設定' })),
    [caseNo],
  )

  useEffect(() => {
    let active = true
    fetchData().then((r) => {
      if (!active) return
      setEntry({ key, error: r.ok ? null : r.error, data: r.ok ? r.data : null })
      setMessage(null)
    })
    return () => {
      active = false
    }
  }, [fetchData, key])

  const loading = entry.key !== key
  const data = loading ? null : entry.data
  const view = data ? buildStageMarks({ ...data, personId, busy }) : null

  // 標記或結案：送出 → 重讀 → 顯示結果 → 通知外面（W04）重讀
  async function run(job, failText, okText) {
    setBusy(true)
    setMessage(null)
    let result
    try {
      result = await job()
    } catch {
      result = { ok: false, error: failText }
    }
    // 途中換了案件或身分（DEMO-02）：新的結果由上面的 useEffect 讀，這裡不寫回舊的，免得卡在「載入中」
    const reread = keyRef.current === key ? await fetchData() : null
    if (reread && keyRef.current === key) {
      setEntry({ key, error: reread.ok ? null : reread.error, data: reread.ok ? reread.data : null })
      setMessage(result.ok ? { ok: true, text: okText(result.data) } : { ok: false, text: result.error })
    }
    setBusy(false)
    if (result.ok) onChanged?.()
  }

  function confirmMark() {
    const button = asking
    setAsking(null)
    return run(
      () => markStage({ client: supabase, caseId: data.caseRow.id, toStage: button.to }),
      '階段標記失敗，請稍後再試',
      (d) => `已標記為「${d.stage}」`,
    )
  }

  function openClose() {
    setReason('')
    setReasonTouched(false)
    setClosing(true)
  }

  function confirmClose() {
    setReasonTouched(true)
    if (reasonError(reason)) return
    setClosing(false)
    return run(
      () => closeCase({ client: supabase, caseId: data.caseRow.id, reason }),
      '結案失敗，請稍後再試',
      () => '已結案（未成交）',
    )
  }

  const reasonProblem = reasonTouched ? reasonError(reason) : null

  const body = (
    <>
      {loading && <p className="app-sm app-muted">載入中…</p>}
      {!loading && entry.error && <p className="app-sm" role="alert">{entry.error}</p>}
      {view && (
        <>
          {showHistory && (
            <>
              <p className="app-sm" data-rule="STG-01">目前階段：{view.stage}｜狀態：{view.status}</p>
              <div className="cd-timeline" data-rule="STG-03">
                {view.history.length === 0 && <div className="cd-list-row app-sm">還沒有異動紀錄</div>}
                {view.history.map((h) => (
                  <div key={h.id} className="cd-list-row app-sm">
                    <span>{dateTime(h.at)} {h.actor}</span>
                    <span>{h.text}</span>
                  </div>
                ))}
              </div>
              <p className="app-sm app-muted" data-rule="STG-03">紀錄只能新增、不能修改</p>
            </>
          )}
          <div className="app-row" data-rule="STG-01、PERM-03">
            {view.buttons.map((b) => (
              <Button key={b.to} disabled={!b.enabled} onClick={() => setAsking(b)}>{b.label}</Button>
            ))}
          </div>
          {view.hint && <p className="app-sm app-muted">{view.hint}</p>}
          <div className="app-row" data-rule="STG-02、PERM-03、FLOW-02">
            <Button disabled={!view.close.enabled} onClick={openClose}>{view.close.label}</Button>
            <StatusTag>人工操作</StatusTag>
          </div>
          {view.close.reason && <p className="app-sm" data-rule="STG-02">未成交原因：{view.close.reason}</p>}
          {view.close.hint && <p className="app-sm app-muted">{view.close.hint}</p>}
          {message && (
            <div className={`cd-notice${message.ok ? '' : ' cd-notice-warning'}`} role={message.ok ? 'status' : 'alert'}>
              <StatusTag kind={message.ok ? 'success' : 'danger'}>{message.ok ? '完成' : '沒有完成'}</StatusTag>
              <p>{message.text}</p>
            </div>
          )}
          <p className="app-sm app-muted" data-rule="STG-01">{view.note}</p>
        </>
      )}
      <Modal
        open={asking !== null}
        title="階段標記"
        onClose={() => setAsking(null)}
        footer={<Button kind="primary" onClick={confirmMark} disabled={busy}>確定標記</Button>}
      >
        <p>{asking?.confirm}</p>
      </Modal>
      <Modal
        open={closing}
        title="結案（未成交）"
        onClose={() => setClosing(false)}
        footer={<Button kind="primary" onClick={confirmClose} disabled={busy}>確定結案</Button>}
      >
        <div className="app-stack-sm">
          <p>{view?.close.confirm}</p>
          <div className="cd-field">
            <label htmlFor="close-case-reason">未成交原因（必填）</label>
            <textarea
              id="close-case-reason"
              className="cd-input"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              onBlur={() => setReasonTouched(true)}
              maxLength={500}
              rows={3}
              aria-invalid={reasonProblem ? 'true' : undefined}
              aria-describedby={reasonProblem ? 'close-case-reason-error' : undefined}
            />
          </div>
          {reasonProblem && <p id="close-case-reason-error" className="cd-notice" role="alert">{reasonProblem}</p>}
        </div>
      </Modal>
    </>
  )

  // W04 放在自己的「階段與異動紀錄」卡裡，不再包一層卡片與標題
  if (!showHistory) return <div className="app-stack-sm" data-rule="STG-01～STG-03">{body}</div>
  return (
    <section className="cd-card app-stack-sm" aria-labelledby="stage-marks-title" data-rule="STG-01～STG-03">
      <h3 id="stage-marks-title" className="app-h3">階段與異動紀錄</h3>
      {body}
    </section>
  )
}
