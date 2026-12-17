// W08 核准匣：把資料表的列轉成畫面要的清單與明細（步驟 5-d，T-13）。
// 規則：APV-01、APV-02、APV-04、APV-06、APV-08、CORE-02、CORE-03、CORE-04、PERM-02
// 純對應：金額、毛利率、核准層級的文字都是後端存好的值，原樣搬進畫面，不加減乘除、不重新判斷層級（CORE-03）。
// 這個檔案不連資料庫；讀資料與送出核准在 api.js，畫面在 W08View.jsx。
import { pathOf } from '../../lib/roles.js'
import { LEVEL_LABEL } from './w06-view.js'

const STEP_LABEL = { manager: '業務主管', gm: '總經理' }
const DECISION_LABEL = { approved: '核准', rejected: '退回' }
const blank = (v) => v === null || v === undefined || v === ''
const orNull = (v) => (blank(v) ? null : v)

// 這一輪（送核之後）的核准紀錄；匯入的不算（APV-01）
const roundOf = (approvals, quote) => approvals
  .filter((a) => a.quote_id === quote.id && !a.is_imported && quote.submitted_at && String(a.decided_at) >= String(quote.submitted_at))
  .sort((a, b) => String(a.decided_at).localeCompare(String(b.decided_at)))

// 現在輪到誰：主管關還沒核 → 業務主管；主管關核了、要加總經理、總經理還沒核 → 總經理（APV-01、APV-02）
// 要不要加總經理看送核當時存的層級 approval_level，這裡不重判（APV-02）
function waitingFor(quote, round) {
  const managerDone = round.some((a) => a.step === 'manager' && a.decision === 'approved')
  const gmDone = round.some((a) => a.step === 'gm' && a.decision === 'approved')
  if (!managerDone) return 'manager'
  if (quote.approval_level === 'manager_gm' && !gmDone) return 'gm'
  return null
}

const percent = (text) => (blank(text) ? null : `${text}%`)

export function buildW08({ role, tab = 'add', quotes = [], approvals = [], cases = [], people = [] }) {
  if (role !== 'manager' && role !== 'gm') return { tabs: null, rows: [] }
  const personById = new Map(people.map((p) => [p.id, p]))
  const caseById = new Map(cases.map((c) => [c.id, c]))

  const all = quotes
    .filter((q) => q.status === 'submitted')
    .sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)))
    .map((q) => rowOf(q, roundOf(approvals, q), caseById.get(q.case_id), personById))
    .filter((r) => r.waiting_for !== null)

  if (role === 'manager') return { tabs: null, rows: all.filter((r) => r.waiting_for === 'manager') }

  // CORE-02：總經理看「待我加核」（主管關已核）與「代核」（主管關未決，主管不在時）
  const add = all.filter((r) => r.waiting_for === 'gm')
  const proxy = all.filter((r) => r.waiting_for === 'manager')
  const selected = tab === 'proxy' ? 'proxy' : 'add'
  return {
    tabs: [
      { key: 'add', label: '待我加核', count: add.length, selected: selected === 'add' },
      { key: 'proxy', label: '代核（主管不在時）', count: proxy.length, selected: selected === 'proxy' },
    ],
    rows: selected === 'add' ? add : proxy,
  }
}

function rowOf(quote, round, caseRow, personById) {
  const summary = quote.summary ?? {}
  const nameOf = (id) => personById.get(id)?.name ?? null
  const managerStep = round.find((a) => a.step === 'manager' && a.decision === 'approved')
  const caseNo = caseRow?.case_no ?? null
  const customer = caseRow?.customer_name ?? null
  const reasons = Array.isArray(summary.approval_reasons) ? summary.approval_reasons : []
  return {
    id: quote.id,
    case_no: caseNo,
    customer_name: customer,
    version_no: quote.version_no,
    submitter_name: nameOf(quote.submitted_by_person_id),
    submitted_at: quote.submitted_at,
    level: quote.approval_level,
    level_label: LEVEL_LABEL[quote.approval_level] ?? null,
    waiting_for: waitingFor(quote, round),
    manager_name: managerStep ? nameOf(managerStep.approver_person_id) : null,
    manager_decided_at: managerStep?.decided_at ?? null,
    reason: reasons[0] ?? null,
    detail: {
      title: [customer, caseNo, `第 ${quote.version_no} 版`].filter(Boolean).join('　'),
      submitted_at: quote.submitted_at,
      // QUOTE-01：內部數字只在 W06、W08 出現；全部是存好的值
      internal: [
        { item: '成本', value: orNull(summary.cost), kind: 'money' },
        { item: '管理費', value: orNull(summary.mgmt_fee), kind: 'money' },
        { item: '成本＋管理費', value: orNull(summary.cost_plus_mgmt), kind: 'money' },
        { item: '建議報價（未稅）', value: orNull(summary.suggested_price), kind: 'money' },
        { item: '公司底價', value: orNull(summary.floor_price), kind: 'money' },
        { item: '這次報價（未稅）', value: quote.price_net, kind: 'money' },
        { item: '毛利率', value: percent(summary.margin_pct_1dp), kind: 'text' },
        { item: '含稅總價', value: quote.gross, kind: 'money' },
      ],
      // CORE-04：低於公司底價的理由是業務填的，主管核准時要看得到
      below_floor_reason: orNull(quote.below_floor_reason),
      // APV-02、APV-04：判定文字是後端存的
      level_lines: reasons,
      approvals: round.map((a) => {
        const approver = personById.get(a.approver_person_id)
        return {
          step_label: STEP_LABEL[a.step] ?? a.step,
          decision_label: DECISION_LABEL[a.decision] ?? a.decision,
          approver_name: approver?.name ?? null,
          // CORE-02：主管關由總經理處理就是代核
          is_proxy: a.step === 'manager' && approver?.system_role === 'gm',
          at: a.decided_at,
        }
      }),
      preview_to: caseNo ? pathOf('w07', { caseNo }) : null,
    },
  }
}

// 核准或退回成功後的完成畫面（手機的第三個畫面；電腦版顯示成訊息）
export function decisionDone(result, decision) {
  if (decision === 'rejected') {
    return { kind: 'rejected', title: '已退回', lines: ['這份報價已退回，回到業務修改後再送核。'] }
  }
  if (result?.status === 'approved') {
    return { kind: 'approved', title: '已核准', lines: ['這份報價已核准，業務可以到報價單頁寄出。'] }
  }
  // 主管關核准、還要總經理加核（APV-01）
  return { kind: 'waiting', title: '你的這一關已核准', lines: ['這份報價還要總經理加核，加核完成後業務才能寄出。'] }
}

// PERM-02：資料庫的白話原因照原文顯示，其他錯誤給通用說法
export function decisionErrorText(error) {
  if (!error) return null
  if (error.message && /[一-鿿]/.test(error.message)) return error.message
  if (error.code === '42501') return '沒有權限做這件事，請確認目前的身分'
  return '送出失敗，請稍後再試'
}
