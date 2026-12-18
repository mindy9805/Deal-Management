// W09 呼叫週報後端 weekly-report（步驟 7-c，T-8）。規則：TECH-02、PERM-02、RPT-01、FLOW-03、FUP-08、CORE-03
// 連線（client）由頁面傳進來，這個檔案自己不 import supabase.js，所以能用 node --test 測。
// 前端只送動作與週報 id：公司由登入者決定（PERM-02）、基準日由後端讀設定（CORE-05），金額與件數都由後端算好存好（CORE-03）。

// 失敗時回 { ok: false, error }（error 是後端寫給業務主管看的白話）
const failure = (body) => ({ ok: false, error: body?.error ?? '週報處理失敗' })

export async function callReport(client, body) {
  const { data, error } = await client.functions.invoke('weekly-report', { body })
  if (!error) return data?.ok === false ? failure(data) : { ok: true, data }
  let reply = null
  try {
    reply = await error.context.json()
  } catch {
    reply = null
  }
  return reply?.error ? failure(reply) : { ok: false, error: '週報服務暫時無法使用，請稍後再試' }
}

// 讀已存的週報；沒指定就是最新一份
export const loadReport = ({ client, reportId }) => callReport(client, { action: 'view', ...(reportId ? { report_id: reportId } : {}) })

// 「產出週報」（R-7）：存好內容並寄出；這一份已經寄過就只更新內容
export const generateReport = ({ client }) => callReport(client, { action: 'generate' })

// 「重寄」（FLOW-03）：用最新資料重算再寄一封
export const resendReport = ({ client, reportId }) => callReport(client, { action: 'resend', report_id: reportId })
