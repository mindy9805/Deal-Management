// 共用元件展示頁（#/ui）：每個共用元件放一次，對照 mockup 與 docs/共用元件.md 用（e-1）。
// 所有資料都是假資料（範例公司、範例案件），金額與日期只是展示值，不是業務數字。
import { useState } from 'react'
import AppShell from '../components/AppShell.jsx'
import Button from '../components/Button.jsx'
import DataTable from '../components/DataTable.jsx'
import Icon from '../components/Icon.jsx'
import Modal from '../components/Modal.jsx'
import { StatusTag, Tag, TagCell } from '../components/StatusTag.jsx'
import Tabs from '../components/Tabs.jsx'
import { dateFull, dateShort, dateShortWeek, dateTime, money } from '../lib/format.js'
import { can } from '../lib/roles.js'

const ICON_NAMES = ['success', 'warning', 'danger', 'info', 'calendar', 'sort', 'empty', 'loading', 'lock']

// 身分切換的假選項：每家三個角色，value 用「公司代號-角色」。
const COMPANIES = ['A', 'B', 'C']
const ROLE_LABEL = { gm: '範例總經理', manager: '範例業務主管', sales: '範例業務' }
const IDENTITY_GROUPS = COMPANIES.map((c) => ({
  label: `範例公司 ${c}`,
  options: ['gm', 'manager', 'sales'].map((r) => ({ value: `${c}-${r}`, label: `${ROLE_LABEL[r]}（${c}）` })),
}))

const SAMPLE_ROWS = [
  { key: 1, cells: ['範例案件 1', <Tag key="t" text="待補資料" />, dateShort('2026-10-08'), money(80880)] },
  { key: 2, cells: ['範例案件 2', <Tag key="t" text="已核准" />, dateShort('2026-10-13'), money(302764)] },
  {
    key: 3,
    cells: ['範例案件 3', <TagCell key="t" parts={[{ tag: '已整理' }, { tag: '衝突' }, '燈光 要 → 不要']} />, dateShort('2026-10-14'), '—'],
  },
]

export default function UiDemoPage() {
  const [identity, setIdentity] = useState('A-sales')
  const [tab, setTab] = useState('a')
  const [dialogOpen, setDialogOpen] = useState(false)
  const role = identity.split('-')[1]

  return (
    <AppShell
      role={role}
      page="w01"
      title="共用元件展示"
      subtitle="e-1：每個元件放一次，資料都是假資料"
      identity={{ groups: IDENTITY_GROUPS, value: identity, onChange: setIdentity }}
    >
      <div className="app-stack">
        <section className="cd-card app-stack-sm" aria-labelledby="ui-shell">
          <h2 id="ui-shell" className="app-h2">AppShell、SideNav、IdentitySwitch</h2>
          <p className="app-sm">
            這一頁的外框就是 AppShell。用上方「身分切換」換成業務主管或總經理，左側選單會跟著換。目前角色：
            <StatusTag>{ROLE_LABEL[role]}</StatusTag>
          </p>
        </section>

        <section className="cd-card app-stack-sm" aria-labelledby="ui-button">
          <h2 id="ui-button" className="app-h2">Button</h2>
          <div className="app-row">
            <Button kind="primary">主要</Button>
            <Button>次要</Button>
            <Button kind="text">文字</Button>
            <Button kind="danger">危險</Button>
            <Button disabled>停用</Button>
            <Button to="/ui">站內連結</Button>
            <Button disabled={!can('edit', role)}>業務才能按（目前{can('edit', role) ? '可按' : '停用'}）</Button>
          </div>
        </section>

        <section className="cd-card app-stack-sm" aria-labelledby="ui-tag">
          <h2 id="ui-tag" className="app-h2">StatusTag、Tag、TagCell</h2>
          <div className="app-row">
            <StatusTag kind="success">成功</StatusTag>
            <StatusTag kind="warning">警示</StatusTag>
            <StatusTag kind="danger">錯誤</StatusTag>
            <StatusTag kind="info">資訊</StatusTag>
            <StatusTag>中性</StatusTag>
          </div>
          <div className="app-row">
            <Tag text="已逾期" />
            <Tag text="快到期報價" />
            <Tag text="待指派" />
            <Tag text="生效中" />
            <Tag text="新案" />
            <Tag text="—" />
          </div>
          <TagCell parts={[{ tag: '已整理' }, { tag: '衝突' }, '燈光 要 → 不要']} />
        </section>

        <section className="cd-card app-stack-sm" aria-labelledby="ui-tabs">
          <h2 id="ui-tabs" className="app-h2">Tabs</h2>
          <Tabs
            items={[
              { key: 'a', label: '頁籤一', selected: tab === 'a' },
              { key: 'b', label: '頁籤二', selected: tab === 'b' },
              { key: 'c', label: '停用', disabled: true },
            ]}
            onSelect={setTab}
          />
          <p className="app-sm">目前選中：{tab === 'a' ? '頁籤一' : '頁籤二'}</p>
        </section>

        <section className="cd-card app-stack-sm" aria-labelledby="ui-table">
          <h2 id="ui-table" className="app-h2">DataTable</h2>
          <DataTable
            caption="範例案件清單"
            rowHeader
            columns={[{ label: '案件' }, { label: '狀態' }, { label: '日期' }, { label: '建議報價', money: true }]}
            rows={SAMPLE_ROWS}
          />
        </section>

        <section className="cd-card app-stack-sm" aria-labelledby="ui-modal">
          <h2 id="ui-modal" className="app-h2">Modal</h2>
          <div className="app-row">
            <Button onClick={() => setDialogOpen(true)}>開啟對話框</Button>
          </div>
          <Modal
            open={dialogOpen}
            title="範例對話框"
            onClose={() => setDialogOpen(false)}
            footer={
              <>
                <Button onClick={() => setDialogOpen(false)}>取消</Button>
                <Button kind="primary" onClick={() => setDialogOpen(false)}>
                  確認
                </Button>
              </>
            }
          >
            <p>這是對話框的內容。按「關閉」、「取消」或 Esc 都會關掉。</p>
          </Modal>
        </section>

        <section className="cd-card app-stack-sm" aria-labelledby="ui-icon">
          <h2 id="ui-icon" className="app-h2">Icon</h2>
          <div className="app-row">
            {ICON_NAMES.map((n) => (
              <span key={n} className="app-row app-sm">
                <Icon name={n} label={n} />
                {n}
              </span>
            ))}
          </div>
        </section>

        <section className="cd-card app-stack-sm" aria-labelledby="ui-format">
          <h2 id="ui-format" className="app-h2">src/lib/format.js（只顯示，不計算）</h2>
          <ul className="app-plain-list">
            <li>money(80880) → {money(80880)}</li>
            <li>dateFull(&apos;2026-10-14&apos;) → {dateFull('2026-10-14')}</li>
            <li>dateShort(&apos;2026-10-14&apos;) → {dateShort('2026-10-14')}</li>
            <li>dateShortWeek(&apos;2026-10-14&apos;) → {dateShortWeek('2026-10-14')}</li>
            <li>dateTime(&apos;2026-10-14T09:30&apos;) → {dateTime('2026-10-14T09:30')}</li>
          </ul>
        </section>
      </div>
    </AppShell>
  )
}
