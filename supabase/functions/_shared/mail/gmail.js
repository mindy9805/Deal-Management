// 唯一寄信出口：用 Gmail API 寄出（m-b，T-5）。整個 repo 只有這個檔案能碰 GMAIL_ 密鑰與 Gmail 網址（INV-1、INV-6）。
// 規則：TECH-02、TECH-03、NFR-04、FUP-08。不自動重試；分清楚「確定沒寄出」和「不確定」。
// 網址與格式：Google 官方文件 users.messages.send 的上傳方式（message/rfc822）

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SEND_URL = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media'

export class MailError extends Error {
  constructor(code, message, unknown = false) {
    super(message)
    Object.assign(this, { code, unknown })
  }
}
const authError = () => new MailError('gmail_auth', 'Gmail 授權失效或連不上，信沒有寄出，請找 Mindy')
const unknownError = () => new MailError('send_unknown', '連線中斷，不確定信有沒有寄出。先不要再寄，請 Mindy 查寄件備份', true)

// env(名稱) 讀密鑰；fetch 由外面帶入，測試用假的
export function createGmail({ fetch, env, timeoutMs = 30_000 }) {
  async function accessToken() {
    const body = new URLSearchParams({
      client_id: env('GMAIL_CLIENT_ID'), client_secret: env('GMAIL_CLIENT_SECRET'), refresh_token: env('GMAIL_REFRESH_TOKEN'), grant_type: 'refresh_token',
    })
    // 這一步不管怎麼失敗，信都還沒寄
    const res = await fetch(TOKEN_URL, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs) }).catch(() => null)
    const data = await res?.json().catch(() => null)
    if (res?.ok && data?.access_token) return data.access_token
    console.error('mail: gmail token failed', res?.status ?? 'no response') // 只記狀態，不記內容（INV-6）
    throw authError()
  }

  async function send(raw) {
    const token = await accessToken()
    const res = await fetch(SEND_URL, {
      method: 'POST', body: raw, signal: AbortSignal.timeout(timeoutMs), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'message/rfc822' },
    }).catch(() => null)
    if (!res) throw unknownError()
    const data = await res.json().catch(() => null)
    if (res.ok && data?.id) return { id: data.id, threadId: data.threadId ?? null }
    console.error('mail: gmail send failed', res.status, data?.error?.status ?? '')
    if (res.status === 401 || res.status === 403) throw authError()
    if (res.status >= 400 && res.status < 500 && res.status !== 408) throw new MailError('gmail_rejected', 'Gmail 拒絕了這封信，信沒有寄出，請找 Mindy')
    throw unknownError() // 5xx、逾時，或說成功卻沒有信件編號
  }

  return { send }
}
