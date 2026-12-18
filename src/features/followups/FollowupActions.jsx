// FUP-03、FUP-07：電話與回覆屬於業務操作，需求欄位沿用 W04 的編輯與確認。
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import Modal from '../../components/Modal.jsx'
import { pathOf } from '../../lib/roles.js'

export function PhoneDialog({ view, busy, error, onSave, onClose }) {
  const [note, setNote] = useState('')
  return (
    <Modal open title="業務電話補件" size="md" onClose={onClose} footer={
      <Button kind="primary" disabled={busy || !note.trim()} onClick={() => onSave(note.trim())}>儲存通話紀錄</Button>
    }>
      <div className="app-stack-sm">
        <p>{view.contact_name ? `聯絡 ${view.contact_name}` : '聯絡案件窗口'}{view.phone ? ` ${view.phone}` : ''}，詢問窗口信箱和下列待補資料。</p>
        {view.swap_pending && <p className="cd-notice">有信件要求換窗口，還沒查證，這裡先不顯示需求單的電話。原窗口電話請到進件匣的「可疑信」查看。</p>}
        {view.swap_kept && <p className="cd-notice">有信件要求換窗口，查證後不換。這裡不顯示需求單的電話，原窗口電話請到進件匣的「可疑信」查看。</p>}
        <DataTable caption="電話補件" columns={['缺項', '請再確認']} rows={Array.from({ length: Math.max(view.missing.length, view.approximate.length) }, (_, i) => ({
          key: i, cells: [view.missing[i]?.title ?? '—', view.approximate[i] ?? '—'],
        }))} />
        <div className="cd-field">
          <label htmlFor="followup-call-note">通話紀錄</label>
          <textarea id="followup-call-note" className="cd-input" value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} rows={3} />
        </div>
        {error && <p className="cd-notice" role="alert">{error}</p>}
        <Button to={pathOf('w04', { caseNo: view.case_no })}>到需求單補登窗口信箱與資料</Button>
      </div>
    </Modal>
  )
}

export function ReplyDialog({ view, busy, error, onSave, onClose }) {
  const [date, setDate] = useState(view.base_date)
  const last = view.history.find((row) => row.id === view.last_id)
  return (
    <Modal open title="登記客戶回覆" onClose={onClose} footer={
      <Button kind="primary" disabled={busy || !date || date > view.base_date || date < last?.sent_on} onClick={() => onSave(date)}>儲存回覆日</Button>
    }>
      <div className="app-stack-sm">
        <p>只回覆一部分也可以先登記。儲存後這輪停止算逾期，再到 W04 更新需求單。</p>
        <div className="cd-field">
          <label htmlFor="followup-replied-on">回覆日</label>
          <input id="followup-replied-on" className="cd-input" type="date" min={last?.sent_on ?? undefined} max={view.base_date} value={date} onChange={(event) => setDate(event.target.value)} />
        </div>
        {error && <p className="cd-notice" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
