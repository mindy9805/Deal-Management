// 每日補跑素材批次（e-4b，設計 A-142 AC-1～AC-6）的測試。執行：node --test
// 規則：INT-11、TECH-03、PERM-02、NFR-05、NFR-01。資料層與處理步驟都換成假的；全部用虛構的範例資料（TECH-03）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runBatch } from './intake.js'
import { handleScheduled } from './schedule.js'

const SECRET = 'cron-secret-example'

// 假資料層：記下每次用哪一家、拿鎖、放鎖、讀剩幾份
function fixture({ clients = ['T1', 'T2', 'T3'], locked = [], remaining = {}, batches = {}, profileFails = [], matchReplies = {} } = {}) {
  const t = { ms: 0, listed: 0, used: [], locks: [], unlocks: [], settled: [], runs: [], matches: [], logs: [] }
  const left = Object.fromEntries(clients.map((c) => [c, remaining[c] ?? 0]))
  const db = {
    listClients: async () => { t.listed++; return clients },
    forClient: (code) => {
      t.used.push(code)
      return {
        store: { code }, cache: { code },
        lock: async () => { t.locks.push(code); return locked.includes(code) ? null : `lease-${code}` },
        unlock: async (id) => { t.unlocks.push(id) },
        profile: async () => { if (profileFails.includes(code)) throw new Error('讀不到公司資料'); return { code, awaitingLegacy: false } },
        settleBatches: async (closing) => { t.settled.push([code, closing]) },
        remaining: async () => left[code],
      }
    },
  }
  const steps = {
    // 每一批處理 5 份（照 intake.js 的 BATCH_SIZE），可用 batches 指定每一批的結果
    runBatch: async ({ store }) => {
      const code = store.code
      const plan = batches[code]?.shift()
      const r = plan ?? { processed: Math.min(5, left[code]) }
      left[code] = Math.max(0, left[code] - (r.processed ?? 0))
      t.runs.push(code)
      t.ms += r.cost ?? 10_000
      if (r.throws) throw new Error(r.throws)
      return r
    },
    matchAll: async ({ store }) => { t.matches.push(store.code); return matchReplies[store.code] ?? {} },
  }
  const call = (over = {}) => handleScheduled({
    db, steps, secret: SECRET, expected: SECRET, makeAi: (cache) => ({ cache }), log: (line) => t.logs.push(line), now: () => t.ms, ...over,
  })
  return { t, db, steps, call, left }
}

// ---- AC-1 密鑰（R-2、PERM-02） ----
test('密鑰沒帶、不對、空字串、伺服器沒設：一律 403，什麼都不讀（PERM-02）', async () => {
  const f = fixture()
  for (const secret of [undefined, '', 'wrong']) assert.equal((await f.call({ secret })).status, 403)
  assert.equal((await f.call({ expected: undefined })).status, 403)
  assert.equal((await f.call({ expected: '', secret: '' })).status, 403)
  assert.equal(f.t.listed, 0)
  assert.deepEqual(f.t.used, [])
  assert.deepEqual(f.t.runs, [])
})

// ---- AC-2 逐家、公司隔離（R-1、INV-1） ----
test('三家各自處理自己的素材，每家只經過 forClient(自己)，各寫一行紀錄（R-1、INV-1、NFR-05）', async () => {
  const f = fixture({ remaining: { T1: 7, T2: 3, T3: 0 } })
  const { status, body } = await f.call()
  assert.equal(status, 200)
  assert.deepEqual(f.t.used, ['T1', 'T2', 'T3'])
  assert.deepEqual(f.t.runs, ['T1', 'T1', 'T2'], 'T1 有 7 份＝5＋2 兩批、T2 有 3 份一批、T3 沒有就不跑')
  assert.deepEqual(body.results.map((r) => [r.client_code, r.processed, r.remaining]), [['T1', 7, 0], ['T2', 3, 0], ['T3', 0, 0]])
  assert.equal(f.t.logs.length, 3)
  for (const [i, code] of ['T1', 'T2', 'T3'].entries()) assert.match(f.t.logs[i], new RegExp(`公司 ${code}`))
  assert.deepEqual(f.left, { T1: 0, T2: 0, T3: 0 })
})

test('請求裡的公司、批次編號一律不採用，公司只從資料庫列出（PERM-02）', async () => {
  const f = fixture({ clients: ['T1'] })
  await f.call({ args: { client_code: 'T2', batch_id: 'b9' } })
  assert.deepEqual(f.t.used, ['T1'])
})

// ---- AC-3 鎖（R-3） ----
test('有人正在處理的那家跳過，不算失敗；其他家照做（R-3、TECH-03）', async () => {
  const f = fixture({ remaining: { T1: 5, T2: 5, T3: 5 }, locked: ['T2'] })
  const { body } = await f.call()
  const by = Object.fromEntries(body.results.map((r) => [r.client_code, r]))
  assert.equal(by.T2.skipped, 'locked')
  assert.equal(by.T2.error, undefined)
  assert.equal(by.T1.remaining, 0)
  assert.equal(by.T3.remaining, 0)
  assert.ok(!f.t.runs.includes('T2'))
  assert.ok(!f.t.matches.includes('T2'))
  assert.deepEqual(f.t.unlocks, ['lease-T1', 'lease-T3'], '沒拿到鎖就沒有鎖可放')
})

test('處理中出錯也一定放鎖，只有那一家失敗（R-3、AC-5）', async () => {
  const f = fixture({ remaining: { T1: 5, T2: 5, T3: 5 }, batches: { T2: [{ throws: '資料庫當掉' }] } })
  const { status, body } = await f.call()
  assert.equal(status, 200)
  const by = Object.fromEntries(body.results.map((r) => [r.client_code, r]))
  assert.match(by.T2.error, /處理失敗/)
  assert.ok(!JSON.stringify(by.T2).includes('資料庫當掉'), '錯誤原因只進後端紀錄，不回給呼叫者')
  assert.equal(by.T1.remaining, 0)
  assert.equal(by.T3.remaining, 0)
  assert.deepEqual(f.t.unlocks.sort(), ['lease-T1', 'lease-T2', 'lease-T3'])
  assert.ok(f.t.logs.some((l) => /公司 T2/.test(l) && /失敗/.test(l)))
})

test('讀公司資料就出錯：照樣放鎖，不連累其他家（AC-5）', async () => {
  const f = fixture({ remaining: { T1: 5, T2: 5 }, clients: ['T1', 'T2'], profileFails: ['T1'] })
  const { body } = await f.call()
  assert.match(body.results[0].error, /處理失敗/)
  assert.equal(body.results[1].remaining, 0)
  assert.deepEqual(f.t.unlocks.sort(), ['lease-T1', 'lease-T2'])
})

// ---- AC-4 接續與預算（R-1、TECH-03） ----
test('一批做不完就接著做，全部做完才歸戶，每家都更新批次進度（R-1、INT-04、INT-05）', async () => {
  const f = fixture({ clients: ['T1'], remaining: { T1: 12 } })
  const { body } = await f.call()
  assert.deepEqual(f.t.runs, ['T1', 'T1', 'T1'], '12 份＝5＋5＋2')
  assert.deepEqual(f.t.matches, ['T1'])
  assert.deepEqual(f.t.settled, [['T1', null]])
  assert.equal(body.results[0].processed, 12)
})

test('時間預算用完就停，回報剩幾份、不歸戶；進度在資料庫，下次接著做（TECH-03）', async () => {
  // 每一批花 40 秒、預算 110 秒：第 3 批結束後已用 120 秒
  const f = fixture({ clients: ['T1'], remaining: { T1: 40 }, batches: { T1: Array.from({ length: 10 }, () => ({ processed: 5, cost: 40_000 })) } })
  const { body } = await f.call()
  assert.equal(f.t.runs.length, 3)
  assert.equal(body.results[0].remaining, 25)
  assert.equal(body.results[0].stop, 'time')
  assert.deepEqual(f.t.matches, [], '還沒讀完、認完不歸戶')
  assert.deepEqual(f.t.settled, [['T1', null]], '進度照樣更新')
  assert.deepEqual(f.t.unlocks, ['lease-T1'])
})

test('預算在前一家就用完：後面的家不拿鎖、不處理，標「時間用完」（TECH-03）', async () => {
  const f = fixture({ remaining: { T1: 40, T2: 5, T3: 5 }, batches: { T1: Array.from({ length: 10 }, () => ({ processed: 5, cost: 40_000 })) } })
  const { body } = await f.call()
  const by = Object.fromEntries(body.results.map((r) => [r.client_code, r]))
  assert.equal(by.T2.skipped, 'time')
  assert.equal(by.T3.skipped, 'time')
  assert.deepEqual(f.t.locks, ['T1'])
})

test('AI 忙線或沒設定：停下那一家並說明，不歸戶，繼續下一家（AC-4）', async () => {
  const f = fixture({
    remaining: { T1: 10, T2: 5, T3: 5 },
    batches: { T1: [{ processed: 2, stop: 'busy', wait_seconds: 20 }], T2: [{ processed: 0, stop: 'config', message: '還沒設定 AI 金鑰' }] },
  })
  const { body } = await f.call()
  const by = Object.fromEntries(body.results.map((r) => [r.client_code, r]))
  assert.equal(by.T1.stop, 'busy')
  assert.equal(by.T2.stop, 'config')
  assert.equal(by.T3.remaining, 0)
  assert.ok(!f.t.matches.includes('T1') && !f.t.matches.includes('T2'))
  assert.deepEqual(f.t.matches, ['T3'])
})

test('歸戶因為既有案件還沒匯入而暫停：回報原因，不算失敗（INT-05、STG-05）', async () => {
  const f = fixture({ clients: ['T1'], remaining: { T1: 3 }, matchReplies: { T1: { stop: 'legacy', message: '既有案件還沒匯入' } } })
  const { body } = await f.call()
  assert.equal(body.results[0].stop, 'legacy')
  assert.equal(body.results[0].error, undefined)
})

test('沒有待處理的素材：不呼叫處理步驟，只更新進度與重新比對（INT-07）', async () => {
  const f = fixture({ clients: ['T1'], remaining: { T1: 0 } })
  await f.call()
  assert.equal(f.t.runs.length, 0, '沒有東西就不空跑')
  assert.deepEqual(f.t.matches, ['T1'])
})

// ---- AC-6 不外洩、不改登入流程（INV-3、INV-4） ----
test('紀錄只有公司、數量與停止原因，不含素材內容或密鑰（INV-4、TECH-03）', async () => {
  const f = fixture({ clients: ['T1'], remaining: { T1: 3 } })
  await f.call()
  for (const line of f.t.logs) assert.ok(!line.includes(SECRET), line)
})

test('schedule.js 不用 Deno、不看電腦現在的時間當預設以外的依據、不寫素材內容進紀錄（INV-4）', () => {
  const code = readFileSync(new URL('./schedule.js', import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
  assert.ok(!/Deno\./.test(code), '邏輯要能在 node 測試，Deno 的部分留在 index.ts')
  assert.ok(!/\bcontent\b|file_name|\.eml/.test(code), '紀錄與回傳不碰素材內容與檔名')
})

test('index.ts 只多一個排程分支，沒有排程標頭時照原本的登入流程（INV-3）', () => {
  const code = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  assert.match(code, /x-action[^\n]*scheduled|'scheduled'/, '有排程分支')
  assert.match(code, /handleScheduled/)
  // 原本的登入檢查還在，而且在排程分支之後仍然存在
  assert.match(code, /沒有登入身分，請先登入或在頁首選身分/)
  assert.ok(code.indexOf('handleScheduled(') < code.indexOf('db.whoami('), '排程分支在登入檢查之前，且不經過登入身分')
})

test('AI 很慢時，每日補跑第 70 秒後不開新的一份，整次在 150 秒內；剩下的下次做完（TECH-03）', async () => {
  let ms = 0
  const starts = []
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, status: 'parsed', attempts: 0, kind: 'note', content: { text: `第 ${i} 份` } }))
  const left = () => rows.filter((r) => r.status === 'parsed')
  const store = { waiting: async (n) => left().slice(0, n), update: async (row, patch) => Object.assign(row, patch) }
  const mine = {
    store, cache: {}, lock: async () => 'lease', unlock: async () => {}, profile: async () => ({ code: 'T1', staff: [], domain: 't1.example.test' }),
    remaining: async () => left().length, settleBatches: async () => {},
  }
  const ai = { askJson: async () => { starts.push(ms); ms += 29_000; return { output: { companies: [], contact: null } } } }
  const once = async () => {
    ms = 0
    starts.length = 0
    await handleScheduled({
      db: { listClients: async () => ['T1'], forClient: () => mine }, secret: SECRET, expected: SECRET,
      makeAi: () => ai, log: () => {}, now: () => ms, steps: { runBatch, matchAll: async () => ({}) },
    })
  }
  await once()
  assert.deepEqual(starts, [0, 29_000, 58_000])
  assert.ok(ms <= 150_000)
  assert.equal(left().length, 9)
  for (let i = 0; i < 3; i++) await once()
  assert.equal(left().length, 0)
})
