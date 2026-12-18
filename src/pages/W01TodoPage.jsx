// W01 今日待辦（PRD 18.5、RPT-03）。遵循業務、業務主管、總經理三種版型。
import { useState } from 'react'
import PageFrame from '../components/PageFrame.jsx'
import Button from '../components/Button.jsx'
import DataTable from '../components/DataTable.jsx'
import { StatusTag, Tag } from '../components/StatusTag.jsx'
import { useFollowupData } from '../features/followups/api.js'
import { CATEGORIES, todoView } from '../features/followups/todo-view.js'
import { dateShort } from '../lib/format.js'
import { pathOf } from '../lib/roles.js'
import { useSession } from '../lib/session.js'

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
  const { groups, counts, unassigned } = todoView({ data, role, personId, scope })

  return (
    <div className="app-stack">
      {role === 'sales' && (
        <div className="app-row" role="radiogroup" aria-label="顯示範圍">
          <label><input className="cd-radio" type="radio" name="todo-scope" checked={scope === 'mine'} onChange={() => onScope('mine')} />只看我的</label>
          <label><input className="cd-radio" type="radio" name="todo-scope" checked={scope === 'all'} onChange={() => onScope('all')} />全公司</label>
        </div>
      )}
      <section className="app-metrics" aria-label="待辦摘要">
        {Object.entries(counts).map(([kind, count]) => (
          <div className="cd-card cd-metric" key={kind}><small>{CATEGORIES[kind]}</small><strong className="app-num">{count}</strong></div>
        ))}
      </section>
      {role === 'manager' && (
        <section className="app-stack-sm">
          <h2 className="app-h2">待指派新案（{unassigned.length}）</h2>
          {unassigned.length > 0 ? <DataTable caption="待指派新案" columns={['案件', '客戶', '判定', '提醒', '動作']} rows={unassigned.map((item) => ({
            key: item.id, cells: [item.case_no, item.customer_name, <Tag key="lead" text={item.lead_status === 'missing' ? '待補資料' : item.lead_status === 'lead' ? '線索' : '待整理'} />,
              item.suspicious ? <StatusTag key="flag" kind="warning">{'可疑信：' + item.suspicious}</StatusTag> : '—',
              <div key="action" className="app-actions">
                <Button to={pathOf('w03')}>到案件清單指派</Button>
                {item.suspicious && <Button kind="text" to={pathOf('w02')}>看可疑信</Button>}
              </div>],
          }))} /> : <p className="app-muted">目前沒有待指派案件。</p>}
          {data.calendar_pending && <p className="cd-notice"><StatusTag kind="info">{data.calendar_pending + ' 年假日表待確認'}</StatusTag> <Button to={pathOf('w10') + '?tab=holidays'}>前往設定</Button></p>}
        </section>
      )}
      {groups.length > 0 ? groups.map((group) => <TaskGroup key={group.key} group={group} editable={role === 'sales'} personId={personId} />) : (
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
      {Object.entries(CATEGORIES).map(([kind, title]) => {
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
