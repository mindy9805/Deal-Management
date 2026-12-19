// W07 報價單：把後端 quote-doc 的回應轉成畫面要的資料（步驟 6-c，T-8）。
// 規則：APV-01、APV-05、APV-08、QUOTE-01、QUOTE-03、QUOTE-05、QUOTE-06、FLOW-03、FUP-08、PERM-03、CORE-03、DEMO-01
// 設計：A-098 R-6、R-9、R-12、「畫面」；A-104 的變更。
// 純對應：報價資料（金額、日期、單號）原樣照搬，不加減乘除（CORE-03）；按鈕能不能按只是畫面提示，
// 真正的檢查都在後端（quote-doc 與資料庫函式），這裡停用按鈕是避免業務按了才被擋。
import { LEVEL_LABEL } from '../calc/w06-view.js'

// W04 的異動紀錄也用這份中文（STG-03），兩邊說法一致
export const QUOTE_STATUS = {
  draft: { label: '草稿', kind: 'neutral' },
  submitted: { label: '送核中', kind: 'warning' },
  approved: { label: '已核准', kind: 'success' },
  rejected: { label: '退回', kind: 'danger' },
  sent: { label: '已寄出', kind: 'info' },
  superseded: { label: '已取代', kind: 'neutral' },
}
const STATUS = QUOTE_STATUS
const STEP_INDEX = { draft: 0, rejected: 0, submitted: 1, approved: 2, sent: 3 }
const PENDING = '寄出時帶入'

const person = (p) => `${p.name ?? ''} <${p.email}>`.trim()
const people = (list) => (list ?? []).map(person).join('、')

function noteOf(v) {
  if (v.status === 'sent') return [v.quote_no, v.sent_on ? `${v.sent_on} 寄出` : null].filter(Boolean).join('，')
  if (v.status === 'superseded') return '改價後由新版本取代'
  return ''
}

// body：quote-doc view 的回應；busy：正在送核或寄出
export function buildW07({ body, busy = false }) {
  const quote = body.quote
  const status = quote.status
  const canAct = body.can_act === true
  const document = body.document
  const docOk = document?.ok === true
  const imported = document?.imported === true // STG-05、設計 R-13：匯入的舊報價沒有預覽，不是錯誤
  const mail = body.mail
  const levelLabel = LEVEL_LABEL[quote.approval_level] ?? null

  // R-6：寄前掃描。唯讀身分不跑掃描（只有負責業務能用寄信出口的預覽，PERM-03）
  const scan = !canAct || !body.scan
    ? { state: 'hidden', items: [] }
    : { state: body.scan.ok ? 'ok' : 'fail', items: body.scan.items.map((p) => p.message) }
  const scanOk = scan.state === 'ok'

  const documentError = docOk || imported ? null : [
    document?.error?.reason ?? '報價資料產生不了',
    document?.error?.sheet ? `（${document.error.sheet}${document.error.row ? `第 ${document.error.row} 列` : ''}）` : '',
  ].join('')

  // R-12、APV-01、APV-05：送核——負責業務、草稿或退回、掃描通過
  const submitShow = ['draft', 'rejected', 'submitted'].includes(status)
  let submitReason = null
  if (!canAct) submitReason = '只有這個案件的負責業務可以送核'
  else if (status === 'submitted') submitReason = `已送核，等待核准（${levelLabel ?? '核准層級未定'}）`
  else if (!docOk) submitReason = '報價資料有錯，請回試算畫面處理'
  else if (!scanOk) submitReason = '寄前掃描沒有通過，請先修改'
  const submit = { show: submitShow, enabled: submitShow && !submitReason && !busy, reason: submitReason, label: `送核（${levelLabel ?? '業務主管'}）` }

  // R-9、APV-01、FUP-08：寄出——負責業務、已核准、掃描通過、寄信出口預覽沒有擋下
  const alreadySent = mail?.code === 'already_sent'
  let sendReason = null
  if (!canAct) sendReason = '只有這個案件的負責業務可以寄出'
  else if (status !== 'approved') sendReason = '核准完成前鎖住'
  else if (!docOk) sendReason = '報價資料有錯，請回試算畫面處理'
  else if (!scanOk) sendReason = '寄前掃描沒有通過，請先修改'
  else if (mail && !mail.ok && !alreadySent) sendReason = mail.message ?? '寄信出口擋下這封信'
  const send = {
    show: status !== 'sent' && status !== 'superseded',
    enabled: status === 'approved' && !sendReason && !busy,
    locked: status !== 'approved',
    reason: sendReason,
    label: status !== 'approved' ? '寄出報價單（待核准）' : alreadySent ? '補完寄出紀錄' : '寄出報價單',
    resume: status === 'approved' && alreadySent, // 補完寄出紀錄：只呼叫 send（A-104 審查 #1）
    to: mail ? people(mail.to) || '（沒有登記窗口信箱）' : null,
    cc: mail ? people(mail.cc) || '（無）' : null,
    subject: mail?.subject ?? null,
    text: mail?.text ?? null,
    attachment: '附件只有報價單 PDF（檔名＝報價單號），按寄出時依核准的版本產生並存檔。',
    testMode: '測試信箱模式：所有信只寄到組內測試信箱，主旨加「[測試]」、內文開頭註明原收件人與原副本。',
  }

  const sent = status === 'sent'
    ? { quote_no: quote.quote_no, quote_date: quote.quote_date, valid_until: quote.valid_until, sent_on: quote.sent_on }
    : null
  const stored = status === 'sent' && quote.files?.pdf?.path && quote.files?.docx?.path
  const downloads = stored
    ? { stored: true, pdf: quote.files.pdf.path, docx: quote.files.docx.path }
    : { stored: false, pdf: null, docx: null }

  const at = STEP_INDEX[status] ?? -1
  const steps = [status === 'rejected' ? '退回' : '草稿', '送核中', '已核准', '已寄出'].map((text, i) => ({ text, current: i === at }))

  return {
    head: {
      case_no: body.case?.case_no ?? null,
      customer_name: body.case?.customer_name ?? null,
      stage: body.case?.stage ?? null,
      owner_name: body.case?.owner_name ?? null,
      quote_no: quote.quote_no ?? PENDING,
      version_no: quote.version_no,
      status_label: STATUS[status]?.label ?? status,
      status_kind: STATUS[status]?.kind ?? 'neutral',
      level_label: levelLabel,
    },
    readOnly: !canAct,
    steps,
    document,
    documentError,
    imported,
    scan,
    submit,
    send,
    sent,
    downloads,
    versions: (body.versions ?? []).map((v) => ({
      key: v.id,
      id: v.id,
      version: `第 ${v.version_no} 版`,
      status_label: STATUS[v.status]?.label ?? v.status,
      status_kind: STATUS[v.status]?.kind ?? 'neutral',
      note: noteOf(v),
      current: v.id === quote.id,
    })),
  }
}
