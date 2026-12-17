/* W08 核准匣：畫面元件（只負責呈現；步驟 5-d，T-13）
   規則：APV-01、APV-02、APV-04、APV-06、APV-08、CORE-02、CORE-03、CORE-04、PERM-02、NFR-06
   - 資料與動作都從 props 進來；不連資料庫、不讀網址。
   - 金額、毛利率、核准層級的文字一律顯示 props 的值，畫面不估、不算、不改（CORE-03）。
   - 電腦版：左邊待核清單、右邊明細；手機版（app-only-mobile）：清單 → 明細 → 完成，三個畫面，按鈕至少 44px 高（逐字稿 [08:37]）。
   - 業務主管與總經理共用同一個畫面；總經理多兩個頁籤（待我加核、代核）。 */
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import Icon from '../../components/Icon.jsx'
import Modal from '../../components/Modal.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import Tabs from '../../components/Tabs.jsx'
import { dateTime, money } from '../../lib/format.js'

const EMPTY = '—'
const blank = (v) => v === null || v === undefined || v === ''
const showText = (v) => (blank(v) ? EMPTY : v)
const showValue = (row) => (blank(row.value) ? EMPTY : row.kind === 'money' ? money(row.value) : row.value)
// NFR-06：手機上按鈕至少 44px 高，方便手指點
const TOUCH = { minHeight: '44px' }
// 清單裡短的欄位不折行，長的理由欄才折行
const NOWRAP = { whiteSpace: 'nowrap' }

const DONE_KIND = { approved: 'success', waiting: 'info', rejected: 'danger' }

/* 明細：內部數字、低於底價理由、層級判定、這一輪核准紀錄、核准與退回 */
function Detail({ row, role, busy, onDecide, onBack, touch }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const style = touch ? TOUCH : undefined
  const idPrefix = touch ? 'w08m' : 'w08'
  const { detail } = row
  const proxy = role === 'gm' && row.waiting_for === 'manager'

  function reject() {
    if (reason.trim() === '') {
      setError('退回要填原因')
      return
    }
    setError(null)
    onDecide(row.id, 'rejected', reason.trim())
  }

  return (
    <section className="cd-card cd-approval app-stack" aria-label="核准內容" data-rule="APV-01、APV-02、APV-06、APV-08、CORE-02、CORE-04">
      {touch && onBack && (
        <div>
          <Button kind="text" onClick={onBack} style={style}>
            ← 回清單
          </Button>
        </div>
      )}
      <div className="app-row-between">
        <h2 className="app-h2">
          {detail.title} <span className="app-sm app-muted">送核 {showText(dateTime(detail.submitted_at))}</span>
        </h2>
        {detail.preview_to && (
          <Button to={detail.preview_to} style={style}>
            看報價單預覽
          </Button>
        )}
      </div>

      {proxy && (
        <div className="cd-notice" data-rule="CORE-02">
          <StatusTag kind="warning">代核</StatusTag>
          <p>主管這一關還沒核准，你核准會由總經理代為處理主管關。</p>
        </div>
      )}

      <section className="app-stack-sm">
        <h3 className="app-h3">內部數字（只在 W06、W08 出現）</h3>
        <DataTable
          caption="內部數字"
          rowHeader
          columns={[{ label: '項目' }, { label: '數值', money: true }]}
          rows={detail.internal.map((r) => ({ key: r.item, cells: [r.item, <span key="v" className="app-num">{showValue(r)}</span>] }))}
          data-rule="QUOTE-01"
        />
      </section>

      {detail.below_floor_reason && (
        <div className="cd-notice cd-notice-warning" data-rule="CORE-04">
          <StatusTag kind="warning">低於公司底價的理由（業務填）</StatusTag>
          <p>{detail.below_floor_reason}</p>
        </div>
      )}

      <section className="cd-card app-stack-sm" data-rule="APV-02、APV-04">
        <h3 className="app-h3">核准層級判定（程式）</h3>
        <p className="app-sm">{showText(row.level_label)}</p>
        {detail.level_lines.map((line, i) => (
          <p key={i} className="app-sm">
            {line}
          </p>
        ))}
      </section>

      {detail.approvals.length > 0 && (
        <section className="app-stack-sm" data-rule="APV-06">
          <h3 className="app-h3">這一輪的核准紀錄</h3>
          <DataTable
            caption="這一輪的核准紀錄"
            columns={['關卡', '結果', '核准人', '時間']}
            rows={detail.approvals.map((a, i) => ({
              key: `a-${i}`,
              cells: [a.step_label, a.decision_label, `${showText(a.approver_name)}${a.is_proxy ? '（代核）' : ''}`, showText(dateTime(a.at))],
            }))}
          />
        </section>
      )}

      <div className="cd-field">
        <label htmlFor={`${idPrefix}-reject`}>退回原因</label>
        <input
          id={`${idPrefix}-reject`}
          className="cd-input"
          type="text"
          placeholder="退回時必填，業務會在 W06 看到"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value)
            setError(null)
          }}
          disabled={busy}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? `${idPrefix}-reject-error` : undefined}
        />
        {error && (
          <p id={`${idPrefix}-reject-error`} className="cd-field-error" role="alert">
            <Icon name="danger" />
            <span>{error}</span>
          </p>
        )}
      </div>

      <div className="app-row">
        <Button kind="primary" disabled={busy} onClick={() => setConfirmOpen(true)} style={style}>
          核准
        </Button>
        <Button disabled={busy} onClick={reject} style={style}>
          退回（回到業務）
        </Button>
      </div>

      <div className="app-stack-sm app-sm app-muted" data-rule="APV-08、APV-06">
        <p>核准後這一版的金額、項目與範圍就鎖定，業務要改只能開新版本重新送核。</p>
        <p>核准人以人員名單為準，信件中自稱主管的不算。</p>
      </div>

      <Modal
        open={confirmOpen}
        title="確定核准這份報價？"
        onClose={() => setConfirmOpen(false)}
        footer={
          <>
            <Button onClick={() => setConfirmOpen(false)} style={style}>
              取消
            </Button>
            <Button
              kind="primary"
              style={style}
              onClick={() => {
                setConfirmOpen(false)
                onDecide(row.id, 'approved', null)
              }}
            >
              確定核准
            </Button>
          </>
        }
      >
        <p>{detail.title}</p>
        <p className="app-sm app-muted">核准後版本鎖定（APV-08）。</p>
      </Modal>
    </section>
  )
}

function DoneCard({ done, onClose, touch }) {
  return (
    <section className="cd-card app-stack-sm" aria-live="polite" data-rule="APV-01、APV-08">
      <StatusTag kind={DONE_KIND[done.kind] || 'neutral'}>{done.title}</StatusTag>
      {done.lines.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      <div>
        <Button onClick={onClose} style={touch ? TOUCH : undefined}>
          回核准匣
        </Button>
      </div>
    </section>
  )
}

export default function W08View({ role, loading = false, error = null, tabs = null, rows = [], selectedId = null, mobileDetail = false, busy = false, message = null, done = null, onSelect, onBack, onTab, onDecide, onDoneClose }) {
  const call = (fn, ...args) => typeof fn === 'function' && fn(...args)
  const isGm = role === 'gm'
  // 電腦版：沒選就顯示第一筆；手機版：要點了才進明細
  const desktopRow = rows.find((r) => r.id === selectedId) ?? rows[0] ?? null
  const mobileRow = mobileDetail ? rows.find((r) => r.id === selectedId) ?? null : null

  if (loading) {
    return (
      <p className="app-row" role="status">
        <Icon name="loading" />
        <span>載入中…</span>
      </p>
    )
  }
  if (error) {
    return (
      <div className="cd-notice" role="alert">
        <StatusTag kind="danger">讀取失敗</StatusTag>
        <p>{error}</p>
      </div>
    )
  }

  const notice = message && (
    <div className="cd-notice" role={message.kind === 'error' ? 'alert' : 'status'} data-rule="PERM-02">
      <StatusTag kind={message.kind === 'error' ? 'danger' : 'success'}>{message.kind === 'error' ? '沒有完成' : '完成'}</StatusTag>
      <p>{message.text}</p>
    </div>
  )

  const tabBar = tabs && (
    <Tabs
      items={tabs.map((t) => ({ key: t.key, label: `${t.label}（${t.count}）`, selected: t.selected }))}
      onSelect={(key) => call(onTab, key)}
    />
  )

  if (done) {
    return (
      <div className="app-stack">
        {tabBar}
        <DoneCard done={done} onClose={onDoneClose} />
      </div>
    )
  }

  const empty = (
    <p className="app-muted" role="status">
      目前沒有等你核准的報價。
    </p>
  )

  const queue = (
    <DataTable
      caption="待核清單"
      columns={isGm ? ['報價單', '客戶', '主管', '為什麼要總經理'] : ['報價單', '客戶', '送核人', '層級']}
      rows={rows.map((r) => ({
        key: r.id,
        className: r.id === desktopRow?.id ? 'app-row-selected' : undefined,
        cells: [
          // 選中列的底色是淺藍，文字用一般文字色，才看得清楚（Design System D5）
          <Button key="b" kind="text" onClick={() => call(onSelect, r.id)} aria-current={r.id === desktopRow?.id ? 'true' : undefined} style={r.id === desktopRow?.id ? { color: 'inherit' } : undefined}>
            {`${showText(r.case_no)} 第 ${r.version_no} 版`}
          </Button>,
          <span key="c" style={NOWRAP}>{showText(r.customer_name)}</span>,
          <span key="s" style={NOWRAP}>{isGm ? (r.waiting_for === 'gm' ? `${showText(r.manager_name)} 已核` : '主管未核') : showText(r.submitter_name)}</span>,
          isGm ? showText(r.reason) : <StatusTag key="l" kind="info">{showText(r.level_label)}</StatusTag>,
        ],
      }))}
      data-rule="PERM-02"
    />
  )

  return (
    <div className="app-stack" data-rule="APV-01～APV-06、CORE-02">
      {notice}
      {tabBar}

      {rows.length === 0 ? (
        empty
      ) : (
        <>
          {/* 電腦版 */}
          <div className="app-grid-main-side app-only-desktop">
            <section className="app-stack-sm" aria-label="待核清單">
              {queue}
            </section>
            {desktopRow && <Detail key={desktopRow.id} row={desktopRow} role={role} busy={busy} onDecide={onDecide} />}
          </div>

          {/* 手機版：清單 → 明細 */}
          <div className="app-only-mobile app-stack-sm">
            {mobileRow ? (
              <Detail key={mobileRow.id} row={mobileRow} role={role} busy={busy} onDecide={onDecide} onBack={onBack} touch />
            ) : (
              <>
                {rows.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="cd-card app-card-link"
                    onClick={() => call(onSelect, r.id, true)}
                    style={{ ...TOUCH, textAlign: 'start', font: 'inherit', cursor: 'pointer' }}
                  >
                    <strong>{`${showText(r.customer_name)}　${showText(r.case_no)}　第 ${r.version_no} 版`}</strong>
                    <span className="app-sm">{isGm ? showText(r.reason) : `${showText(r.submitter_name)} 送核｜${showText(r.level_label)}`}</span>
                    <span className="app-sm app-muted">送核 {showText(dateTime(r.submitted_at))}</span>
                  </button>
                ))}
                <p className="app-sm app-muted">點一筆看內容，再核准或退回。</p>
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
