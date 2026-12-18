// W05 追問信（FUP-01～FUP-07）。畫面只顯示後端算好的缺項、寄前檢查與期限。
import { useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import Button from '../components/Button.jsx'
import CaseHead from '../components/CaseHead.jsx'
import DataTable from '../components/DataTable.jsx'
import Icon from '../components/Icon.jsx'
import PageFrame from '../components/PageFrame.jsx'
import { StatusTag, Tag } from '../components/StatusTag.jsx'
import { followupRequest, useFollowupData } from '../features/followups/api.js'
import { PhoneDialog, ReplyDialog } from '../features/followups/FollowupActions.jsx'
import { dateShort } from '../lib/format.js'
import { pathOf } from '../lib/roles.js'
import { useSession } from '../lib/session.js'

const statusText = { draft: '草稿', sent: '已寄出', replied: '已回覆', reply_pending: '已回覆，待更新需求單', overdue: '已逾期', waiting: '等待回覆', due_today: '今天到期', due_unknown: '期限待確認' }
const addresses = (items) => items.map(({ name, email }) => [name, email].filter(Boolean).join(' ')).join('、')

export default function W05FollowupsPage() {
  const { caseNo } = useParams()
  const [query] = useSearchParams()
  const { person } = useSession()
  return <FollowupScreen key={[person?.id, caseNo, String(query)].join('|')} caseNo={caseNo} openPhone={query.get('task') === 'phone'} />
}

function FollowupScreen({ caseNo, openPhone }) {
  const { result, loading, reload } = useFollowupData('view', caseNo)
  const [preview, setPreview] = useState(null)
  const [selection, setSelection] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [dialog, setDialog] = useState(openPhone ? 'phone' : null)
  const view = result?.view
  const selected = selection ?? view?.saved_draft?.selected ?? []

  async function act(action, args = {}) {
    if (busy) return
    setBusy(true)
    setNotice(null)
    const response = await followupRequest({ action, case_no: caseNo, ...args })
    setBusy(false)
    if (!response.ok) {
      setNotice({ kind: 'danger', text: response.error })
      setPreview(response.preview ?? null)
      reload()
      return
    }
    if (response.preview) {
      setPreview(response.preview)
      setSelection(response.preview.selected)
      if (response.changed) setNotice({ kind: 'warning', text: '寄出條件已更新，請確認新的預覽。' })
      if (action === 'save') setNotice({ kind: 'success', text: '草稿已儲存。' })
      return
    }
    const message = response.sent ? '追問信已寄出。' : response.reply_saved ? '已登記回覆，請到需求單更新資料。' : '已儲存通話紀錄，可以到需求單補登資料。'
    setNotice({ kind: 'success', text: message })
    setPreview(null)
    setSelection(null)
    setDialog(null)
    reload()
  }

  function toggle(code) {
    setSelection(selected.includes(code) ? selected.filter((item) => item !== code) : [...selected, code])
    setPreview(null)
  }

  const unusable = busy || loading || view?.waiting_on_send || view?.can_recover
  return (
    <PageFrame page="w05" title="追問信" subtitle={view ? [caseNo, view.customer_name].join(' ') : caseNo}>
      <div className="app-stack">
        {notice && <p className="cd-notice" role={notice.kind === 'danger' ? 'alert' : 'status'}><StatusTag kind={notice.kind}>{notice.text}</StatusTag></p>}
        {!view && <p className="app-muted" role={loading ? 'status' : 'alert'}>{loading ? '正在讀取追問資料…' : result?.error}</p>}
        {view && (
          <>
            <CaseHead caseNo={caseNo} stage={view.stage} current="w05" locked={view.locked} meta={<span>
              {['負責業務 ' + (view.owner ?? '待指派'), view.config_name, view.requirement_version && '需求單 v' + view.requirement_version].filter(Boolean).join('｜')}
            </span>} />
            <div className="app-grid-4">
              <section className="cd-card app-stack-sm" aria-labelledby="followup-ask">
                <h2 id="followup-ask" className="app-h3">要問的事</h2>
                <strong>缺項</strong>
                {view.missing.length ? <ol className="app-list">{view.missing.map((row) => <li key={row.code}>{row.title}</li>)}</ol> : <p className="app-muted">目前沒有待補欄位</p>}
                {view.approximate.length > 0 && <><strong>請再確認（約值）</strong><ul className="app-list">{view.approximate.map((item) => <li key={item}>{item}</li>)}</ul></>}
                {view.conflicts.length > 0 && (
                  <fieldset className="app-stack-sm">
                    <legend>衝突項目</legend>
                    <p className="app-muted">勾選後會在信中請客戶確認該項。</p>
                    {view.conflicts.map(({ code, title }) => (
                      <label className="app-row" key={code}><input className="cd-check" type="checkbox" checked={selected.includes(code)} disabled={!view.can_edit || unusable} onChange={() => toggle(code)} />{title}</label>
                    ))}
                  </fieldset>
                )}
              </section>
              <section className="cd-card app-stack-sm app-span-2" aria-labelledby="followup-preview">
                <h2 id="followup-preview" className="app-h3">信件預覽</h2>
                <LockedAddress id="followup-to" label="收件人" address={(preview ? addresses(preview.to) : view.contact_email) || '未登記窗口信箱'} />
                <LockedAddress id="followup-cc" label="副本" address={(preview ? addresses(preview.cc) : [view.owner, view.owner_email].filter(Boolean).join(' ')) || '待指派'} />
                <StatusTag kind="info">{['測試信箱模式', view.test_mailbox && '實際寄到 ' + view.test_mailbox].filter(Boolean).join('，')}</StatusTag>
                {(preview?.subject || view.saved_draft?.subject) && <p><strong>主旨</strong> {preview?.subject ?? view.saved_draft.subject}</p>}
                {preview?.text || view.saved_draft?.text ? <div className="cd-draft" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview?.text ?? view.saved_draft.text}</div>
                  : <p className="app-muted">產生追問信後，可在這裡查看信件內容。</p>}
                {preview?.text && view.can_edit && <Button disabled={unusable} onClick={() => act('save', { intent: preview.kind, selected: preview.selected })}>存草稿</Button>}
              </section>
              <div className="app-stack">
                <section className="cd-card app-stack-sm">
                  <h2 className="app-h3">寄出方式</h2>
                  <p>{view.configured === 'auto' ? '自動寄出' : '預覽後寄出'}</p>
                  {view.suspicious && <p>來源含可疑信，這次須先預覽。</p>}
                  {view.contact_change && <p>窗口變更待確認，這次須先預覽。</p>}
                  {/* SEC-03：查證前收件人不換；查證前和按「不換」後，需求單的電話都不顯示 */}
                  {view.swap_pending && <p>有信件要求換窗口，還沒查證。收件人仍是原信箱。 <Button kind="text" to={pathOf('w02')}>到進件匣查證</Button></p>}
                  {view.swap_kept && <p>換窗口查證後不換。原窗口電話到進件匣看。 <Button kind="text" to={pathOf('w02')}>到進件匣查看</Button></p>}
                  {!view.owner_assigned && <p>請業務主管先指派負責業務。</p>}
                  {view.owner_assigned && !view.can_edit && <p>寄信與補登由負責業務操作。</p>}
                </section>
                <section className="cd-card app-stack-sm" aria-live="polite">
                  <h2 className="app-h3">寄前檢查</h2>
                  {preview?.ready ? <StatusTag kind="success">檢查通過</StatusTag> : preview?.problems?.length ? (
                    <ul className="app-list">{preview.problems.map((item) => <li key={item}>{item}</li>)}</ul>
                  ) : <p className="app-muted">產生信件時檢查</p>}
                </section>
                <section className="cd-card app-stack-sm">
                  <h2 className="app-h3">追問期限</h2>
                  <p>{view.workdays ? '寄出後 ' + view.workdays + ' 個工作天' : '追問工作天待設定'}</p>
                  <p>{view.due_date ? '今天寄出，' + dateShort(view.due_date) + ' 到期' : '期限待確認'}</p>
                  {view.due_note && <p className="app-sm"><StatusTag kind="warning">{view.due_note}</StatusTag></p>}
                </section>
                <div className="app-stack-sm">
                  {view.waiting_on_send && <p className="cd-notice">寄出結果待確認，請重新整理查看。</p>}
                  {view.can_recover && <Button disabled={busy || loading} onClick={() => act('recover')}>補登寄出紀錄</Button>}
                  {view.can_start && !preview && <Button kind="primary" disabled={unusable} onClick={() => act(view.saved_draft ? 'preview' : 'begin', { selected })}>{view.saved_draft ? '重新預覽' : '產生追問信'}</Button>}
                  {view.can_remind && !preview && <Button kind="primary" disabled={unusable} onClick={() => act('preview', { intent: 'overdue', selected })}>催辦（第二封）</Button>}
                  {preview && <Button kind="primary" disabled={unusable || !view.can_edit || !preview.ready} onClick={() => act('send', {
                    intent: preview.kind, selected: preview.selected, draft_id: preview.draft_id, revision: preview.revision,
                  })}>{preview.kind === 'overdue' ? '寄出催辦信' : '寄出追問信'}</Button>}
                  {view.can_record_call && <Button disabled={busy || loading} onClick={() => setDialog('phone')}>電話補件</Button>}
                  {view.can_record_reply && <Button disabled={busy || loading} onClick={() => setDialog('reply')}>登記客戶回覆</Button>}
                  {view.tracking === 'reply_pending' && <Button to={pathOf('w04', { caseNo })}>去更新需求單</Button>}
                </div>
              </div>
            </div>
            {view.tracking_note && <p className="cd-notice">{'目前這封的到期日：' + view.tracking_note}</p>}
            {view.vacation && <p className="cd-notice">{view.vacation}</p>}
            {view.history.length > 0 && (
              <section className="app-stack-sm">
                <h2 className="app-h2">追問信紀錄</h2>
                <DataTable caption="追問信紀錄" columns={['第幾封', '寄出', '到期', '回覆', '狀態']} rows={view.history.map((row) => ({
                  key: row.id, cells: [row.seq, dateShort(row.sent_on) || '—', dateShort(row.due_date) || '—', dateShort(row.replied_on) || '—', <Tag key="status" text={statusText[row.status]} />],
                }))} />
              </section>
            )}
            {dialog === 'phone' && view.can_record_call && <PhoneDialog view={view} busy={busy} error={notice?.kind === 'danger' ? notice.text : null} onClose={() => setDialog(null)} onSave={(note) => act('call', { note })} />}
            {dialog === 'reply' && view.can_record_reply && <ReplyDialog view={view} busy={busy} error={notice?.kind === 'danger' ? notice.text : null} onClose={() => setDialog(null)} onSave={(date) => act('reply', { replied_on: date, followup_id: view.last_id })} />}
          </>
        )}
      </div>
    </PageFrame>
  )
}

function LockedAddress({ id, label, address }) {
  return (
    <div className="cd-field">
      <label htmlFor={id}>{label}</label>
      <div className="app-locked">
        <input id={id} className="cd-input" value={address} readOnly />
        <Icon name="lock" label="鎖定" />
      </div>
    </div>
  )
}
