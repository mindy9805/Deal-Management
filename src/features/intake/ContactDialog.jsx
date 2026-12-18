// 換窗口查證（SEC-03；wireframe wf02x3）。收件人不會跟著信改：業務用原電話向原窗口查證後，才按「確認換窗口」或「不換」。
// 新信箱只能從程式在信裡抓到的挑，不能自己打。能不能按、原電話是哪一支，都由資料庫決定（PERM-03）。
import { useEffect, useRef, useState } from 'react'
import Button from '../../components/Button.jsx'
import Modal from '../../components/Modal.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { dateTime } from '../../lib/format.js'
import { pathOf } from '../../lib/roles.js'
import { supabase } from '../../lib/supabase.js'
import { Field, Notice } from '../settings/ui.jsx'
import { decisionProblem, newAddressChoices, originalNumber, swapStatus, taipeiTime } from './flags-view.js'

// onDecide(id, { decision, email, name, checkedAt, result }) 成功就完成，失敗丟出錯誤
export default function ContactDialog({ material, caseRow, caseLabel, canDecide, onDecide, onClose }) {
  const [phone, setPhone] = useState(undefined) // undefined：還在查；null：沒有
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [checkedAt, setCheckedAt] = useState('')
  const [result, setResult] = useState('')
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState(null) // 剛剛按了哪一個
  const problemRef = useRef(null)

  // 按鈕固定在視窗底部，訊息在內容最下面：矮螢幕要捲過去才看得到
  useEffect(() => {
    if (error) problemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [error])

  useEffect(() => {
    let active = true
    supabase.rpc('case_original_phone', { p_case_id: caseRow.id }).then(({ data, error: e }) => {
      if (!active) return
      if (e) setError('原電話讀不到，請重新整理')
      setPhone(e ? null : originalNumber(data))
    })
    return () => {
      active = false
    }
  }, [caseRow.id])

  const choices = newAddressChoices(material, caseRow)
  const decide = async (decision) => {
    const problem = decisionProblem({ decision, email, checkedAt, result, phone })
    if (problem) return setError(problem)
    setSaving(true)
    setError(null)
    try {
      await onDecide(material.id, { decision, email, name, checkedAt: taipeiTime(checkedAt), result })
      setDone(decision)
    } catch (e) {
      setError(e.message)
    }
    setSaving(false)
  }

  const open = canDecide && !done
  const status = swapStatus(material)
  return (
    <Modal
      open
      size="md"
      title={`換窗口查證（${material.file_name}）`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>關閉視窗</Button>
          {open && <Button disabled={saving} onClick={() => decide('kept')}>不換</Button>}
          {open && <Button kind="primary" disabled={saving || !phone || choices.length === 0} onClick={() => decide('changed')}>確認換窗口</Button>}
        </>
      }
    >
      <div className="app-stack">
        {!done && !material.contact_decision && <Notice kind="warning" label="收件人還沒有改">請用原本的電話打給原窗口查證，不要用這封信裡給的電話。</Notice>}
        <p className="app-sm">案件：{caseLabel}　<StatusTag kind={status.kind}>{status.text}</StatusTag></p>
        <section className="app-stack-sm">
          <p className="app-sm">原窗口：{caseRow.contact_name || '未登記'}</p>
          <p className="app-sm">目前的窗口信箱：{caseRow.contact_email || '未登記'}</p>
          <p className="app-sm">原電話：<strong>{phone === undefined ? '讀取中…' : phone ?? '找不到'}</strong></p>
          <p className="app-sm">信裡寫：「{material.contact_change.quote}」</p>
        </section>
        {phone === null && !done && (
          <Notice kind="warning" label="找不到原窗口的電話">
            沒有原電話就不能確認換窗口。請到需求單補上原窗口的電話。 <Button kind="text" to={pathOf('w04', { caseNo: caseRow.case_no })}>到需求單</Button>
          </Notice>
        )}
        {done && (
          <Notice kind="success" label={done === 'changed' ? '已確認換窗口' : '已記錄：不換'}>
            {done === 'changed'
              ? '案件的窗口信箱已經改了。請到需求單把窗口信箱改成同一個並重新確認；已確認的需求單和案件信箱不一樣時，系統會擋下寄信。'
              : '信箱沒有改。如果需求單帶到了這封信裡的信箱或電話，請到需求單改回原本的。'}
            {' '}
            <Button kind="text" to={pathOf('w04', { caseNo: caseRow.case_no })}>到需求單</Button>
          </Notice>
        )}
        {!done && material.contact_decision && (
          <section className="app-stack-sm">
            <p className="app-sm">查證方式：{material.contact_method}</p>
            <p className="app-sm">查證時間：{dateTime(material.contact_checked_at)}</p>
            <p className="app-sm">查證結果：{material.contact_result}</p>
          </section>
        )}
        {open && (
          <>
            <p className="app-sm">查證方式：用原電話向原窗口查證</p>
            <Field id="swap-time" label="查證時間（必填）">
              <input id="swap-time" className="cd-input" type="datetime-local" value={checkedAt} onChange={(e) => setCheckedAt(e.target.value)} />
            </Field>
            <Field id="swap-result" label="查證結果（必填）">
              <input id="swap-result" className="cd-input" maxLength={500} value={result} onChange={(e) => setResult(e.target.value)} />
            </Field>
            <Field id="swap-email" label="新的窗口信箱（確認換窗口才要選）" hint={choices.length ? null : '信裡沒有抓到可以換的信箱'}>
              <select id="swap-email" className="cd-select" value={email} onChange={(e) => setEmail(e.target.value)}>
                <option value="">請選擇</option>
                {choices.map((address) => <option key={address} value={address}>{address}</option>)}
              </select>
            </Field>
            <Field id="swap-name" label="新窗口姓名（選填）">
              <input id="swap-name" className="cd-input" maxLength={50} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </>
        )}
        {!canDecide && !done && !material.contact_decision && <p className="app-sm app-muted">由這個案件的負責業務查證；其他人只能看。</p>}
        {error && <div ref={problemRef}><Notice kind="danger" label="還不能存">{error}</Notice></div>}
      </div>
    </Modal>
  )
}
