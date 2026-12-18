// 系統寄出過的信（步驟 9 R-1、R-2；EXT-01）。只讀：寫寄信紀錄只有寄信出口能做（SYS-INV-1）。
// 讀全部公司的編號與郵件串：教學模式三家共用測試信箱，要認得出哪些是我們自己寄的、哪個郵件串是別家的。
const PAGE = 1000

export function createSentMail({ url, serviceKey, fetcher = fetch }) {
  const headers = { apikey: serviceKey, ...(serviceKey.startsWith('eyJ') ? { Authorization: `Bearer ${serviceKey}` } : {}) }
  return async function sentMail() {
    const all = []
    for (let offset = 0; ; offset += PAGE) {
      const query = new URLSearchParams({ select: 'client_code,case_id,ref_id,kind,gmail_message_id,gmail_thread_id', status: 'eq.sent', order: 'id.asc', limit: String(PAGE), offset: String(offset) })
      const res = await fetcher(`${url}/rest/v1/mail_logs?${query}`, { headers })
      if (!res.ok) throw new Error(`資料庫 ${res.status} 讀寄信紀錄`)
      const rows = await res.json()
      all.push(...rows)
      if (rows.length < PAGE) return all
    }
  }
}
