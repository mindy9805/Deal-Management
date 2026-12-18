// AI 介面：只給程式用的唯一入口（TECH-02 可換模型；TECH-03、NFR-01 AI 快取；設計 R-5）。
// 查快取 → 沒有才呼叫 → 檢查格式 → 存快取。AI 只回文字與結構，不算任何數字（CORE-03）。
//
// const ai = createAi({ cache, provider })
// const { output, cached } = await ai.askJson({ clientCode, task, promptVersion, prompt, schema, text })
//   prompt：我們的指示；text：素材原文，只當資料看（SEC-01）
//   cache：{ get(key), put(key, output) }；provider：{ model, ask({ prompt, schema, text }) }（見 gemini.js）
// 失敗丟 AiError，kind：busy 太忙或額度用完（retryAfter 秒後再試）、config 金鑰或設定不對、
//   temporary 暫時連不上、bad_output 回答的格式不對
//   status（HTTP 代碼）、limit（429 時 'day' 或 'minute'，看不出來是 null）只給執行紀錄查原因用

export class AiError extends Error {
  constructor(kind, message, retryAfter = null, { status = null, limit = null } = {}) {
    super(message)
    this.kind = kind
    this.retryAfter = retryAfter
    this.status = status
    this.limit = limit
  }
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

// 回答符不符合格式。只支援我們用到的寫法：object（列出的欄位都要有、不能多）、array、string、null
export function matches(schema, value) {
  const type = typeOf(value)
  if (![schema.type].flat().includes(type)) return false
  if (type === 'array') return value.every((v) => matches(schema.items, v))
  if (type === 'object') return Object.keys(value).every((k) => schema.properties[k]) && Object.entries(schema.properties).every(([k, s]) => (k in value ? matches(s, value[k]) : !schema.required?.includes(k)))
  return true
}

async function sha256(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function createAi({ cache, provider }) {
  return {
    async askJson({ clientCode, task, promptVersion, prompt, schema, text }) {
      // 公司放在鍵裡，兩家就算素材一樣也不共用（PERM-02）；提示詞或內文改了，指紋就不同
      const key = { client_code: clientCode, task, model: provider.model, input_sha256: await sha256(JSON.stringify([promptVersion, prompt, schema, text])) }
      const saved = await cache.get(key)
      if (saved !== null) return { output: saved, cached: true }
      const output = await provider.ask({ prompt, schema, text })
      if (!matches(schema, output)) throw new AiError('bad_output', 'AI 回答的格式不對')
      await cache.put(key, output)
      return { output, cached: false }
    },
  }
}
