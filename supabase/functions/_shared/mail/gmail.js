// 唯一寄信出口：用 Gmail API 寄出（m-b，T-5），步驟 9 起也在這裡讀回信（EXT-01；只用 GET）。整個 repo 只有這個檔案能碰 GMAIL_ 密鑰與 Gmail 網址（INV-1、INV-6）。
// 規則：TECH-02、TECH-03、NFR-04、FUP-08。不自動重試；分清楚「確定沒寄出」和「不確定」。
// 網址與格式：Google 官方文件 users.messages.send 的上傳方式（message/rfc822）

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SEND_URL = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media'
const READ_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/'

export class MailError extends Error {
  constructor(code, message, unknown = false) {
    super(message)
    Object.assign(this, { code, unknown })
  }
}
const authError = () => new MailError('gmail_auth', 'Gmail 授權失效或連不上，信沒有寄出，請聯絡系統管理員')
const unknownError = () => new MailError('send_unknown', '連線中斷，不確定信有沒有寄出。先不要再寄，請系統管理員查寄件備份', true)
const readAuthError = () => new MailError('gmail_read_auth', '寄信帳號還沒有開放讀信，或授權失效，請聯絡系統管理員重新授權')
const readError = () => new MailError('gmail_read', '讀不到寄信帳號的信，請稍後再試')

const fromBase64Url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const ref = (m) => ({ id: m.id, threadId: m.threadId ?? null })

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
    if (res.status >= 400 && res.status < 500 && res.status !== 408) throw new MailError('gmail_rejected', 'Gmail 拒絕了這封信，信沒有寄出，請聯絡系統管理員')
    throw unknownError() // 5xx、逾時，或說成功卻沒有信件編號
  }

  // 一次收信要讀很多次：讀信的存取權杖一分鐘內沿用（TECH-03）。寄信照舊每次重拿
  let cached = null
  async function readToken() {
    if (cached && Date.now() - cached.at < 60_000) return cached.token
    const token = await accessToken().catch(() => {
      throw readAuthError()
    })
    cached = { token, at: Date.now() }
    return token
  }

  // EXT-01：讀回信用。只發 GET；授權碼要有 gmail.readonly，沒有就說要重新授權
  // missing：找不到時回這個值（郵件串被刪掉不算錯）
  async function get(path, missing) {
    const token = await readToken()
    const res = await fetch(READ_URL + path, { method: 'GET', signal: AbortSignal.timeout(timeoutMs), headers: { Authorization: `Bearer ${token}` } }).catch(() => null)
    if (!res) throw readError()
    if (res.status === 404 && missing !== undefined) return missing
    const data = await res.json().catch(() => null)
    if (res.ok && data) return data
    console.error('mail: gmail read failed', res.status, data?.error?.status ?? '') // 只記狀態，不記內容（INV-6）
    if (res.status === 401 || res.status === 403) throw readAuthError()
    throw readError()
  }

  // 一個郵件串裡的每一封：編號與 Gmail 收到的時間（毫秒）
  async function thread(id) {
    const data = await get(`threads/${encodeURIComponent(id)}?format=minimal`, {})
    return (data.messages ?? []).map((m) => ({ ...ref(m), receivedAt: Number(m.internalDate) || null }))
  }

  async function search(query) {
    const found = []
    let pageToken = null
    for (let page = 0; page < 5; page++) { // 最多五頁，不讓一次收信無限翻下去
      const data = await get(`messages?${new URLSearchParams({ q: query, maxResults: '50', ...(pageToken ? { pageToken } : {}) })}`)
      found.push(...(data.messages ?? []).map(ref))
      pageToken = data.nextPageToken
      if (!pageToken) break
    }
    return found
  }

  // 原始信（.eml 的位元組）
  async function raw(id) {
    const data = await get(`messages/${encodeURIComponent(id)}?format=raw`)
    if (!data.raw || !Number(data.internalDate)) throw readError()
    return { ...ref(data), receivedAt: Number(data.internalDate), size: data.sizeEstimate ?? null, bytes: fromBase64Url(data.raw) }
  }

  return { send, thread, search, raw }
}
