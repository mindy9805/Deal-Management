// 指定歸戶對話框（確認點，INT-04、INT-06、FLOW-01；設計 R-10；wireframe wf02x1）。
// 系統列出可能的案件與理由，不預先勾選，由業務決定（INT-04：寧可多問，也不要自動配錯）。
import { useEffect, useState } from 'react'
import Button from '../../components/Button.jsx'
import Modal from '../../components/Modal.jsx'
import { supabase } from '../../lib/supabase.js'
import { Field, Notice } from '../settings/ui.jsx'
import { assignRequest, caseTitle, isOpenCase } from './view-core.js'

// material：要處理的那一份；onAssign(id, args) 成功就完成，失敗丟出錯誤
export default function AssignDialog({ material, cases, onAssign, onClose }) {
  const { companies = [], contact } = material.identity ?? {}
  const [form, setForm] = useState({ choice: null, other: '', company: companies[0] ?? '', contact: contact ?? '' })
  const [text, setText] = useState(null)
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

  const set = (patch) => setForm((f) => ({ ...f, ...patch }))
  const candidates = (material.assign_reason?.candidates ?? []).flatMap((k) => {
    const c = cases.find((x) => x.id === k.case_id)
    return c ? [{ ...c, why: k.why }] : []
  })
  const others = cases.filter((c) => isOpenCase(c) && !candidates.some((k) => k.id === c.id))
  const request = assignRequest(form)
  const option = (value, label, detail) => (
    <div className="cd-field" key={value}>
      <div className="app-row">
        <input id={`assign-${value}`} className="cd-radio" type="radio" name="assign-target" checked={form.choice === value} onChange={() => set({ choice: value })} />
        <label htmlFor={`assign-${value}`}>{label}</label>
      </div>
      {detail && <p className="app-sm app-muted">{detail}</p>}
    </div>
  )

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await onAssign(material.id, request.args)
      onClose()
    } catch (e) {
      setError(e.message)
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      size="md"
      title={`指定歸戶（${material.file_name}）`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button kind="primary" disabled={!request.ok || saving} onClick={save}>指定歸戶</Button>
        </>
      }
    >
      <div className="app-stack">
        <section className="app-stack-sm">
          <h3 className="app-h3">素材原文</h3>
          <div className="app-quote-text">{(text ?? '讀取中…').split('\n').map((line, i) => <p key={i}>{line || ' '}</p>)}</div>
        </section>
        <p className="app-sm">為什麼沒有自動歸戶：{material.assign_reason?.message}</p>
        <section className="app-stack-sm" role="radiogroup" aria-labelledby="assign-title">
          <h3 id="assign-title" className="app-h3">歸到哪個案件</h3>
          {candidates.map((c) => option(`case:${c.id}`, caseTitle(c), `可能的案件，只供參考：${c.why}（窗口 ${c.contact_name ?? '未填'}）`))}
          {others.length > 0 && option('other', '其他進行中的案件')}
          {form.choice === 'other' && (
            <Field id="assign-other-case" label="選案件">
              <select id="assign-other-case" className="cd-select" value={form.other} onChange={(e) => set({ other: e.target.value })}>
                <option value="">請選擇</option>
                {others.map((c) => <option key={c.id} value={c.id}>{caseTitle(c)}</option>)}
              </select>
            </Field>
          )}
          {option('new', '開新案')}
          {form.choice === 'new' && (
            <>
              <Field id="assign-company" label="客戶公司（必填）"><input id="assign-company" className="cd-input" maxLength={100} value={form.company} onChange={(e) => set({ company: e.target.value })} /></Field>
              <Field id="assign-contact" label="窗口姓名（必填）"><input id="assign-contact" className="cd-input" maxLength={50} value={form.contact} onChange={(e) => set({ contact: e.target.value })} /></Field>
            </>
          )}
          {option('not_ours', '不是本公司的素材', '列進「已略過」，不建案')}
        </section>
        {error && <Notice kind="danger" label="沒有存成功">{error}</Notice>}
      </div>
    </Modal>
  )
}
