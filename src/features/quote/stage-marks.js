// 階段標記卡的資料與畫面邏輯（步驟 6-d，T-11；給 W04 引用的 StageMarks.jsx 用）
// 規則：STG-01（五階段依序、不能跳；第一段系統自動轉，後三段業務標記；報價寄出後才能標記範圍確認）、
//       STG-02（標記成交時狀態一起改成「已成交」；任何階段都可以結案，寫未成交原因：步驟 9 補做）、
//       STG-03（異動紀錄：誰、什麼時候、從哪一段到哪一段）、
//       PERM-02（只讀得到自己公司的資料，靠列級權限）、PERM-03（只有負責業務能標記）、DEMO-02
// 連線（client）由元件傳進來，這個檔案不 import supabase.js，所以能用 node --test 測。
// 按鈕能不能按只是提醒；真正的檢查在後端 mark_case_stage（設計 A-098 R-11），畫面照實顯示後端的原因。

// STG-01：業務標記的後三段，順序與按鈕文字照 mockup w04
const MARKS = [
  { to: '範圍確認', from: '提案', label: '標記客戶確認範圍' },
  { to: '議價', from: '範圍確認', label: '標記進入議價' },
  { to: '簽約', from: '議價', label: '標記成交' },
]

const NOTE = '第一段（可行性評估→提案）系統自動轉，後三段業務標記'

// STG-02：已經結案的狀態（成交或未成交）
const CLOSED = ['已成交', '未成交結案']
// STG-02：未成交原因的長度上限，和後端 close_case 相同
const REASON_MAX = 500

// 未成交原因有沒有問題（和後端 close_case 同一套檢查）；沒問題回 null
export function reasonError(text) {
  const reason = String(text ?? '').trim()
  if (!reason) return '請寫未成交原因'
  if (reason.length > REASON_MAX) return `未成交原因最多 ${REASON_MAX} 字`
  return null
}

// STG-02、PERM-03：結案鈕為什麼不能按；可以按時回 null（任何階段、進行中或待補資料都能結案）
function closeHintOf({ caseRow, isOwner }) {
  if (!isOwner) return '只有這個案件的負責業務能結案'
  if (CLOSED.includes(caseRow.status)) return `案件已經是「${caseRow.status}」，不能再結案`
  return null
}

// 為什麼現在不能按（只說一件最重要的事）；可以按時回 null
function hintOf({ caseRow, hasSentQuote, isOwner }) {
  if (!isOwner) return '只有這個案件的負責業務能標記階段'
  if (caseRow.status !== '進行中') return `案件狀態是「${caseRow.status}」，不能再標記階段`
  if (caseRow.stage === '可行性評估') return '需求單確認、試算成功後，系統會自動轉到提案'
  if (caseRow.stage === '提案' && !hasSentQuote) return '報價寄出、客戶確認範圍後才能標記'
  // STG-05：匯入的案件可能停在簽約但狀態還是進行中
  if (caseRow.stage === '簽約') return '已經是最後一段（簽約），沒有下一段可以標記'
  return null
}

// STG-03：一筆異動紀錄變成一行文字。to_value／from_value 是負責業務時存的是人員編號，換成名字
function textOf(row, names) {
  const who = (id) => (id ? names[id] ?? id : '（無）')
  switch (row.action) {
    case 'import': return '系統匯入'
    case 'create': return '建立案件'
    case 'stage': return `階段：${row.from_value} → ${row.to_value}`
    case 'status': {
      const reason = row.to_value === '未成交結案' ? row.detail?.close_reason : null // STG-02
      return `狀態：${row.from_value} → ${row.to_value}${reason ? `（原因：${reason}）` : ''}`
    }
    case 'owner':
      return row.from_value ? `改派負責業務：${who(row.from_value)} → ${who(row.to_value)}` : `指派負責業務：${who(row.to_value)}`
    default: return row.action
  }
}

// 畫面要的資料：階段、三個按鈕（能不能按、確認框文字）、說明、異動紀錄
export function buildStageMarks({ caseRow, hasSentQuote, personId, history, names, busy = false }) {
  const isOwner = Boolean(personId) && caseRow.owner_person_id === personId
  const hint = hintOf({ caseRow, hasSentQuote, isOwner })
  const buttons = MARKS.map((m) => ({
    to: m.to,
    label: m.label,
    enabled: !busy && hint === null && caseRow.stage === m.from,
    confirm: `確定把案件 ${caseRow.case_no} 從「${caseRow.stage}」標記為「${m.to}」嗎？` +
      (m.to === '簽約' ? '狀態會一起改成「已成交」。' : ''),
  }))
  const rows = [...history].sort((a, b) => a.id - b.id).map((row) => ({
    id: row.id,
    at: row.at,
    // DEMO-02：有切換身分時記的是當時的身分；後端（系統、匯入）沒有身分也沒有登入帳號
    actor: row.acting_person_id ? names[row.acting_person_id] ?? row.login_email ?? '系統' : row.login_email ?? '系統',
    text: textOf(row, names),
  }))
  const closeHint = closeHintOf({ caseRow, isOwner })
  const close = {
    label: '結案（未成交）',
    enabled: !busy && closeHint === null,
    hint: closeHint,
    confirm: `確定把案件 ${caseRow.case_no} 結案（未成交）嗎？結案後不能再標記階段。`,
    reason: caseRow.status === '未成交結案' ? caseRow.close_reason ?? null : null,
  }
  return { stage: caseRow.stage, status: caseRow.status, buttons, hint, close, note: NOTE, history: rows }
}

// 讀資料：案件、有沒有已寄出的報價、案件的異動紀錄、人員名稱。列級權限只回自己公司的資料（PERM-02）
export async function loadStageMarks({ client, caseNo }) {
  const fail = { ok: false, error: '階段資料讀取失敗，請稍後再試' }
  const c = await client.from('cases').select('id, case_no, stage, status, owner_person_id, close_reason').eq('case_no', caseNo).maybeSingle()
  if (c.error) return fail
  if (!c.data) return { ok: false, error: '找不到這個案件' }
  const caseRow = c.data
  const [q, a, p] = await Promise.all([
    client.from('quotes').select('id').eq('case_id', caseRow.id).eq('status', 'sent').limit(1),
    client.from('audit_logs').select('id, action, from_value, to_value, detail, at, acting_person_id, login_email')
      .eq('case_id', caseRow.id).eq('entity', 'cases').order('id'),
    client.from('people').select('id, name'),
  ])
  if (q.error || a.error || p.error) return fail
  return {
    ok: true,
    data: {
      caseRow,
      hasSentQuote: (q.data ?? []).length > 0,
      history: a.data ?? [],
      names: Object.fromEntries((p.data ?? []).map((x) => [x.id, x.name])),
    },
  }
}

// 標記：只經過後端 mark_case_stage（案件表沒有更新的列級權限規則，直接改不會生效）；被擋下時照實回後端的原因
export async function markStage({ client, caseId, toStage }) {
  const { data, error } = await client.rpc('mark_case_stage', { p_case_id: caseId, p_to_stage: toStage })
  if (error) return { ok: false, error: error.message || '階段標記失敗，請稍後再試' }
  return { ok: true, data }
}

// 結案（未成交）：只經過後端 close_case（STG-02、PERM-03）；被擋下時照實回後端的原因
export async function closeCase({ client, caseId, reason }) {
  const { data, error } = await client.rpc('close_case', { p_case_id: caseId, p_reason: String(reason ?? '').trim() })
  if (error) return { ok: false, error: error.message || '結案失敗，請稍後再試' }
  return { ok: true, data }
}
