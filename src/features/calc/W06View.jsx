/* W06 報價試算：畫面元件（只負責呈現）
   - 資料與按鈕動作全部從 props 進來；不連資料庫、不呼叫網路、不讀網址。
   - 金額、毛利率、核准層級一律顯示 props 的值，畫面不估、不算、不改（CORE-03）。
   - 唯一允許的比較：新報價 < 公司底價時，理由必填（CALC-07）。
   - 頁首、外框、案件頁籤由外層 W06CalcPage（PageFrame）負責，這裡不做。
   - 檔案由 Carolyn 產出（c-2），Hsuan 在 5-d 修改：匯入案件改價、只有填寫人能刪手動項目、
     刪除前確認、試算失敗時可刪手動項目、訊息分成功與錯誤、退回原因改讀 quote.reject、唯讀時仍可預覽。 */
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import Modal from '../../components/Modal.jsx'
import Icon from '../../components/Icon.jsx'
import { money, dateTime } from '../../lib/format.js'

/* ---------- 顯示用小工具（只做顯示，不做計算） ---------- */

const EMPTY = '—'
const isBlank = (v) => v === null || v === undefined || v === ''
const showMoney = (v) => (isBlank(v) ? EMPTY : money(v))
const showTime = (v) => (isBlank(v) ? EMPTY : dateTime(v))
const showText = (v) => (isBlank(v) ? EMPTY : v)

/* 把使用者打的字轉成整數元：接受千分位逗號與空白，送出前去掉；格式不對回傳 null */
function parseWholeNumber(text) {
  const cleaned = String(text ?? '').replace(/[,，\s]/g, '')
  if (!/^\d+$/.test(cleaned)) return null
  const n = Number(cleaned)
  return Number.isSafeInteger(n) ? n : null
}

/* 安全呼叫外層傳進來的動作（沒傳就不做事） */
function call(fn, ...args) {
  if (typeof fn === 'function') fn(...args)
}

/* 報價單狀態 → 標籤顏色 */
const QUOTE_STATUS_KIND = {
  draft: 'neutral',
  submitted: 'info',
  approved: 'success',
  rejected: 'danger',
}

/* 議價提示 → 標籤顏色（CALC-06） */
const NEGOTIATION_KIND = {
  below_floor: 'danger',
  room: 'warning',
  enough: 'success',
  none: 'neutral',
}

function negotiationText(n) {
  if (!n) return null
  if (n.kind === 'below_floor') return `${showText(n.label)}，差額 ${showMoney(n.amount)}`
  if (n.kind === 'room') return `${showText(n.label)} ${showMoney(n.amount)}`
  return showText(n.label)
}

/* 欄位下方的錯誤提示 */
function FieldError({ id, text }) {
  if (!text) return null
  return (
    <p id={id} className="app-row app-sm" role="alert">
      <Icon name="danger" />
      <span>{text}</span>
    </p>
  )
}

/* ---------- 主元件 ---------- */

export default function W06View(props) {
  const {
    view,
    busy = false,
    message = null,
    onRun,
    onReprice,
    onRestore,
    onAddItem,
    onRemoveItem,
  } = props

  const calc = view?.calc ?? null
  const quote = view?.quote ?? null
  const canEdit = Boolean(view?.can_edit)
  const locked = Boolean(busy) || !canEdit // 不能操作：處理中或唯讀
  const requirementStatus = view?.requirement?.status
  const requirementOk = requirementStatus === 'confirmed'
  const requirementVersion = view?.requirement?.version_no
  // 公司底價：試算案件用試算結果；匯入案件沒有試算，用報價這一版存的推算底價（Q-067-7）
  const floorPrice = !isBlank(calc?.floor_price) ? calc.floor_price : (quote?.floor_price ?? null)

  /* 改價輸入框：預設放 quote.price_net；報價換版本或價格變了就重新帶入 */
  const priceSeed = quote ? `${quote.id}|${quote.version_no}|${quote.price_net}` : 'none'
  const initialPriceText = quote && !isBlank(quote.price_net) ? money(quote.price_net) : ''
  const [seenSeed, setSeenSeed] = useState(priceSeed)
  const [priceText, setPriceText] = useState(initialPriceText)
  const [reasonText, setReasonText] = useState('')
  const [priceError, setPriceError] = useState(null)
  const [reasonError, setReasonError] = useState(null)
  if (priceSeed !== seenSeed) {
    setSeenSeed(priceSeed)
    setPriceText(initialPriceText)
    setReasonText('')
    setPriceError(null)
    setReasonError(null)
  }

  /* 手動新增計價項目的對話框 */
  const [addOpen, setAddOpen] = useState(false)
  const [addName, setAddName] = useState('')
  const [addAmount, setAddAmount] = useState('')
  const [addNameError, setAddNameError] = useState(null)
  const [addAmountError, setAddAmountError] = useState(null)

  /* 刪除手動項目前的確認對話框（Q-088-1：刪除會改價，送核後要重新送核，APV-05） */
  const [removeTarget, setRemoveTarget] = useState(null)

  if (!view) return null

  /* ---------- 動作 ---------- */

  function run() {
    call(onRun)
  }

  function applyReprice() {
    const price = parseWholeNumber(priceText)
    const priceOk = price !== null && price > 0
    const reason = reasonText.trim()
    // 唯一允許的比較：新報價低於公司底價時，理由必填（真正的判斷在後端）
    const needReason = priceOk && !isBlank(floorPrice) && price < floorPrice && reason === ''

    setPriceError(priceOk ? null : '請輸入大於 0 的整數金額')
    setReasonError(needReason ? '低於公司底價，必填一句理由' : null)
    if (!priceOk || needReason) return

    call(onReprice, price, reason === '' ? null : reason)
  }

  function restore() {
    setPriceError(null)
    setReasonError(null)
    setReasonText('')
    call(onRestore)
  }

  function formatPriceOnBlur() {
    const n = parseWholeNumber(priceText)
    if (n !== null) setPriceText(money(n))
  }

  function openAdd() {
    setAddName('')
    setAddAmount('')
    setAddNameError(null)
    setAddAmountError(null)
    setAddOpen(true)
  }

  function closeAdd() {
    setAddOpen(false)
  }

  function saveAdd() {
    const name = addName.trim()
    const amount = parseWholeNumber(addAmount)
    const nameOk = name !== ''
    const amountOk = amount !== null && amount >= 0

    setAddNameError(nameOk ? null : '請填寫項目名稱')
    setAddAmountError(amountOk ? null : '請輸入 0 以上的整數金額')
    if (!nameOk || !amountOk) return

    call(onAddItem, name, amount)
    setAddOpen(false)
  }

  function askRemove(item) {
    setRemoveTarget(item)
  }

  function closeRemove() {
    setRemoveTarget(null)
  }

  function confirmRemove() {
    if (removeTarget) call(onRemoveItem, removeTarget.key)
    setRemoveTarget(null)
  }

  /* 只有填寫人能刪自己的手動項目（QUOTE-02；後端也會檢查）：看 can_remove */
  function removeButton(item) {
    if (!item.manual || !item.can_remove || !canEdit) return ''
    return (
      <Button kind="text" onClick={() => askRemove(item)} disabled={locked}>
        刪除
      </Button>
    )
  }

  /* ---------- 各種畫面狀態 ---------- */

  /* 需求單不是 confirmed：不顯示任何金額，試算按鈕停用（REQ-11） */
  function renderRequirementLocked() {
    return (
      <div className="cd-notice app-stack-sm" data-rule="REQ-11">
        <StatusTag kind="warning">試算鎖住中</StatusTag>
        <p>{view?.requirement?.lock_text || '需求單確認後才能試算。'}</p>
        <div className="app-row">
          <Button to={view?.requirement_to}>到需求單（W04）</Button>
          <Button kind="primary" disabled>
            試算
          </Button>
        </div>
      </div>
    )
  }

  /* 還沒試算：只有「試算」按鈕 */
  function renderNotRun() {
    return (
      <section className="cd-card app-stack-sm" aria-labelledby="w06-run" data-rule="REQ-11">
        <h3 id="w06-run" className="app-h3">
          報價試算
        </h3>
        <p className="app-sm app-muted">
          需求單已確認{isBlank(requirementVersion) ? '' : `（第 ${requirementVersion} 版）`}，還沒有試算結果。
        </p>
        <div className="app-row">
          <Button kind="primary" onClick={run} disabled={locked}>
            試算
          </Button>
        </div>
      </section>
    )
  }

  /* 需求單改版了：舊版的金額一律不顯示，只能重新試算（REQ-11） */
  function renderStale() {
    return (
      <section className="cd-card app-stack-sm" data-rule="REQ-11">
        <StatusTag kind="warning">試算已過期</StatusTag>
        <p>
          需求單已更新{isBlank(requirementVersion) ? '' : `為第 ${requirementVersion} 版`}，上一次試算是舊版的，請重新試算。
        </p>
        <div className="app-row">
          <Button kind="primary" onClick={run} disabled={locked}>
            試算
          </Button>
        </div>
      </section>
    )
  }

  /* 試算失敗：不顯示任何金額，也不顯示改價區（CALC-09）。
     手動項目仍列出（只列名稱與填寫人、不列金額），讓填錯的人可以刪掉再試算（QUOTE-02）。 */
  function renderFailed() {
    const err = calc.error || {}
    const missing = Array.isArray(err.missing_fields) ? err.missing_fields : []
    const manualItems = (Array.isArray(calc.items) ? calc.items : []).filter((it) => it.manual)
    return (
      <div className="app-stack">
        {renderFailedNotice(err, missing)}
        {manualItems.length > 0 && (
          <section className="app-stack-sm" aria-labelledby="w06-failed-manual" data-rule="QUOTE-02">
            <h3 id="w06-failed-manual" className="app-h3">
              手動項目
            </h3>
            <DataTable
              caption="手動項目"
              columns={[{ label: '項目' }, { label: '填寫人' }, { label: '操作' }]}
              rows={manualItems.map((it, i) => ({
                key: it.key ?? `manual-${i}`,
                cells: [showText(it.name), showText(it.author_name), removeButton(it)],
              }))}
            />
          </section>
        )}
      </div>
    )
  }

  function renderFailedNotice(err, missing) {
    return (
      <div className="cd-notice app-stack-sm" role="alert" data-rule="CALC-09">
        <StatusTag kind="danger">試算失敗</StatusTag>
        <p>
          <strong>{showText(err.reason)}</strong>
        </p>
        {!isBlank(err.where) && <p>發生位置：{err.where}</p>}
        {view.notify_manager && (
          <p>請通知匯入設定檔的業務主管{view.notify_manager.name ? ` ${view.notify_manager.name}` : ''}修正設定檔，重新匯入後再試算。</p>
        )}
        {view.newer_config && (
          <p>
            設定檔已有新版，請到需求單按「重新整理需求單」，確認後再試算。{' '}
            <Button to={view.requirement_to}>到需求單（W04）</Button>
          </p>
        )}
        {missing.length > 0 && (
          <div className="app-stack-sm">
            <p>缺少的欄位：</p>
            <ul className="app-sm">
              {missing.map((field) => (
                <li key={field}>
                  <code>{field}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!isBlank(calc.at) && (
          <p className="app-sm app-muted">
            試算時間 {showTime(calc.at)}｜試算人 {showText(calc.by_name)}
          </p>
        )}
        <div className="app-row">
          <Button kind="primary" onClick={run} disabled={locked}>
            重新試算
          </Button>
        </div>
      </div>
    )
  }

  /* 「試算輸入」裡的名稱與值清單 */
  function renderValueList(title, list) {
    if (!Array.isArray(list) || list.length === 0) return null
    return (
      <div className="app-stack-sm">
        <p className="app-sm app-muted">{title}</p>
        <ul className="app-sm">
          {list.map((v, i) => (
            <li key={v.code || `${title}-${i}`}>
              {showText(v.name)}：{showText(v.value_display)}
            </li>
          ))}
        </ul>
      </div>
    )
  }

  /* 報價單狀態與這一輪核准紀錄（APV-05） */
  function renderQuoteStatus() {
    if (!quote) return null
    const approvals = Array.isArray(quote.approvals) ? quote.approvals : []
    const showApprovals = quote.status !== 'draft' && approvals.length > 0
    // 退回原因由資料轉換給（quote.reject），畫面不從核准紀錄猜（APV-01：退回要填原因）
    const rejectNote = quote.status === 'rejected' ? (quote.reject ?? null) : null

    return (
      <section className="cd-card app-stack-sm" aria-labelledby="w06-qs" data-rule="APV-05">
        <div className="app-row">
          <h3 id="w06-qs" className="app-h3">
            報價單狀態
          </h3>
          <StatusTag kind={QUOTE_STATUS_KIND[quote.status] || 'neutral'}>{showText(quote.status_label)}</StatusTag>
        </div>
        {!isBlank(quote.version_no) && <p className="app-sm app-muted">報價第 {quote.version_no} 版</p>}

        {quote.status === 'rejected' && (
          <div className="cd-notice app-stack-sm">
            <StatusTag kind="danger">退回原因</StatusTag>
            <p>{showText(rejectNote?.reason)}</p>
            {rejectNote && (
              <p className="app-sm app-muted">
                {showText(rejectNote.step_label)}｜{showText(rejectNote.approver_name)}
                {rejectNote.is_proxy ? '（代理）' : ''}｜{showTime(rejectNote.at)}
              </p>
            )}
          </div>
        )}

        {showApprovals && (
          <DataTable
            caption="核准紀錄（這一輪）"
            columns={[
              { label: '關卡' },
              { label: '結果' },
              { label: '核准人' },
              { label: '是否代理' },
              { label: '理由' },
              { label: '時間' },
            ]}
            rows={approvals.map((a, i) => ({
              key: `apv-${i}`,
              cells: [
                showText(a.step_label),
                showText(a.decision_label),
                showText(a.approver_name),
                a.is_proxy ? '是' : '否',
                showText(a.reason),
                showTime(a.at),
              ],
            }))}
          />
        )}
      </section>
    )
  }

  /* 改價區（CALC-07、CORE-04、APV-05）：試算案件與匯入案件共用 */
  function renderReprice() {
    const levelReasons = quote && Array.isArray(quote.level_reasons) ? quote.level_reasons : []
    return (
      <section className="cd-card app-stack-sm" aria-labelledby="w06-rp" data-rule="CALC-07">
        <div className="app-row">
          <h3 id="w06-rp" className="app-h3">
            改價
          </h3>
          <span className="app-sm app-muted">人工操作</span>
        </div>
        <div className="app-grid-2">
          <div className="cd-field">
            <label htmlFor="w06-price">新報價（未稅）</label>
            <input
              id="w06-price"
              className="cd-input app-num"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={priceText}
              onChange={(e) => {
                setPriceText(e.target.value)
                setPriceError(null)
              }}
              onBlur={formatPriceOnBlur}
              disabled={locked}
              aria-invalid={priceError ? 'true' : undefined}
              aria-describedby={priceError ? 'w06-price-error' : undefined}
            />
            <FieldError id="w06-price-error" text={priceError} />
          </div>
          <div className="app-stack-sm app-sm">
            {quote ? (
              <>
                <p>
                  目前報價 {showMoney(quote.price_net)}（未稅）｜含稅 {showMoney(quote.gross)}
                </p>
                <p>毛利率 {showText(quote.margin_pct)}</p>
                <p>核准層級：{showText(quote.level_label)}</p>
                {levelReasons.length > 0 && (
                  <ul className="app-muted">
                    {levelReasons.map((r, i) => (
                      <li key={`lv-${i}`}>{r}</li>
                    ))}
                  </ul>
                )}
                {quote.below_floor && (
                  <p data-rule="CORE-04">
                    目前報價低於公司底價
                    {isBlank(quote.below_floor_reason) ? '' : `；理由：${quote.below_floor_reason}`}
                  </p>
                )}
                {!isBlank(quote.base_label) && <p className="app-muted">{quote.base_label}</p>}
              </>
            ) : (
              <p className="app-muted">還沒有報價</p>
            )}
          </div>
        </div>
        <div className="cd-field" data-rule="CORE-04">
          <label htmlFor="w06-reason">改價理由（低於公司底價時必填一句）</label>
          <input
            id="w06-reason"
            className="cd-input"
            type="text"
            autoComplete="off"
            value={reasonText}
            onChange={(e) => {
              setReasonText(e.target.value)
              setReasonError(null)
            }}
            disabled={locked}
            aria-invalid={reasonError ? 'true' : undefined}
            aria-describedby={reasonError ? 'w06-reason-error' : undefined}
          />
          <FieldError id="w06-reason-error" text={reasonError} />
        </div>
        {quote && quote.status !== 'draft' && (
          <p className="app-sm app-muted" data-rule="APV-05">
            改價會產生新版本，需要重新送核。
          </p>
        )}
        <div className="app-row">
          <Button onClick={applyReprice} disabled={locked}>
            套用改價
          </Button>
          <Button onClick={restore} disabled={locked}>
            恢復建議報價
          </Button>
        </div>
      </section>
    )
  }

  /* 改價紀錄（CALC-07） */
  function renderHistory() {
    const history = Array.isArray(view.history) ? view.history : []
    return (
      <section className="app-stack-sm" aria-labelledby="w06-log">
        <h3 id="w06-log" className="app-h3">
          改價紀錄
        </h3>
        {history.length === 0 ? (
          <p className="app-sm app-muted">還沒有改價紀錄</p>
        ) : (
          <DataTable
            caption="改價紀錄"
            columns={[
              { label: '時間' },
              { label: '改價人' },
              { label: '原價', money: true },
              { label: '新價', money: true },
              { label: '毛利率' },
              { label: '層級' },
              { label: '理由' },
              { label: '種類' },
            ]}
            rows={history.map((h, i) => ({
              key: `v${h.version_no ?? ''}-${i}`,
              cells: [
                showTime(h.at),
                showText(h.by_name),
                showMoney(h.from_price),
                showMoney(h.to_price),
                showText(h.margin_pct),
                showText(h.level_label),
                showText(h.reason),
                showText(h.kind_label),
              ],
            }))}
          />
        )}
      </section>
    )
  }

  /* 「建立報價單並預覽 →」：唯讀身分也可以按（mockup page-spec：業務主管、總經理看 W06 時保留可用） */
  function renderPreview() {
    return (
      <div className="app-row-end">
        <Button kind="primary" to={view.preview_to || undefined} disabled={!view.preview_to || Boolean(busy)}>
          建立報價單並預覽 →
        </Button>
      </div>
    )
  }

  /* 匯入的既有案件：沒有試算、只有從案件追蹤表匯入的報價（STG-05）。
     可以改價，底價由匯入的毛利率推算，畫面照 quote.base_label 標「由追蹤表推算」（Q-067-7）。 */
  function renderImported() {
    return (
      <div className="app-grid-2">
        <div className="app-stack">
          <section className="cd-card app-stack-sm" aria-labelledby="w06-imp" data-rule="STG-05">
            <div className="app-row">
              <h3 id="w06-imp" className="app-h3">
                既有案件（匯入）
              </h3>
              <StatusTag kind="neutral">沒有試算</StatusTag>
            </div>
            <p className="app-sm">
              這件案子從案件追蹤表匯入，沒有計價項目明細；改價依匯入的報價與毛利率推算。
            </p>
            {requirementOk && (
              <div className="app-row">
                <Button onClick={run} disabled={locked}>
                  依需求單試算
                </Button>
              </div>
            )}
          </section>
          {renderQuoteStatus()}
        </div>
        <div className="app-stack">
          {renderReprice()}
          {renderHistory()}
          {renderPreview()}
        </div>
      </div>
    )
  }

  /* 試算成功：左右兩欄 */
  function renderSuccess() {
    const items = Array.isArray(calc.items) ? calc.items : []
    const showDelete = canEdit && items.some((it) => it.manual && it.can_remove)
    const caseInfo = view.case || {}

    /* 計價項目表 */
    const itemColumns = [
      { label: '代碼' },
      { label: '項目' },
      { label: '類別' },
      { label: '公式（設定檔）' },
      { label: '金額', money: true },
    ]
    if (showDelete) itemColumns.push({ label: '操作' })

    const itemRows = items.map((it, i) => {
      const nameCell = it.manual ? (
        <div className="app-stack-sm">
          <span className="app-row">
            <span>{showText(it.name)}</span>
            <StatusTag kind="neutral">手動項目</StatusTag>
          </span>
          <span className="app-sm app-muted">填寫人：{showText(it.author_name)}</span>
        </div>
      ) : (
        showText(it.name)
      )
      const cells = [
        isBlank(it.code) ? EMPTY : <code>{it.code}</code>,
        nameCell,
        showText(it.category),
        isBlank(it.formula) ? EMPTY : <code>{it.formula}</code>,
        showMoney(it.amount),
      ]
      if (showDelete) cells.push(removeButton(it))
      return { key: it.key ?? `item-${i}`, cells }
    })

    const costCells = [
      <strong key="label">成本</strong>,
      '',
      '',
      '各項加總',
      <strong key="amount">{showMoney(calc.cost)}</strong>,
    ]
    if (showDelete) costCells.push('')
    itemRows.push({ key: '__cost', className: 'app-row-new', cells: costCells })

    /* 試算結果表 */
    const resultRows = [
      ['cost', '成本', showMoney(calc.cost)],
      ['mgmt_fee', '管理費', showMoney(calc.mgmt_fee)],
      ['cost_plus_mgmt', '成本＋管理費', showMoney(calc.cost_plus_mgmt)],
      ['suggested_price', '建議報價（未稅）', showMoney(calc.suggested_price)],
      ['floor_price', '公司底價（未稅）', showMoney(calc.floor_price)],
      ['price_with_tax', '含稅總價', showMoney(calc.price_with_tax)],
      ['margin_pct', '毛利率', showText(calc.margin_pct)],
    ].map(([key, label, value]) => ({ key, cells: [label, value] }))

    const nego = calc.negotiation

    return (
      <div className="app-grid-2">
        {/* ---------- 左欄 ---------- */}
        <div className="app-stack">
          <section className="cd-card app-stack-sm" aria-labelledby="w06-in" data-rule="REQ-11">
            <h3 id="w06-in" className="app-h3">
              試算輸入（讀已確認的需求單）
            </h3>
            <p className="app-sm app-muted">
              {isBlank(requirementVersion) ? '' : `需求單第 ${requirementVersion} 版｜`}
              試算時間 {showTime(calc.at)}｜試算人 {showText(calc.by_name)}
            </p>
            <p className="app-sm">
              產業設定：{showText(caseInfo.config_label)}｜預算 {showMoney(caseInfo.budget)}（未稅）
            </p>
            {renderValueList('輸入', calc.inputs)}
            {renderValueList('推導', calc.derived)}
            <div className="app-row">
              <Button onClick={run} disabled={locked}>
                重新試算
              </Button>
            </div>
          </section>

          <section className="app-stack-sm" aria-labelledby="w06-items" data-rule="CALC-01～CALC-05">
            <div className="app-row">
              <h3 id="w06-items" className="app-h2">
                計價項目
              </h3>
              <span className="app-sm app-muted">由上而下算，每項四捨五入到元</span>
            </div>
            <DataTable caption="計價項目" columns={itemColumns} rows={itemRows} />
            <div className="app-row" data-rule="QUOTE-02">
              <Button onClick={openAdd} disabled={locked}>
                ＋ 手動新增計價項目
              </Button>
            </div>
          </section>
        </div>

        {/* ---------- 右欄 ---------- */}
        <div className="app-stack">
          <section className="cd-card app-stack-sm" aria-labelledby="w06-res" data-rule="CALC-04">
            <h3 id="w06-res" className="app-h3">
              試算結果（程式計算）
            </h3>
            <DataTable
              caption="試算結果"
              rowHeader
              columns={[{ label: '項目' }, { label: '金額', money: true }]}
              rows={resultRows}
            />
            {nego && (
              <div className="cd-notice" data-rule="CALC-06">
                <StatusTag kind={NEGOTIATION_KIND[nego.kind] || 'neutral'}>議價提示</StatusTag>
                <p>{negotiationText(nego)}</p>
              </div>
            )}
          </section>

          {renderQuoteStatus()}

          {renderReprice()}

          {renderHistory()}

          {renderPreview()}
        </div>
      </div>
    )
  }

  /* ---------- 決定要畫哪一種狀態 ---------- */

  // 需求單待確認或 calc_ready 說不行就鎖住（REQ-11）；匯入案件沒有需求單（'none'）時，有匯入報價就能改價（Q-067-7）
  let body
  if (requirementStatus === 'pending' || view?.requirement?.calc_locked) body = renderRequirementLocked()
  else if (view?.requirement?.stale) body = renderStale()
  else if (calc && calc.status !== 'ok') body = renderFailed() // 不是 ok 一律當失敗，絕不顯示部分金額（CALC-09）
  else if (calc) body = renderSuccess()
  else if (quote) body = renderImported()
  else if (!requirementOk) body = renderRequirementLocked()
  else body = renderNotRun()

  // 訊息分成功與錯誤（message: { kind: 'success' | 'error', text }）；舊的純文字也照樣顯示
  const messageText = typeof message === 'string' ? message : message?.text
  const messageKind = typeof message === 'string' ? null : message?.kind

  return (
    <div
      className="app-stack"
      data-rule="CALC-01～CALC-07、CALC-09、CORE-03、CORE-04、REQ-11、QUOTE-02、APV-05、PERM-03"
    >
      {!isBlank(messageText) && (
        <div
          className="cd-notice app-row"
          role={messageKind === 'error' ? 'alert' : 'status'}
          aria-live={messageKind === 'error' ? 'assertive' : 'polite'}
        >
          {messageKind === 'error' && <StatusTag kind="danger">錯誤</StatusTag>}
          {messageKind === 'success' && <StatusTag kind="success">完成</StatusTag>}
          <p>{messageText}</p>
        </div>
      )}

      {busy && (
        <p className="app-row app-sm" role="status" aria-live="polite">
          <Icon name="loading" />
          <span>處理中</span>
        </p>
      )}

      {!canEdit && (
        <p className="app-row app-sm app-muted" data-rule="PERM-03">
          <Icon name="lock" />
          <span>唯讀：只有本案負責業務可以試算、改價與新增計價項目。</span>
        </p>
      )}

      {body}

      <Modal
        open={addOpen}
        title="手動新增計價項目"
        onClose={closeAdd}
        footer={
          <>
            <Button onClick={closeAdd}>取消</Button>
            <Button kind="primary" onClick={saveAdd} disabled={locked}>
              新增
            </Button>
          </>
        }
      >
        <div className="app-stack-sm" data-rule="QUOTE-02">
          <p className="app-sm app-muted">
            設定檔沒有的項目可以手動新增；會標示「手動項目」與填寫人，金額計入成本並重新試算。
          </p>
          <div className="cd-field">
            <label htmlFor="w06-add-name">項目名稱</label>
            <input
              id="w06-add-name"
              className="cd-input"
              type="text"
              autoComplete="off"
              value={addName}
              onChange={(e) => {
                setAddName(e.target.value)
                setAddNameError(null)
              }}
              aria-invalid={addNameError ? 'true' : undefined}
              aria-describedby={addNameError ? 'w06-add-name-error' : undefined}
            />
            <FieldError id="w06-add-name-error" text={addNameError} />
          </div>
          <div className="cd-field">
            <label htmlFor="w06-add-amount">金額（未稅，整數元）</label>
            <input
              id="w06-add-amount"
              className="cd-input app-num"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={addAmount}
              onChange={(e) => {
                setAddAmount(e.target.value)
                setAddAmountError(null)
              }}
              aria-invalid={addAmountError ? 'true' : undefined}
              aria-describedby={addAmountError ? 'w06-add-amount-error' : undefined}
            />
            <FieldError id="w06-add-amount-error" text={addAmountError} />
          </div>
        </div>
      </Modal>

      <Modal
        open={removeTarget !== null}
        title="刪除手動項目"
        onClose={closeRemove}
        footer={
          <>
            <Button onClick={closeRemove}>取消</Button>
            <Button kind="danger" onClick={confirmRemove} disabled={locked}>
              確定刪除
            </Button>
          </>
        }
      >
        <div className="app-stack-sm" data-rule="QUOTE-02、APV-05">
          <p>確定刪除「{showText(removeTarget?.name)}」？</p>
          <p className="app-sm app-muted">刪除後會重新試算；已送核的報價會變成新版本，需要重新送核。</p>
        </div>
      </Modal>
    </div>
  )
}
