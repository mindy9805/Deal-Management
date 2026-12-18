// AI 介面與 AI 快取的測試（步驟 2 里程碑 2-a）。執行：node --test
// 規則：TECH-02（可換模型）、TECH-03（同一份不重複呼叫）、NFR-01；設計 R-5、INV-4。不連網路、不用真的金鑰。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AiError, createAi, matches } from './index.js'
import { geminiProvider } from './gemini.js'

const SCHEMA = { type: 'object', properties: { names: { type: 'array', items: { type: 'string' } }, who: { type: ['string', 'null'] } }, required: ['names', 'who'] }
const ASK = { clientCode: 'T1', task: 'demo', promptVersion: 'v1', prompt: '抄出名字', schema: SCHEMA, text: '原文' }
const GOOD = { names: ['甲'], who: null }

// 假的快取：和資料庫一樣，（公司、工作、模型、指紋）相同就是同一筆
function setup(answers = [GOOD]) {
  const rows = new Map()
  const calls = []
  const id = (k) => JSON.stringify([k.client_code, k.task, k.model, k.input_sha256])
  const cache = { get: async (k) => rows.get(id(k)) ?? null, put: async (k, output) => void (rows.has(id(k)) || rows.set(id(k), output)) }
  const provider = { model: 'fake-1', ask: async (q) => { calls.push(q); const a = answers[Math.min(calls.length, answers.length) - 1]; if (a instanceof Error) throw a; return a } }
  return { rows, calls, cache, provider, ai: createAi({ cache, provider }) }
}

test('同一份內容第二次不呼叫 AI，結果一樣（TECH-03、NFR-01）', async () => {
  const s = setup([GOOD, { names: ['乙'], who: null }])
  assert.deepEqual(await s.ai.askJson(ASK), { output: GOOD, cached: false })
  assert.deepEqual(await s.ai.askJson(ASK), { output: GOOD, cached: true })
  assert.equal(s.calls.length, 1)
})

test('公司、工作、提示詞、版本、內文、模型有一樣不同，就是另一筆（PERM-02）', async () => {
  const s = setup()
  await s.ai.askJson(ASK)
  for (const change of [{ clientCode: 'T2' }, { task: 'x' }, { promptVersion: 'v2' }, { prompt: 'x' }, { text: '原文2' }]) await s.ai.askJson({ ...ASK, ...change })
  await createAi({ cache: s.cache, provider: { ...s.provider, model: 'fake-2' } }).askJson(ASK)
  assert.equal(s.calls.length, 7)
  assert.equal(s.rows.size, 7)
})

test('快取的鍵不存內文，只存指紋', async () => {
  const s = setup()
  await s.ai.askJson(ASK)
  assert.ok(![...s.rows.keys()].some((k) => k.includes('原文') || k.includes('抄出')))
  assert.match(JSON.parse([...s.rows.keys()][0])[3], /^[0-9a-f]{64}$/)
})

test('格式不對的回答不採用、不存快取，下次會再問', async () => {
  const s = setup([{ names: '甲', who: null }, GOOD])
  await assert.rejects(s.ai.askJson(ASK), (e) => e instanceof AiError && e.kind === 'bad_output')
  assert.equal(s.rows.size, 0)
  assert.deepEqual(await s.ai.askJson(ASK), { output: GOOD, cached: false })
})

test('格式檢查：少欄位、多欄位、型別不對都不過', () => {
  assert.equal(matches(SCHEMA, GOOD), true)
  for (const bad of [null, [], '甲', { names: [] }, { ...GOOD, extra: 1 }, { names: [1], who: null }, { names: [], who: 3 }]) assert.equal(matches(SCHEMA, bad), false, JSON.stringify(bad))
})

// ── Gemini 的細節 ──
const done = (text, status = 'completed') => ({ status, steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text }] }] })
const gemini = (respond, key = 'test-key') => {
  const sent = []
  const p = geminiProvider({ apiKey: key, timeoutMs: 30, fetch: async (url, init) => { sent.push({ url, ...init, body: JSON.parse(init.body) }); return respond(init) } })
  return { p, sent }
}
const Q = { prompt: '抄出名字', schema: SCHEMA, text: '原文' }
const json = (status, body, headers) => new Response(JSON.stringify(body), { status, headers })

test('Gemini：金鑰只放標頭，不放網址；不讓對方保留內容；內文和指示分開放（TECH-03、SEC-01）', async () => {
  const { p, sent } = gemini(() => json(200, done(JSON.stringify(GOOD))))
  assert.deepEqual(await p.ask(Q), GOOD)
  assert.equal(sent[0].headers['x-goog-api-key'], 'test-key')
  assert.ok(!sent[0].url.includes('test-key') && !JSON.stringify(sent[0].body).includes('test-key'))
  assert.equal(sent[0].body.store, false)
  assert.equal(sent[0].body.system_instruction, '抄出名字')
  assert.equal(sent[0].body.input, '原文')
  assert.deepEqual(sent[0].body.response_format.schema, SCHEMA)
})

test('Gemini：失敗時帶 HTTP 代碼，429 看得出是每日還是每分鐘限制，不帶對方的原文（TECH-03）', async () => {
  const codes = async (status, body) => { try { await gemini(() => json(status, body)).p.ask(Q) } catch (e) { return [e.status, e.limit] } assert.fail('應該要失敗') }
  const quota = (quotaId) => ({ error: { message: '原文', details: [{ violations: [{ quotaId }] }] } })
  assert.deepEqual(await codes(429, quota('GenerateRequestsPerDayPerProjectPerModel-FreeTier')), [429, 'day'])
  assert.deepEqual(await codes(429, quota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier')), [429, 'minute'])
  assert.deepEqual(await codes(429, {}), [429, null], '看不出來就不猜')
  assert.deepEqual(await codes(503, {}), [503, null])
  assert.deepEqual(await codes(500, {}), [500, null])
  assert.deepEqual(await codes(403, {}), [403, null])
})

test('Gemini：每種失敗分清楚，訊息不含金鑰與素材內容', async () => {
  const kind = async (respond, key) => { try { await gemini(respond, key).p.ask(Q) } catch (e) { assert.ok(e instanceof AiError, e); assert.ok(!/test-key|原文/.test(e.message)); return e } assert.fail('應該要失敗') }
  assert.equal((await kind(() => json(429, {}, { 'retry-after': '12' }))).retryAfter, 12)
  assert.equal((await kind(() => json(429, {}))).kind, 'busy')
  assert.equal((await kind(() => json(503, {}))).kind, 'busy')
  assert.equal((await kind(() => json(500, {}))).kind, 'temporary')
  assert.equal((await kind(() => json(400, { error: { code: 'invalid_request', message: '原文' } }))).kind, 'bad_output', '只有這一份被退回，不能卡住整批')
  assert.equal((await kind(() => json(400, { error: { message: 'API key not valid. test-key' } }))).kind, 'config')
  const unpaid = await kind(() => json(402, { error: { code: 'payment_required' } }))
  assert.deepEqual([unpaid.kind, /額度|餘額/.test(unpaid.message)], ['config', true], '沒有餘額要講清楚，不能說成金鑰不對')
  for (const s of [401, 403, 404]) assert.equal((await kind(() => json(s, { error: { message: 'test-key 原文' } }))).kind, 'config', String(s))
  assert.equal((await kind(() => json(200, done('不是 JSON')))).kind, 'bad_output')
  assert.equal((await kind(() => json(200, done('{}', 'incomplete')))).kind, 'bad_output')
  assert.equal((await kind(() => json(200, {}))).kind, 'bad_output')
  assert.equal((await kind(() => { throw new TypeError('network') })).kind, 'temporary')
  // 逾時：Node 的 AbortSignal.timeout 計時器不會讓程式等它，沒有別的事要等時測試會在逾時前結束（被取消）。
  // 這裡另外掛一個計時器讓程式等到逾時觸發，觸發後就清掉；預期結果不變（TECH-03）
  assert.equal((await kind((init) => new Promise((_, no) => {
    const wait = setTimeout(() => {}, 1_000)
    init.signal.addEventListener('abort', () => { clearTimeout(wait); no(init.signal.reason) })
  }))).kind, 'temporary', '逾時')
  let called = false
  assert.equal((await kind(() => { called = true }, '')).kind, 'config')
  assert.equal(called, false, '沒有金鑰就不連出去')
})

// ── 503 時重試與備援型號（TECH-03、NFR-01；2026-12-18 展示前修正）──
const busy = (status = 503) => new AiError('busy', 'AI 太忙或額度用完', null, { status })
// answers 依呼叫順序回；最後一個會一直沿用
const scripted = (model, answers) => {
  const calls = []
  return { model, calls, ask: async (q) => { calls.push(q); const a = answers[Math.min(calls.length, answers.length) - 1]; if (a instanceof Error) throw a; return a } }
}
function retrying(primary, fallback, { clock = () => 0, cache } = {}) {
  const base = setup()
  const waited = []
  const logs = []
  const make = () => createAi({ cache: cache ?? base.cache, provider: primary, fallback, retryWaits: [2000, 4000], sleep: async (ms) => void waited.push(ms), now: clock, log: (...a) => logs.push(a.join(' ')) })
  return { ...base, ai: make(), make, waited, logs }
}

test('503：等 2 秒、4 秒再問，成功就用，存在主要型號下', async () => {
  const primary = scripted('main', [busy(), busy(), GOOD])
  const fallback = scripted('backup', [GOOD])
  const s = retrying(primary, fallback)
  assert.deepEqual(await s.ai.askJson(ASK), { output: GOOD, cached: false })
  assert.deepEqual(s.waited, [2000, 4000])
  assert.equal(fallback.calls.length, 0)
  assert.equal(JSON.parse([...s.rows.keys()][0])[2], 'main')
})

test('一直 503：改問備援型號；之後同一份直接用快取，兩個型號都不再問（NFR-01）', async () => {
  const primary = scripted('main', [busy()])
  const fallback = scripted('backup', [GOOD])
  const s = retrying(primary, fallback)
  assert.deepEqual(await s.ai.askJson(ASK), { output: GOOD, cached: false })
  assert.equal(primary.calls.length, 3)
  assert.equal(fallback.calls.length, 1)
  assert.equal(JSON.parse([...s.rows.keys()][0])[2], 'backup')
  assert.deepEqual(await s.make().askJson(ASK), { output: GOOD, cached: true })
  assert.equal(primary.calls.length, 3)
  assert.equal(fallback.calls.length, 1)
  assert.ok(s.logs.some((l) => l.includes('backup')) && !s.logs.some((l) => l.includes(ASK.text)), '紀錄有型號、沒有內文')
})

test('429、設定錯、回答不對：不重試、不改問', async () => {
  for (const error of [busy(429), new AiError('config', 'x'), new AiError('bad_output', 'x'), new AiError('temporary', 'x')]) {
    const primary = scripted('main', [error])
    const fallback = scripted('backup', [GOOD])
    const s = retrying(primary, fallback)
    await assert.rejects(s.ai.askJson(ASK), (e) => e === error)
    assert.equal(primary.calls.length, 1)
    assert.equal(fallback.calls.length, 0)
    assert.deepEqual(s.waited, [])
  }
})

test('重試中變成別的錯誤就停，丟那個錯誤', async () => {
  const quota = busy(429)
  const primary = scripted('main', [busy(), quota])
  const s = retrying(primary, scripted('backup', [GOOD]))
  await assert.rejects(s.ai.askJson(ASK), (e) => e === quota)
  assert.equal(primary.calls.length, 2)
})

test('備援型號也失敗（任何原因）：丟原本的 503，不存快取', async () => {
  for (const other of [new AiError('config', 'AI 設定或金鑰不對（404）'), busy(), { names: 3 }, new TypeError('steps.filter is not a function')]) {
    const s = retrying(scripted('main', [busy()]), scripted('backup', [other]))
    await assert.rejects(s.ai.askJson(ASK), (e) => e instanceof AiError && e.kind === 'busy' && e.status === 503)
    assert.equal(s.rows.size, 0)
    assert.ok(s.logs.some((l) => l.includes('backup')))
  }
})

test('超過 90 秒就不再開始新的呼叫：不問、不等、不改問（TECH-03）', async () => {
  let t = 0
  const primary = scripted('main', [busy()])
  const fallback = scripted('backup', [GOOD])
  const s = retrying(primary, fallback, { clock: () => t })
  t = 91_000
  await assert.rejects(s.ai.askJson(ASK), (e) => e.kind === 'busy' && e.status === 503)
  assert.equal(primary.calls.length + fallback.calls.length, 0)
  assert.deepEqual(s.waited, [])
})

test('很慢的 503 加上多份素材：最後一次呼叫仍在 90 秒前開始（150 秒上限）', async () => {
  let t = 0
  const starts = []
  const slow = (model) => ({ model, ask: async () => { starts.push(t); t += 30_000; throw busy() } })
  const base = setup()
  const ai = createAi({ cache: base.cache, provider: slow('main'), fallback: slow('backup'), retryWaits: [2000, 4000], sleep: async (ms) => void (t += ms), now: () => t, log: () => {} })
  for (const text of ['一', '二', '三', '四']) await assert.rejects(ai.askJson({ ...ASK, text }), (e) => e.status === 503)
  assert.ok(starts.length > 0 && Math.max(...starts) < 90_000, JSON.stringify(starts))
})

test('超過時間後，已經有快取的素材照樣拿得到', async () => {
  let t = 0
  const s = retrying(scripted('main', [GOOD]), scripted('backup', [GOOD]), { clock: () => t })
  await s.ai.askJson(ASK)
  t = 200_000
  assert.deepEqual(await s.ai.askJson(ASK), { output: GOOD, cached: true })
})

test('沒給 retryWaits 與 fallback：和原本一樣只問一次（material-import 不受影響）', async () => {
  const s = setup([busy(), GOOD])
  await assert.rejects(s.ai.askJson(ASK), (e) => e.status === 503)
  assert.equal(s.calls.length, 1)
})
