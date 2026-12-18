// W02 的顯示規則：把後端存好的結果變成畫面文字（INT-01～INT-06、INT-08、INT-11、TECH-03）。只顯示，不計算金額（CORE-03）。
import { dateShort, dateTime } from '../../lib/format.js'

export const KIND_TEXT = { recording: '錄音', note: '筆記', email: '信件' }
const STATUS = {
  done: { text: '已歸戶', kind: 'success' },
  waiting: { text: '待指定歸戶', kind: 'warning' },
  skipped: { text: '已略過', kind: 'neutral' },
  failed: { text: '處理失敗', kind: 'danger' },
}
const isReply = (m) => m.batch?.source === 'reply' // EXT-01：系統自己收的回信，不是人上傳的
const isWaiting = (m) => m.status === 'identified' && m.assign_status === 'pending'
export const statusOf = (m) => STATUS[isWaiting(m) ? 'waiting' : m.status] ?? { text: '處理中', kind: 'info' }
// 放在哪個頁籤；「處理結果」另外也列出全部沒失敗的
export const tabOf = (m) => (isWaiting(m) ? 'assign' : ['skipped', 'failed'].includes(m.status) ? m.status : 'result')

// 還有事要後端做的：沒讀完、沒認完，或認完還沒歸戶。沒存到檔案的那種要人再上傳，不算
export const isUnfinished = (m) => (['pending', 'parsed'].includes(m.status) && Boolean(m.storage_path)) || (m.status === 'identified' && !m.assign_status) || needsScreen(m)
// 客戶來信還沒做可疑檢查（SEC-01）；和後端 material-import/data.js 的條件一樣
const needsScreen = (m) => m.kind === 'email' && m.screened_at === null && Boolean(m.storage_path)
  && (['identified', 'done'].includes(m.status) || (m.status === 'skipped' && m.skip_reason === 'auto_reply'))

// 轉寄信用客戶原信的日期，標明「原信」，不會和轉寄日搞混
export function dateText(m) {
  if (!m.material_date) return '—'
  const text = m.material_time ? `${dateShort(m.material_date)} ${m.material_time.slice(0, 5)}` : dateShort(m.material_date)
  return m.forwarded_by && !m.missing_original ? `原信 ${text}` : text
}

// 略過的原因（INT-02）；all 是這一頁的全部素材，用來查重複的是哪一份
function skipText(m, all) {
  if (m.skip_reason === 'newsletter') return '電子報（信頭有取消訂閱）'
  if (m.skip_reason === 'auto_reply') return m.case_id ? '自動回覆，內容已記到案件備註；不算客戶已回覆' : '自動回覆；目前沒有對得上的案件，下次比對會再試'
  if (m.skip_reason === 'duplicate') return `和「${all.find((x) => x.id === m.duplicate_of)?.file_name ?? '另一份'}」是同一封信，只算一次`
  return `${m.assigned_by?.name ?? '業務'} 標記：不是本公司的素材`
}

export function describe(m, all = []) {
  if (m.status === 'skipped') return skipText(m, all)
  if (isWaiting(m)) return m.assign_reason?.message ?? '沒有自動歸戶'
  if (m.status === 'failed') return m.error?.message ?? '讀不進來'
  if (m.status === 'pending') return m.storage_path ? '等待處理' : '上次沒有傳完，請把這個檔案再上傳一次'
  if (m.status === 'parsed') return '內容已讀取，等 AI 認人'
  if (isReply(m)) return '客戶回信；需求單更新結果看「回信紀錄」' // EXT-01：收下不代表需求單已更新
  if (m.assign_status === 'assigned') return `${m.assigned_by?.name ?? '業務'} 指定歸戶`
  if (m.missing_original) return '同事寄來的信，找不到客戶原文'
  const { companies = [], contact, email, email_ambiguous: many } = m.identity ?? {}
  return [
    companies.length ? `客戶：${companies.join('、')}` : '沒有提到公司',
    contact ? `窗口：${contact}` : '沒有提到窗口',
    email ?? (many ? '有兩個以上的信箱，沒有自動選' : '沒有信箱'),
  ].join('；')
}

// 歸到哪個案件（INT-05）
export const caseTitle = (c) => `${c.case_no} ${c.customer_name}（${c.is_imported ? '既有' : '新案'}）`
export const isOpenCase = (c) => !['已成交', '未成交結案'].includes(c.status) // STG-02
export function caseText(m, cases) {
  const c = cases.find((x) => x.id === m.case_id)
  return c ? caseTitle(c) : '—'
}

export function caseCounts(cases) {
  const fresh = cases.filter((c) => !c.is_imported)
  return `目前有新案 ${fresh.length} 件（待指派 ${fresh.filter((c) => !c.owner_person_id).length} 件）、既有案件 ${cases.length - fresh.length} 件`
}

// 指定歸戶對話框的選擇 → 要送給資料庫的內容（INT-04）。choice：case:<編號>、other、new、not_ours
export function assignRequest({ choice, other, company, contact }) {
  if (choice === 'not_ours') return { ok: true, args: { p_choice: 'not_ours' } }
  if (choice === 'new') {
    const [name, person] = [company?.trim(), contact?.trim()]
    return name && person ? { ok: true, args: { p_choice: 'new', p_customer_name: name, p_contact_name: person } } : { ok: false, hint: '開新案要填客戶公司和窗口姓名' }
  }
  const id = choice === 'other' ? other : choice?.startsWith('case:') ? choice.slice(5) : null
  return id ? { ok: true, args: { p_choice: 'case', p_case_id: id } } : { ok: false, hint: '請選要歸到哪裡' }
}

// 最近一批上傳的進度；還沒上傳過回 null。收回信建的批次不算（EXT-01）
export function batchProgress(all) {
  const rows = all.filter((m) => !isReply(m))
  if (!rows.length) return null
  const last = rows.reduce((a, b) => (b.uploaded_at > a.uploaded_at ? b : a))
  const batch = rows.filter((m) => m.batch_id === last.batch_id)
  return { done: batch.filter((m) => !['pending', 'parsed'].includes(m.status)).length, total: batch.length, uploaded_at: last.uploaded_at }
}

export function uploadSummary(results) {
  const of = (...kinds) => results.filter((r) => kinds.includes(r.result))
  const [received, repeated, failed] = [of('new', 'retry'), of('duplicate'), of('failed')]
  return {
    text: [`收到 ${received.length} 份`, repeated.length && `${repeated.length} 份已上傳過，沒有重複算`, failed.length && `${failed.length} 份處理失敗`].filter(Boolean).join('；'),
    details: [...repeated.map((r) => `${r.name}：已上傳過（${r.file_name}，${dateTime(r.uploaded_at)}）`), ...failed.map((r) => `${r.name}：${r.error.message}`)],
  }
}

const MAX_IDLE = 6 // 連續幾次沒有進度就停下來告訴使用者，不無限重試

// 後端做完一批之後：{ done } 結束、{ wait, idle } 等幾秒再繼續、{ message } 停下來說明
export function nextStep(result, idle) {
  const keep = '已經上傳的不會不見'
  if (result.stop === 'legacy') return { message: `${result.message}。${keep}，匯入後按「繼續處理」` } // INT-05、STG-05
  if (result.stop === 'config') return { message: `${result.message}，${keep}，設定好後按「繼續處理」` }
  if (!result.remaining) return { done: true }
  if (!result.stop && result.processed) return { wait: 0, idle: 0 }
  if (idle + 1 >= MAX_IDLE) return { message: result.stop === 'busy' ? `AI 太忙或今天的額度用完了，${keep}，晚點按「繼續處理」` : `處理沒有進展，${keep}，請稍後按「繼續處理」` }
  return { wait: result.wait_seconds ?? 5, idle: idle + 1 }
}

// EXT-01：收信間隔是設定值，畫面照著寫
export const intervalText = (minutes) => (minutes ? (minutes === 60 ? '每小時' : `每 ${minutes} 分鐘`) : null)

// EXT-01：按「收取回信」之後，後端回的各項件數 → 一段白話
export function fetchSummary(r) {
  const parts = [
    r.applied && `${r.applied} 封已回填需求單`,
    r.needs_confirm && `${r.needs_confirm} 封要業務看一下`,
    r.skipped && `${r.skipped} 封略過（自動回覆或不是回信）`,
    r.failed && `${r.failed} 封讀不進來`,
    r.waiting && `${r.waiting} 封已收下，需求單還沒更新，再按一次「收取回信」`,
    r.stop === 'busy' && 'AI 太忙或今天的額度用完了，晚點再按一次',
    r.stop === 'config' && 'AI 還沒設定好，回信先不收',
    r.stop === 'time' && '信太多，這次沒看完，再按一次「收取回信」',
    r.remaining && `還有 ${r.remaining} 封，再按一次「收取回信」`,
  ].filter(Boolean)
  if (!parts.length) return { kind: 'info', text: '沒有新的回信' }
  const attention = r.needs_confirm || r.failed || r.waiting || r.remaining || r.stop
  const more = r.needs_confirm || r.skipped || r.failed ? '。詳情看「回信紀錄」' : ''
  return { kind: attention ? 'warning' : r.applied ? 'success' : 'info', text: parts.join('；') + more }
}

const REPLY_STATUS = {
  new: { text: '處理中', kind: 'info' },
  retry: { text: '檢查中', kind: 'info' },
  saved: { text: '已收下，需求單待更新', kind: 'info' },
  applied: { text: '已回填', kind: 'success' },
  needs_confirm: { text: '要業務看', kind: 'warning' },
  auto_reply: { text: '自動回覆', kind: 'neutral' },
  ignored: { text: '沒有處理', kind: 'neutral' },
  failed: { text: '讀不進來', kind: 'danger' },
}

// 回信紀錄一列（EXT-01）。寄件人、主旨是客戶寫的字，只當文字顯示
export const replyRows = (mails, cases) => mails.map((m) => ({
  key: m.id,
  sentAtText: dateTime(m.received_at) || '—',
  from: m.from_address || '—',
  subject: m.subject || '—',
  caseText: caseText(m, cases),
  status: REPLY_STATUS[m.status] ?? REPLY_STATUS.new,
  reason: m.reason ?? null,
}))
