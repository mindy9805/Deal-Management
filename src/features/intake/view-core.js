// W02 的顯示規則：把後端存好的結果變成畫面文字（INT-01、INT-08、INT-11、TECH-03）。只顯示，不計算金額（CORE-03）。
import { dateShort, dateTime } from '../../lib/format.js'

export const KIND_TEXT = { recording: '錄音', note: '筆記', email: '信件' }
export const STATUS = {
  pending: { text: '處理中', kind: 'info' },
  parsed: { text: '處理中', kind: 'info' },
  identified: { text: '已讀取', kind: 'success' },
  failed: { text: '處理失敗', kind: 'danger' },
}

// 還有事要後端做的；沒存到檔案的那種要人再上傳，不算
export const isUnfinished = (m) => ['pending', 'parsed'].includes(m.status) && Boolean(m.storage_path)

// 轉寄信用客戶原信的日期，標明「原信」，不會和轉寄日搞混
export function dateText(m) {
  if (!m.material_date) return '—'
  const text = m.material_time ? `${dateShort(m.material_date)} ${m.material_time.slice(0, 5)}` : dateShort(m.material_date)
  return m.forwarded_by && !m.missing_original ? `原信 ${text}` : text
}

export function describe(m) {
  if (m.status === 'failed') return m.error?.message ?? '讀不進來'
  if (m.status === 'pending') return m.storage_path ? '等待處理' : '上次沒有傳完，請把這個檔案再上傳一次'
  if (m.status === 'parsed') return '內容已讀取，等 AI 認人'
  if (m.missing_original) return '同事寄來的信，找不到客戶原文'
  const { companies = [], contact, email, email_ambiguous: many } = m.identity ?? {}
  return [
    companies.length ? `客戶：${companies.join('、')}` : '沒有提到公司',
    contact ? `窗口：${contact}` : '沒有提到窗口',
    email ?? (many ? '有兩個以上的信箱，沒有自動選' : '沒有信箱'),
  ].join('；')
}

// 最近一批的進度；還沒上傳過回 null
export function batchProgress(rows) {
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
  if (result.stop === 'config') return { message: `${result.message}，${keep}，設定好後按「繼續處理」` }
  if (!result.remaining) return { done: true }
  if (!result.stop && result.processed) return { wait: 0, idle: 0 }
  if (idle + 1 >= MAX_IDLE) return { message: result.stop === 'busy' ? `AI 太忙或今天的額度用完了，${keep}，晚點按「繼續處理」` : `處理沒有進展，${keep}，請稍後按「繼續處理」` }
  return { wait: result.wait_seconds ?? 5, idle: idle + 1 }
}
