// W02 進件匣（負責：Mindy）。步驟 2 里程碑 2-a：上傳、處理進度、處理結果、處理失敗（INT-01、INT-08、INT-11、TECH-03）。
// 待指定歸戶、已略過、可疑信、回信紀錄在之後的里程碑開放。
import { useState } from 'react'
import PageFrame from '../components/PageFrame.jsx'
import Tabs from '../components/Tabs.jsx'
import { useIntake } from '../features/intake/data.js'
import MaterialTable from '../features/intake/MaterialTable.jsx'
import UploadPanel from '../features/intake/UploadPanel.jsx'
import { batchProgress, isUnfinished } from '../features/intake/view-core.js'
import { Loading, Notice } from '../features/settings/ui.jsx'
import { useSession } from '../lib/session.js'

function Inbox({ client }) {
  const { rows, error, loading, busy, problem, summary, upload, resume, retry } = useIntake(client.code)
  const [tab, setTab] = useState('result')
  if (loading) return <Loading />
  if (error) return <Notice kind="danger" label="讀取失敗">{error}</Notice>

  const failed = rows.filter((m) => m.status === 'failed')
  const results = rows.filter((m) => m.status !== 'failed')
  const items = [
    { key: 'result', label: `處理結果（${results.length}）` },
    { key: 'assign', label: '待指定歸戶', disabled: true },
    { key: 'suspicious', label: '可疑信', disabled: true },
    { key: 'skipped', label: '已略過', disabled: true },
    { key: 'failed', label: `處理失敗（${failed.length}）` },
    { key: 'replies', label: '回信紀錄', disabled: true },
  ].map((t) => ({ ...t, selected: t.key === tab }))

  return (
    <div className="app-stack">
      <UploadPanel clientName={client.name} progress={batchProgress(rows)} busy={busy} unfinished={rows.filter(isUnfinished).length} onFiles={upload} onResume={resume} />
      {problem && <Notice kind="warning" label="先停在這裡">{problem}</Notice>}
      {summary && (
        <Notice kind={summary.details.length ? 'info' : 'success'} label="上傳結果">
          {summary.text}
          {summary.details.map((d) => <span key={d}><br />{d}</span>)}
        </Notice>
      )}
      <Tabs items={items} onSelect={setTab} />
      {tab === 'failed'
        ? <MaterialTable caption="處理失敗" rows={failed} empty="沒有處理失敗的素材" busy={busy} onRetry={retry} />
        : <MaterialTable caption="處理結果" rows={results} empty="還沒有素材，先從上面上傳" busy={busy} onRetry={retry} />}
    </div>
  )
}

export default function W02InboxPage() {
  const { client } = useSession()
  // key：切換成別家公司時整頁重來，不會留著上一家的資料或繼續處理上一家（PERM-02）
  return (
    <PageFrame page="w02" title="進件匣">
      {client && <Inbox key={client.code} client={client} />}
    </PageFrame>
  )
}
