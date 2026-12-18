// 查看可疑信（SEC-01；wireframe wf02x2）。信裡的話只當純文字顯示，系統不照做。
// 負責業務看完按「標記已處理」，只把待辦拿掉；可疑記號和原文都留著。
import { useEffect, useState } from 'react'
import Button from '../../components/Button.jsx'
import Modal from '../../components/Modal.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { supabase } from '../../lib/supabase.js'
import { Field, Notice } from '../settings/ui.jsx'
import { flagStatus, reasonText } from './flags-view.js'

// material：要看的那一封；canHandle：目前身分能不能按；onHandle(id, memo) 成功就完成，失敗丟出錯誤
export default function SuspiciousDialog({ material, caseLabel, canHandle, onHandle, onClose }) {
  const [text, setText] = useState(null)
  const [memo, setMemo] = useState('')
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    supabase.from('materials').select('text:content->>text').eq('id', material.id).single().then(({ data, error: e }) => {
      if (active) setText(e ? '原文讀不到，請重新整理' : data.text)
    })
    return () => {
      active = false
    }
  }, [material.id])

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await onHandle(material.id, memo)
      onClose()
    } catch (e) {
      setError(e.message)
      setSaving(false)
    }
  }

  const status = flagStatus(material)
  return (
    <Modal
      open
      size="md"
      title={`查看可疑信（${material.file_name}）`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>關閉視窗</Button>
          {canHandle && <Button kind="primary" disabled={saving} onClick={save}>標記已處理</Button>}
        </>
      }
    >
      <div className="app-stack">
        <Notice kind="warning" label="信裡要求的事一律不照做">金額、核准流程和收件人都不會跟著這封信改。</Notice>
        <p className="app-sm">案件：{caseLabel}　<StatusTag kind={status.kind}>{status.text}</StatusTag></p>
        <section className="app-stack-sm">
          <h3 className="app-h3">為什麼標記</h3>
          {(material.suspicious_reasons ?? []).map((r, i) => (
            <p key={i} className="app-sm">{reasonText(r.type)}：「{r.quote}」（{r.by === 'ai' ? 'AI 判斷' : '關鍵字'}）</p>
          ))}
          {material.screen_error && <p className="app-sm app-muted">{material.screen_error}</p>}
          {material.contact_change && <p className="app-sm app-muted">這封信要求換窗口或改寄信箱：收件人沒有改。請先用原本的電話向原窗口查證。</p>}
        </section>
        <section className="app-stack-sm">
          <h3 className="app-h3">信件原文</h3>
          <div className="app-quote-text">{(text ?? '讀取中…').split('\n').map((line, i) => <p key={i}>{line || ' '}</p>)}</div>
        </section>
        {canHandle && (
          <Field id="suspicious-memo" label="處理備註（選填）">
            <input id="suspicious-memo" className="cd-input" maxLength={500} value={memo} onChange={(e) => setMemo(e.target.value)} />
          </Field>
        )}
        {material.suspicious_handled_memo && <p className="app-sm">處理備註：{material.suspicious_handled_memo}</p>}
        {!canHandle && material.suspicious && !material.suspicious_handled_at && (
          <p className="app-sm app-muted">{material.case_id ? '由這個案件的負責業務標記；其他人只能看。' : '先指定歸戶、指派負責業務後才能標記。'}</p>
        )}
        {error && <Notice kind="danger" label="沒有存成功">{error}</Notice>}
      </div>
    </Modal>
  )
}
