// Gemini 的呼叫細節只寫在這裡，換模型只改這個檔（TECH-02）。
// 型號 2026-12-17 查官方文件：gemini-3.5-flash-lite 是穩定版小型模型、有免費額度、沒有公布停用日。
// 用官方建議的 Interactions API；官方說這個型號的 temperature 要留預設值，所以不設，結果一致靠 AI 快取（NFR-01）。
// 金鑰由呼叫的人從 Supabase 密鑰讀進來，只放標頭，不寫進紀錄或錯誤訊息（TECH-03）。
import { AiError } from './index.js'

const URL_ = 'https://generativelanguage.googleapis.com/v1beta/interactions'
export const MODEL = 'gemini-3.5-flash-lite'
// 主要型號回 503 時的備援。2026-12-18 查官方型號表：穩定版小型模型；免費額度未逐條確認
export const FALLBACK_MODEL = 'gemini-3.1-flash-lite'

// 429 是哪一種限制：只認對方限制代號裡的「每日／每分鐘」，原文不帶出去（TECH-03）
function limitOf(data) {
  const text = JSON.stringify(data?.error ?? '')
  return /per[ _]?day/i.test(text) ? 'day' : /per[ _]?minute/i.test(text) ? 'minute' : null
}

export function geminiProvider({ apiKey, fetch = globalThis.fetch, timeoutMs = 30_000, model = MODEL }) {
  async function ask({ prompt, schema, text }) {
    if (!apiKey) throw new AiError('config', 'AI 金鑰還沒設定')
    let res, data
    try {
      res = await fetch(URL_, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        // store: false＝不讓對方保留我們送的內容（預設會保留）
        body: JSON.stringify({ model, store: false, system_instruction: prompt, input: text, response_format: { type: 'text', mime_type: 'application/json', schema } }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      data = await res.json().catch(() => null)
    } catch {
      throw new AiError('temporary', 'AI 沒有回應')
    }
    const fail = (kind, message, retryAfter = null) => new AiError(kind, message, retryAfter, { status: res.status, limit: res.status === 429 ? limitOf(data) : null })
    if (res.status === 429 || res.status === 503) throw fail('busy', 'AI 太忙或額度用完', Number(res.headers.get('retry-after')) || null)
    if (res.status === 408 || res.status >= 500) throw fail('temporary', 'AI 暫時不能用')
    // 400 多半是這一份內容被退回，不是金鑰的問題：只算這一份失敗，不擋其他份（INT-08）
    if (res.status === 400 && !/api.?key/i.test(JSON.stringify(data?.error ?? ''))) throw fail('bad_output', 'AI 不接受這份內容')
    if (res.status === 402) throw fail('config', 'AI 帳號的預付餘額用完了（不是金鑰錯）')
    if (!res.ok) throw fail('config', `AI 設定或金鑰不對（${res.status}）`)
    const answer = data?.steps?.filter((s) => s.type === 'model_output').flatMap((s) => s.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('')
    if (data?.status !== 'completed' || !answer) throw new AiError('bad_output', 'AI 沒有給完整的回答')
    try {
      return JSON.parse(answer)
    } catch {
      throw new AiError('bad_output', 'AI 回答的格式不對')
    }
  }
  return { model, ask }
}
