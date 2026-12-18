// W01 今日待辦（PRD 18.5、RPT-03）。遵循業務、業務主管、總經理三種版型。
import { useState } from 'react'
import PageFrame from '../components/PageFrame.jsx'
import Button from '../components/Button.jsx'
import DataTable from '../components/DataTable.jsx'
import { StatusTag, Tag } from '../components/StatusTag.jsx'
import { useFollowupData, useQuoteTodos } from '../features/followups/api.js'
import { CATEGORIES, fitsRole, todoView } from '../features/followups/todo-view.js'
import { dateShort } from '../lib/format.js'
import { pathOf } from '../lib/roles.js'
import { useSession } from '../lib/session.js'

const actionText = {
  reply_pending: '更新需求單', requirement: '去確認', negotiation: '去改價', phone: '電話補件',
  violation: '看報價單', quote_expired: '看報價單', quote_due: '看報價單', send_failed: '確認信箱後重寄', // FUP-08：不自動重寄，業務手動
}
const dated = new Set(['overdue', 'due_today', 'quote_expired', 'quote_due', 'reply_pending', 'due_unknown'])

export default function W01TodoPage() {
  const { person, role } = useSession()
  return <TodoScreen key={person?.id} role={role} personId={person?.id} />
}

function TodoScreen({ role, personId }) {
  const { result, loading } = useFollowupData('todo')
  const [scope, setScope] = useState('mine')
  const quotes = useQuoteTodos(role !== 'gm')
  const data = result?.todo
  const title = role === 'manager' ? '今日待辦（全公司）' : '今日待辦'

  return (
    <PageFrame page="w01" title={title} subtitle={data ? '依基準日 ' + dateShort(data.base_date) + ' 計算' : undefined}>
      {!data ? <p className="app-muted" role={loading ? 'status' : 'alert'}>{loading ? '正在讀取今日待辦…' : result?.error}</p>
        : !fitsRole(data, role) ? <IdentityChanged />
          : role === 'gm' ? <ManagementActions items={data.actions} />
            : <SalesTasks data={{ ...data, quote_items: quotes.items }} quotes={quotes} role={role} personId={personId} scope={scope} onScope={setScope} />}
    </PageFrame>
  )
}

// DEMO-02：重新整理後，頁首身分和內容會一起換成目前的身分
function IdentityChanged() {
  return (
    <p className="cd-notice" role="alert">
      <StatusTag kind="warning">身分已在別處切換</StatusTag> 請重新整理再看今日待辦。 <Button onClick={() => window.location.reload()}>重新整理</Button>
    </p>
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

function SalesTasks({ data, quotes, role, personId, scope, onScope }) {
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
              item.suspicious ? <span key="flag"><StatusTag kind="danger">可疑信</StatusTag> {item.suspicious}</span> : '—',
              <Button key="action" to={pathOf('w03')}>到案件清單指派</Button>],
          }))} /> : <p className="app-muted">目前沒有待指派案件。</p>}
          {data.calendar_pending && <p className="cd-notice"><StatusTag kind="info">{data.calendar_pending + ' 年假日表待確認'}</StatusTag> <Button to={pathOf('w10') + '?tab=holidays'}>前往設定</Button></p>}
        </section>
      )}
      {role === 'manager' && data.config_failures?.length > 0 && <ConfigFailures items={data.config_failures} />}
      {quotes.loading && <p className="app-muted" role="status">正在讀取報價提醒…</p>}
      {quotes.error && (
        <p className="cd-notice" role="alert"><StatusTag kind="danger">報價提醒讀取失敗</StatusTag> {quotes.error}（下面的清單沒有包含報價與寄送失敗項目）</p>
      )}
      {groups.length > 0 ? groups.map((group) => <TaskGroup key={group.key} group={group} editable={role === 'sales'} personId={personId} />) : (
        !quotes.loading && <p className="cd-empty">這個範圍目前沒有案件待辦。</p>
      )}
    </div>
  )
}

// CALC-09：設定檔錯誤讓試算停住，匯入設定檔的業務主管要知道哪裡要修
function ConfigFailures({ items }) {
  return (
    <section className="app-stack-sm">
      <h2 className="app-h2">試算失敗：設定檔要修正（{items.length}）</h2>
      <p className="app-muted">修正後重新匯入並經總經理覆核，再請業務到需求單按「重新整理需求單」。</p>
      <DataTable caption="試算失敗：設定檔要修正" columns={['案件', '客戶', '設定檔', '出錯位置', '原因', '動作']} rows={items.map((item) => ({
        key: item.case_no,
        cells: [item.case_no, item.customer_name, item.config, item.where, item.reason, <Button key="action" to={pathOf('w10') + '?tab=configs'}>前往設定檔</Button>],
      }))} />
    </section>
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
