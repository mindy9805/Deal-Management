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
//
// 選用（呼叫端沒給就只問一次）：retryWaits 是遇到 503 時每次再問前要等的毫秒數；
//   fallback 是備援供應者，重試完還是 503 才問它。429、金鑰錯、回答不對都不重試、不改問。
//   同一份素材不論哪個型號答的，之後都用那一份快取，結果不會變（NFR-01）。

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

// 有開重試或備援的呼叫端：超過這麼久就不再開始新的呼叫。
// 最後一次最長再跑 30 秒，仍低於後端函式的 150 秒上限（TECH-03）
const DEADLINE_MS = 90_000

const overloaded = (e) => e instanceof AiError && e.kind === 'busy' && e.status === 503

export function createAi({ cache, provider, fallback = null, retryWaits = [], sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = Date.now, log = console.log }) {
  const started = now()
  const inTime = () => now() - started < DEADLINE_MS
  const guarded = Boolean(fallback) || retryWaits.length > 0

  async function askOnce(source, { prompt, schema, text }) {
    if (guarded && !inTime()) throw new AiError('busy', 'AI 太忙或額度用完', null, { status: 503 })
    const output = await source.ask({ prompt, schema, text })
    if (!matches(schema, output)) throw new AiError('bad_output', 'AI 回答的格式不對')
    return output
  }

  async function askWithRetry(question) {
    for (let tries = 0; ; tries++) {
      try {
        return await askOnce(provider, question)
      } catch (e) {
        if (!overloaded(e) || tries >= retryWaits.length || !inTime()) throw e
        await sleep(retryWaits[tries])
      }
    }
  }

  // 回 { output, source }。備援也失敗時丟原本的 503，不會比沒有備援時更糟
  async function ask(task, question) {
    try {
      return { output: await askWithRetry(question), source: provider }
    } catch (error) {
      if (!overloaded(error) || !fallback || !inTime()) throw error
      try {
        const output = await askOnce(fallback, question)
        log('AI 改用備援型號', JSON.stringify({ task, model: fallback.model }))
        return { output, source: fallback }
      } catch (other) {
        // 備援壞掉的任何原因都不往外丟；只記種類，不記內容
        log('AI 備援型號也失敗', JSON.stringify({ task, model: fallback.model, kind: other.kind ?? other.name, status: other.status }))
        throw error
      }
    }
  }

  return {
    async askJson({ clientCode, task, promptVersion, prompt, schema, text }) {
      // 公司放在鍵裡，兩家就算素材一樣也不共用（PERM-02）；提示詞或內文改了，指紋就不同
      const fingerprint = await sha256(JSON.stringify([promptVersion, prompt, schema, text]))
      const keyOf = (source) => ({ client_code: clientCode, task, model: source.model, input_sha256: fingerprint })
      for (const source of fallback ? [provider, fallback] : [provider]) {
        const saved = await cache.get(keyOf(source))
        if (saved !== null) return { output: saved, cached: true }
      }
      const { output, source } = await ask(task, { prompt, schema, text })
      await cache.put(keyOf(source), output)
      return { output, cached: false }
    },
  }
}
