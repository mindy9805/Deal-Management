// 排除雜訊：電子報、自動回覆、重複轉寄（INT-02、INT-03；設計 R-4）。純程式，不連網路。

// 信頭與主旨 → newsletter 電子報、auto_reply 自動回覆、null 一般來信。
// 電子報先判斷：電子報常常也帶 Auto-Submitted，不能記成客戶的自動回覆
export function noiseOf(headers, subjects) {
  if (headers['list-unsubscribe'] !== undefined) return 'newsletter'
  const auto = (headers['auto-submitted'] ?? 'no').split(';')[0].trim().toLowerCase()
  return auto !== 'no' || subjects.some((s) => s.includes('自動回覆')) ? 'auto_reply' : null
}

// 同一封信的指紋：原寄件者＋原時間＋原主旨＋內文（INT-02）。轉寄會改變空白與換行，所以不比空白；其他要完全相同
export async function dedupeKey({ kind, date, time, content }) {
  if (kind !== 'email' || !content.from) return null
  const same = JSON.stringify([content.from.email, date, time, content.subject, content.text].map((v) => (v ?? '').replace(/\s+/g, '')))
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(same))
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
