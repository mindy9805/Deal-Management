// W01 今日待辦（PRD 18.5、RPT-03）。遵循業務、業務主管、總經理三種版型。
import { useState } from 'react'
import PageFrame from '../components/PageFrame.jsx'
import Button from '../components/Button.jsx'
import DataTable from '../components/DataTable.jsx'
import { StatusTag, Tag } from '../components/StatusTag.jsx'
import { useFollowupData } from '../features/followups/api.js'
import { dateShort } from '../lib/format.js'
import { pathOf } from '../lib/roles.js'
import { useSession } from '../lib/session.js'

const categories = {
  violation: '違規', overdue: '追問逾期', due_today: '今天到期', quote_expired: '已過期報價', quote_due: '快到期報價',
  reply_pending: '已回覆，待更新需求單', phone: '業務電話補件', due_unknown: '期限待確認',
  suspicious: '可疑信', requirement: '待確認需求單', negotiation: '議價中',
}
const priority = new Map(Object.keys(categories).map((kind, index) => [kind, index]))
const actionText = { reply_pending: '更新需求單', requirement: '去確認', negotiation: '去改價', phone: '電話補件' }
const dated = new Set(['overdue', 'due_today', 'quote_expired', 'quote_due', 'reply_pending', 'due_unknown'])

export default function W01TodoPage() {
  const { person, role } = useSession()
  return <TodoScreen key={person?.id} role={role} personId={person?.id} />
}

function TodoScreen({ role, personId }) {
  const { result, loading } = useFollowupData('todo')
  const [scope, setScope] = useState('mine')
  const data = result?.todo
  const title = role === 'manager' ? '今日待辦（全公司）' : '今日待辦'

  return (
    <PageFrame page="w01" title={title} subtitle={data ? '依基準日 ' + dateShort(data.base_date) + ' 計算' : undefined}>
      {!data ? <p className="app-muted" role={loading ? 'status' : 'alert'}>{loading ? '正在讀取今日待辦…' : result?.error}</p>
        : role === 'gm' ? <ManagementActions items={data.actions} />
          : <SalesTasks data={data} role={role} personId={personId} scope={scope} onScope={setScope} />}
    </PageFrame>
  )
}

function ManagementActions({ items }) {
  const label = (item) => item.page === 'w10' ? '去覆核' : '前往核准匣'
  return items.length ? (
    <DataTable caption="總經理待辦" columns={['類型', '內容', '動作']} rows={items.map((item) => ({
      key: item.id,
      cells: [item.type, [item.summary, item.detail].filter(Boolean).join('｜'), <Button key="action" to={pathOf(item.page) + (item.page === 'w10' ? '?tab=configs' : '')}>{label(item)}</Button>],
    }))} />
  ) : <p className="app-muted">目前沒有待核准或待覆核的項目。</p>
}

function SalesTasks({ data, role, personId, scope, onScope }) {
  const mine = role === 'sales' && scope === 'mine'
  const items = [...data.items, ...data.quote_items]
    .filter((item) => !mine || item.owner_id === personId)
    .sort((a, b) => (priority.get(a.kind) ?? 99) - (priority.get(b.kind) ?? 99) || String(a.due_date ?? '').localeCompare(String(b.due_date ?? '')) || a.case_no.localeCompare(b.case_no))
  const groups = new Map()
  const metricKinds = ['overdue', 'due_today', 'reply_pending', 'phone']
  for (const item of items) {
    if (role === 'manager' && !item.owner_id) continue // 主管的未指派案件只列在「待指派新案」。
    const key = mine ? personId : item.owner_id
    if (!groups.has(key)) groups.set(key, { name: mine ? null : item.owner ?? '待指派', items: [] })
    groups.get(key).items.push(item)
  }
  const sortedGroups = [...groups.values()].sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), 'zh-TW'))

  return (
    <div className="app-stack">
      {role === 'sales' && (
        <div className="app-row" role="radiogroup" aria-label="顯示範圍">
          <label><input className="cd-radio" type="radio" name="todo-scope" checked={scope === 'mine'} onChange={() => onScope('mine')} />只看我的</label>
          <label><input className="cd-radio" type="radio" name="todo-scope" checked={scope === 'all'} onChange={() => onScope('all')} />全公司</label>
        </div>
      )}
      <section className="app-metrics" aria-label="待辦摘要">
        {metricKinds.map((kind) => {
          const count = items.filter((item) => item.kind === kind).length
          return <div className="cd-card cd-metric" key={kind}><small>{categories[kind]}</small><strong className="app-num">{count}</strong></div>
        })}
      </section>
      {role === 'manager' && (
        <section className="app-stack-sm">
          <h2 className="app-h2">待指派新案（{data.unassigned.length}）</h2>
          {data.unassigned.length > 0 ? <DataTable caption="待指派新案" columns={['案件', '客戶', '判定', '動作']} rows={data.unassigned.map((item) => ({
            key: item.id, cells: [item.case_no, item.customer_name, <Tag key="lead" text={item.lead_status === 'missing' ? '待補資料' : item.lead_status === 'lead' ? '線索' : '待整理'} />,
              <Button key="action" to={pathOf('w03')}>到案件清單指派</Button>],
          }))} /> : <p className="app-muted">目前沒有待指派案件。</p>}
          {data.calendar_pending && <p className="cd-notice"><StatusTag kind="info">{data.calendar_pending + ' 年假日表待確認'}</StatusTag> <Button to={pathOf('w10') + '?tab=holidays'}>前往設定</Button></p>}
        </section>
      )}
      {sortedGroups.length > 0 ? sortedGroups.map((group) => <TaskGroup key={group.items[0].owner_id ?? 'unassigned'} group={group} editable={role === 'sales'} personId={personId} />) : (
        <p className="cd-empty">這個範圍目前沒有案件待辦。</p>
      )}
      {data.quote_items.length === 0 && (
        <section className="app-stack-sm">
          <h2 className="app-h2">快到期報價</h2>
          <p className="app-muted">報價到期提醒尚未接入。</p>
        </section>
      )}
    </div>
  )
}

function TaskGroup({ group, editable, personId }) {
  return (
    <section className="app-stack-sm">
      <h2 className="app-h2">{group.name || '我的待辦'}</h2>
      {Object.entries(categories).map(([kind, title]) => {
        const rows = group.items.filter((item) => item.kind === kind)
        if (!rows.length) return null
        const dates = dated.has(kind)
        return (
          <section className="app-stack-sm" key={kind}>
            <h3 className="app-h3">{title}（{rows.length}）</h3>
            <DataTable
              caption={title}
              columns={['案件', '客戶', ...(dates ? ['寄出／回覆日', '到期日'] : []), '重點', '動作']}
              rows={rows.map((item) => {
                const own = editable && item.owner_id === personId
                const destination = pathOf(item.page, { caseNo: item.case_no })
                const primary = own && (kind === 'overdue' && item.can_remind ? '前往催辦' : actionText[kind])
                return {
                  key: item.id,
                  cells: [item.case_no, item.customer_name, ...(dates ? [dateShort(item.sent_on) || '—', dateShort(item.due_date) || '—'] : []),
                    [item.missing?.join('、'), item.note].filter(Boolean).join('｜') || '—',
                    <div key="actions" className="app-actions">
                      <Button to={destination + (own && kind === 'phone' ? '?task=phone' : '')}>{primary || '開啟'}</Button>
                      {own && kind === 'overdue' && <Button kind="text" to={pathOf('w04', { caseNo: item.case_no })}>補登需求</Button>}
                    </div>],
                }
              })}
            />
          </section>
        )
      })}
    </section>
  )
}
