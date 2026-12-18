// W02 進件匣（負責：Mindy）。步驟 2 里程碑 2-a、2-b：上傳、處理進度、處理結果、待指定歸戶、已略過、處理失敗
// （INT-01～INT-06、INT-08、INT-11、TECH-03）。步驟 8：可疑信頁籤（SEC-01）與換窗口查證（SEC-03）。步驟 9：收取回信與回信紀錄（EXT-01、INT-10）。
// 2-d：加上到 W03 案件清單的入口，新案在那裡由業務主管指派（FUP-02）。
import { useState } from 'react'
import Button from '../components/Button.jsx'
import DataTable from '../components/DataTable.jsx'
import PageFrame from '../components/PageFrame.jsx'
import { StatusTag } from '../components/StatusTag.jsx'
import Tabs from '../components/Tabs.jsx'
import AssignDialog from '../features/intake/AssignDialog.jsx'
import ContactDialog from '../features/intake/ContactDialog.jsx'
import { useIntake } from '../features/intake/data.js'
import { canDecide, canHandle, flagRows, flagStatus, reasonText, swapStatus } from '../features/intake/flags-view.js'
import MaterialTable from '../features/intake/MaterialTable.jsx'
import ReplyPanel from '../features/intake/ReplyPanel.jsx'
import ReplyTable from '../features/intake/ReplyTable.jsx'
import SuspiciousDialog from '../features/intake/SuspiciousDialog.jsx'
import UploadPanel from '../features/intake/UploadPanel.jsx'
import { batchProgress, caseCounts, caseText, dateText, intervalText, isUnfinished, replyRows, tabOf } from '../features/intake/view-core.js'
import { Loading, Notice } from '../features/settings/ui.jsx'
import { dateTime } from '../lib/format.js'
import { pathOf } from '../lib/roles.js'
import { useSession } from '../lib/session.js'

function Inbox({ client, person, role }) {
  const { rows, cases, error, loading, assign, handle, decide, busy, problem, summary, upload, resume, retry, reply } = useIntake(client.code)
  const [tab, setTab] = useState('result')
  const [assigning, setAssigning] = useState(null) // 正在指定歸戶的那一份
  const [viewing, setViewing] = useState(null) // 正在看的可疑信
  const [swapping, setSwapping] = useState(null) // 正在查證換窗口的那一封
  if (loading) return <Loading />
  if (error) return <Notice kind="danger" label="讀取失敗">{error}</Notice>

  const canFetch = ['sales', 'manager'].includes(role)
  const replyPanel = (
    <ReplyPanel
      lastFetchedText={reply.lastFetchedAt ? dateTime(reply.lastFetchedAt) : null}
      intervalText={intervalText(reply.intervalMinutes)}
      busy={reply.fetching}
      disabled={Boolean(busy) || !canFetch}
      note={canFetch ? null : '由業務或業務主管收取'}
      result={reply.result}
      onFetch={reply.fetchMail}
    />
  )
  const of = (key) => rows.filter((m) => tabOf(m) === key)
  const tabs = {
    result: { caption: '處理結果', rows: rows.filter((m) => m.status !== 'failed'), empty: '還沒有素材，先從上面上傳' },
    assign: { caption: '待指定歸戶', rows: of('assign'), empty: '沒有等你指定的素材' },
    skipped: { caption: '已略過', rows: of('skipped'), empty: '沒有略過的素材' },
    failed: { caption: '處理失敗', rows: of('failed'), empty: '沒有處理失敗的素材' },
  }
  const count = (key) => ({ key, label: `${tabs[key].caption}（${tabs[key].rows.length}）` })
  const target = rows.find((m) => m.id === assigning)
  const flagged = flagRows(rows)
  const seen = flagged.find((m) => m.id === viewing)
  const swap = flagged.find((m) => m.id === swapping)
  const swapCase = cases.find((c) => c.id === swap?.case_id)
  const items = [
    count('result'),
    count('assign'),
    { key: 'suspicious', label: `可疑信（${flagged.length}）` },
    count('skipped'),
    count('failed'),
    { key: 'replies', label: `回信紀錄（${reply.mails.length}）` },
  ].map((t) => ({ ...t, selected: t.key === tab }))

  return (
    <div className="app-stack">
      <UploadPanel clientName={client.name} progress={batchProgress(rows)} busy={busy} unfinished={rows.filter(isUnfinished).length} onFiles={upload} onResume={resume} replyPanel={replyPanel} />
      {problem && <Notice kind="warning" label="先停在這裡">{problem}</Notice>}
      {summary && (
        <Notice kind={summary.details.length ? 'info' : 'success'} label="上傳結果">
          {summary.text}
          {summary.details.map((d) => <span key={d}><br />{d}</span>)}
        </Notice>
      )}
      <Tabs items={items} onSelect={setTab} />
      {/* 2-d：新案指派在 W03 做（FUP-02），這裡給一個到案件清單的入口 */}
      <div className="app-row">
        <p className="app-sm app-muted">{caseCounts(cases)}；新案由業務主管在案件清單指派負責業務</p>
        <Button kind="text" to={pathOf('w03')}>到案件清單</Button>
      </div>
      {rows.length > 0 && (
        <div className="app-row">
          <Button disabled={Boolean(busy)} onClick={resume}>重新比對</Button>
          <span className="app-sm app-muted">同一家客戶的不同寫法，先請業務主管在「設定」的「公司別名」補上，再按重新比對</span>
        </div>
      )}
      {tabs[tab] && <MaterialTable {...tabs[tab]} all={rows} cases={cases} busy={busy} onRetry={retry} onAssign={setAssigning} />}
      {tab === 'replies' && (reply.error ? <Notice kind="danger" label="讀取失敗">{reply.error}</Notice> : <ReplyTable rows={replyRows(reply.mails, cases)} />)}
      {tab === 'suspicious' && (flagged.length === 0 ? <div className="cd-empty">沒有可疑信</div> : (
        <DataTable
          caption="可疑信"
          columns={['素材', '素材日期', '歸到案件', '為什麼標記', '狀態']}
          rows={flagged.map((m) => ({
            key: m.id,
            cells: [
              m.file_name,
              dateText(m),
              caseText(m, cases),
              (m.suspicious_reasons ?? []).map((r) => reasonText(r.type)).filter((t, i, all) => all.indexOf(t) === i).join('、'),
              <span key="s" className="app-tagcell">
                <StatusTag kind={flagStatus(m).kind}>{flagStatus(m).text}</StatusTag>
                {m.suspicious && m.contact_change && <StatusTag kind={swapStatus(m).kind}>{swapStatus(m).text}</StatusTag>}
                <Button kind="text" onClick={() => setViewing(m.id)}>查看</Button>
                {m.contact_change && m.case_id && <Button kind="text" onClick={() => setSwapping(m.id)}>換窗口查證</Button>}
              </span>,
            ],
          }))}
        />
      ))}
      {seen && <SuspiciousDialog key={seen.id} material={seen} caseLabel={caseText(seen, cases)} canHandle={canHandle(seen, cases, person?.id, role)} onHandle={handle} onClose={() => setViewing(null)} />}
      {swap && swapCase && <ContactDialog key={swap.id} material={swap} caseRow={swapCase} caseLabel={caseText(swap, cases)} canDecide={canDecide(swap, cases, person?.id, role)} onDecide={decide} onClose={() => setSwapping(null)} />}
      {target && <AssignDialog key={target.id} material={target} cases={cases} onAssign={assign} onClose={() => setAssigning(null)} />}
    </div>
  )
}

export default function W02InboxPage() {
  const { client, person, role } = useSession()
  // key：切換成別家公司時整頁重來，不會留著上一家的資料或繼續處理上一家（PERM-02）
  return (
    <PageFrame page="w02" title="進件匣">
      {client && <Inbox key={client.code} client={client} person={person} role={role} />}
    </PageFrame>
  )
}
