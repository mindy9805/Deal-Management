// 指派／改派負責業務對話框（確認點，FUP-02、PERM-03、STG-03；wireframe 把指派列為業務主管的確認點）。
// 不預先選人，由業務主管決定；送出後資料庫檢查是不是業務主管、對象是不是同公司在職的業務，並留異動紀錄。
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import Modal from '../../components/Modal.jsx'
import { Field, Notice } from '../settings/ui.jsx'
import { assignAction, assignChoices } from './cases-core.js'

// row：W03 清單的一列（caseRows 的結果）；onAssign(caseId, personId) 失敗丟出錯誤
export default function OwnerDialog({ row, people, onAssign, onClose }) {
  const [personId, setPersonId] = useState('')
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const verb = assignAction('manager', row) ?? '指派'
  const choices = assignChoices(people, row)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await onAssign(row.id, personId)
      onClose()
    } catch (e) {
      setError(e.message)
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      size="sm"
      title={`${verb}負責業務（${row.case_no} ${row.customer_name}）`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button kind="primary" disabled={!personId || saving} onClick={save}>{verb}</Button>
        </>
      }
    >
      <div className="app-stack">
        <p className="app-sm">目前負責業務：{row.owner}</p>
        {choices.length === 0 ? (
          <Notice kind="warning" label="沒有可以選的人">請先到「設定」的人員名單加入在職的業務</Notice>
        ) : (
          <Field id="owner-person" label="負責業務">
            <select id="owner-person" className="cd-select" value={personId} onChange={(e) => setPersonId(e.target.value)}>
              <option value="">請選擇</option>
              {choices.map((p) => <option key={p.id} value={p.id}>{p.name}{p.system_role === 'manager' ? '（業務主管）' : ''}</option>)}
            </select>
          </Field>
        )}
        <p className="app-sm app-muted">追問信的副本會寄給負責業務；負責業務還沒指派前，不能寄追問信（FUP-02）。{verb}後會留一筆異動紀錄（STG-03）。</p>
        {error && <Notice kind="danger" label="沒有存成功">{error}</Notice>}
      </div>
    </Modal>
  )
}
