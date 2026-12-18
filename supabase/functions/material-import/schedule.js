// 每日補跑沒做完的素材批次（e-4b，設計 A-142；規則 INT-11、TECH-03、PERM-02、NFR-05、NFR-01）。
// 排程（pg_cron）每天呼叫一次：逐家把狀態還是 pending、parsed 的素材接著處理，全部認完才歸戶，和 W02 的 run 同一套（intake.js）。
// 不碰處理邏輯：只負責驗排程密鑰、逐家拿鎖、在時間預算內重複呼叫 runBatch、最後歸戶並放鎖。
// 後端函式單次最長 150 秒（TECH-03），所以預算留 110 秒；做不完的留在資料庫，隔天或業務在 W02 按「處理」接著做。
// 公司只從資料庫列出，不採用呼叫者傳的值（PERM-02）；紀錄只寫公司、數量與停止原因，不寫素材內容與檔名（TECH-03）。
import { matchAll, runBatch } from './intake.js'

const BUDGET_MS = 110_000 // 整個呼叫共用；超過就不再處理下一家（TECH-03）
// 最晚幾秒還可以開新的一份：150 秒上限，扣掉一份最慢兩次 AI（認人、可疑信檢查各 30 秒），再留 20 秒給讀檔、寫資料庫與歸戶（TECH-03）
const ITEM_START_LIMIT_MS = 70_000

// 比對密鑰：先各自取雜湊值再比，不洩漏猜對了幾個字（同 weekly-report）
async function same(a, b) {
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
  const [x, y] = await Promise.all([hash(a), hash(b)])
  return x.reduce((diff, v, i) => diff | (v ^ y[i]), 0) === 0
}

// db：createDb 的結果（另需 listClients）；makeAi(cache)：用這一家的 AI 快取做出 AI 介面；
// steps 只給測試換掉處理步驟；now 預設用電腦時間，只用來量這一次呼叫花了多久，不影響任何業務日期（CORE-05）
export async function handleScheduled({ db, secret, expected, makeAi, log = console.error, now = Date.now, steps = { runBatch, matchAll }, budgetMs = BUDGET_MS }) {
  // 密鑰沒設定或不相同一律擋下，什麼都不讀（PERM-02）
  if (typeof expected !== 'string' || expected === '' || typeof secret !== 'string' || !(await same(secret, expected))) {
    return { status: 403, body: { ok: false, error: '沒有權限' } }
  }
  const start = now()
  const results = []
  for (const code of await db.listClients()) {
    if (now() - start >= budgetMs) {
      log(`material-import scheduled｜公司 ${code}｜時間用完，留到下次`)
      results.push({ client_code: code, skipped: 'time' })
      continue
    }
    const mine = db.forClient(code) // 這一家以後所有讀寫都從這裡走（INV-1）
    const lease = await mine.lock() // 同一家同時只有一個在處理，和使用者手動處理共用（TECH-03）
    if (!lease) {
      log(`material-import scheduled｜公司 ${code}｜正在處理中，跳過`)
      results.push({ client_code: code, skipped: 'locked' })
      continue
    }
    try {
      const ai = makeAi(mine.cache)
      const client = await mine.profile()
      let processed = 0
      let stop
      // 每一批之前先看還剩幾份，沒有就不呼叫處理步驟，省一次空跑
      while (now() - start < budgetMs && (await mine.remaining()) > 0) {
        const r = await steps.runBatch({ store: mine.store, ai, client, now, startBy: start + ITEM_START_LIMIT_MS })
        processed += r.processed ?? 0
        if (r.stop) { stop = r.stop; break } // busy（AI 忙線）、config（沒設定）：不是素材的問題，這一家先停
        if (!r.processed) break // 沒有可處理的了
      }
      await mine.settleBatches(null) // 更新批次進度
      let remaining = await mine.remaining()
      if (!stop && remaining > 0) stop = 'time'
      if (remaining === 0) {
        // 全部讀完、認完才歸戶與開新案（INT-04、INT-05）；沒有新素材時就是重新比對
        const matched = await steps.matchAll({ store: mine.store, client, ai }) // INT-09 也要問 AI
        if (matched?.stop) stop = matched.stop
        remaining = await mine.remaining()
      }
      log(`material-import scheduled｜公司 ${code}｜處理 ${processed} 份、剩 ${remaining} 份${stop ? `｜停止原因 ${stop}` : ''}`)
      results.push({ client_code: code, processed, remaining, ...(stop ? { stop } : {}) })
    } catch (error) {
      // 一家失敗不影響其他家；原因只留在後端紀錄，不回給呼叫者，也不含素材內容
      log(`material-import scheduled｜公司 ${code}｜失敗：${error?.message ?? error}`)
      results.push({ client_code: code, error: '處理失敗，請看函式執行紀錄' })
    } finally {
      await mine.unlock(lease).catch(() => {}) // 放不掉也不連累其他家；鎖過了 170 秒會自動失效
    }
  }
  return { status: 200, body: { ok: true, results } }
}
