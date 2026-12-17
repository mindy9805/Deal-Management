// W03 案件清單（負責：Mindy）。步驟 2 里程碑 2-d：同公司全部案件（PERM-03），含 Eric 匯入的既有案件（STG-05）。
// 規則：INT-05（新案／既有）、FUP-02（待指派）、LEAD-01、LEAD-02（判定）、STG-05（系統匯入紀錄）、INT-04（別名搜尋）。
// 業務主管可以指派、改派負責業務（FUP-02、PERM-03、STG-03；2-c 併在 2-d 做）。
// 顯示規則在 features/intake/cases-core.js（有測試）；寫入只有指派，由資料庫函式 assign_case_owner 檢查並留紀錄。
// 匯出新案總表（18.1）這次先不放（Mindy 2026-12-17 決定），步驟 3、4 再做。
import { useState } from 'react'
import Button from '../components/Button.jsx'
import DataTable from '../components/DataTable.jsx'
import PageFrame from '../components/PageFrame.jsx'
import { StatusTag, Tag } from '../components/StatusTag.jsx'
import { assignAction, caseRows, filterCases, listSummary, ownerOptions } from '../features/intake/cases-core.js'
import { useCaseList } from '../features/intake/cases-data.js'
import OwnerDialog from '../features/intake/OwnerDialog.jsx'
import { Loading, Notice } from '../features/settings/ui.jsx'
import { pathOf } from '../lib/roles.js'
import { useSession } from '../lib/session.js'

const STAGES = ['可行性評估', '提案', '範圍確認', '議價', '簽約'] // STG-01

// 篩選下拉：可見標籤＋選項（照 mockup：冒號前當標籤）
function Select({ id, label, value, options, onChange }) {
  return (
    <div className="cd-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="cd-select" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o)).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  )
}

function CaseList({ client, role }) {
  const { data, error, assign } = useCaseList(client.code)
  const [filters, setFilters] = useState({ kind: '', stage: '', lead: '', owner: '', q: '' })
  const [assigning, setAssigning] = useState(null) // 正在指派的案件代碼
  if (error) return <Notice kind="danger" label="讀取失敗">{error}</Notice>
  if (!data) return <Loading />

  const all = caseRows(data)
  const rows = filterCases(all, filters, data.aliases)
  const set = (key) => (value) => setFilters((f) => ({ ...f, [key]: value }))
  const all_ = (label) => [{ value: '', label }]
  const target = all.find((r) => r.id === assigning)
  // 動作欄：開啟案件；業務主管另有指派／改派（FUP-02、PERM-03）
  const actions = (r) => {
    const verb = assignAction(role, r)
    return (
      <div key="actions" className="app-row">
        {verb && <Button kind={verb === '指派' ? 'primary' : 'secondary'} onClick={() => setAssigning(r.id)}>{verb}</Button>}
        <Button to={pathOf('w04', { caseNo: r.case_no })}>開啟</Button>
      </div>
    )
  }

  return (
    <div className="app-stack">
      <div className="app-row app-row-end">
        {/* 已略過、處理失敗的素材在 W02 的頁籤裡（INT-02、INT-08） */}
        <Button to={pathOf('w02')}>已略過、處理失敗的素材（進件匣）</Button>
      </div>
      <section className="app-stack-sm" aria-label="篩選">
        <h2 className="app-h3">篩選</h2>
        <div className="app-row">
          <Select id="f-kind" label="新案／既有" value={filters.kind} options={[...all_('全部'), '新案', '既有']} onChange={set('kind')} />
          <Select id="f-stage" label="階段" value={filters.stage} options={[...all_('全部'), ...STAGES]} onChange={set('stage')} />
          <Select id="f-lead" label="判定" value={filters.lead} options={[...all_('全部'), '線索', '待補']} onChange={set('lead')} />
          <Select id="f-owner" label="負責業務" value={filters.owner} options={ownerOptions(data.people)} onChange={set('owner')} />
          <div className="cd-field app-grow">
            <label htmlFor="f-search">搜尋</label>
            <input id="f-search" className="cd-input" type="search" placeholder="搜尋客戶、別名或案件編號" value={filters.q} onChange={(e) => set('q')(e.target.value)} />
          </div>
        </div>
      </section>
      <p className="app-sm app-muted">{listSummary(all)}{rows.length !== all.length && `；符合篩選 ${rows.length} 件`}</p>
      {all.length === 0 ? (
        <p className="app-muted">還沒有案件。既有案件要先匯入案件追蹤表（STG-05），新案從進件匣上傳素材後產生（INT-05）</p>
      ) : rows.length === 0 ? (
        <p className="app-muted">沒有符合篩選的案件</p>
      ) : (
        <DataTable
          caption="案件清單"
          columns={['案件編號', '客戶', '負責業務', '階段', '狀態', '判定', '下一步', '新案', '紀錄', '動作']}
          rows={rows.map((r) => ({
            key: r.id,
            className: r.is_imported ? undefined : 'app-row-new',
            cells: [
              r.case_no,
              r.customer_name,
              r.owner_person_id ? r.owner : <Tag key="owner" text="待指派" />,
              <span key="stage" className="cd-stage">{r.stage}</span>,
              <Tag key="status" text={r.status} />,
              r.lead === '—' ? '—' : <Tag key="lead" text={r.lead} />,
              r.next,
              r.is_imported ? '' : <StatusTag key="new">新</StatusTag>,
              r.ownerLog ?? r.importNote ?? '',
              actions(r),
            ],
          }))}
        />
      )}
      <div className="app-stack-sm app-sm app-muted">
        <p>新案＝歸戶後不在案件追蹤表的案件；判定：三要素（窗口、預計啟動日、預算）與必填都齊＝線索，缺任一＝待補（INT-05、LEAD-01、LEAD-02）。需求單整理好之前，判定顯示「—」。</p>
        {role === 'manager' && <p>新案先列「待指派」，由業務主管按「指派」選負責業務；之後轉手按「改派」。指派、改派都會留異動紀錄（FUP-02、PERM-03、STG-03）。</p>}
        <p>既有案件是上線時從案件追蹤表一次匯入的，每筆有一筆「系統匯入」紀錄，核准紀錄標「匯入，無明細」（STG-05）。</p>
      </div>
      {target && <OwnerDialog key={target.id} row={target} people={data.people} onAssign={assign} onClose={() => setAssigning(null)} />}
    </div>
  )
}

export default function W03CasesPage() {
  const { client, role } = useSession()
  // key：切換成別家公司時整頁重來，不會留著上一家的資料（PERM-02）
  return (
    <PageFrame page="w03" title="案件清單">
      {client && <CaseList key={client.code} client={client} role={role} />}
    </PageFrame>
  )
}
