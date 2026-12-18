// 後端函式 material-import：W02 上傳素材、分批處理、排除雜訊與歸戶（步驟 2 里程碑 2-a、2-b）
// 規則：INT-01～INT-06、INT-08、INT-11、TECH-03、PERM-02、PERM-03、NFR-01；設計 R-1、R-12
//
// 呼叫方式（前端 supabase.functions.invoke）：POST，標頭 x-action：
//   start ：內容 { total }，開一個批次，回 { batch_id }
//   upload：內容是一個檔案本身，標頭 x-batch-id、x-file-name（encodeURIComponent），回 { result, … }
//   run   ：內容 { batch_id?, retry_id? }，處理下一批，回 { processed, remaining, stop? }；前端一直呼叫到 remaining 是 0。
//           全部讀完、認完的那一次會歸戶；沒有新素材時呼叫就是「重新比對」
//   scheduled：排程（pg_cron）每天一次，標頭 x-cron-secret；逐家把沒做完的素材接著做完，不看登入身分（e-4b、INT-11）
// 標頭 x-client-code 是畫面上顯示的公司，只拿來核對：和目前身分不同就拒絕，避免切換身分時傳進別家（PERM-02）。
// 公司一律取自身分，不採用前端傳的值。規則在 intake.js，讀寫資料在 data.js。
import { createAi } from '../_shared/ai/index.js'
import { geminiProvider } from '../_shared/ai/gemini.js'
import { createDb } from './data.js'
import { matchAll, receiveFile, retryFile, runBatch } from './intake.js'
import { handleScheduled } from './schedule.js'

const db = createDb({
  url: Deno.env.get('SUPABASE_URL') ?? '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
})
const provider = geminiProvider({ apiKey: Deno.env.get('GEMINI_API_KEY') ?? '' }) // 只在 Supabase 密鑰（TECH-03）
const READ_LIMIT = 20 * 1024 * 1024 // 超過 1 MB 會記成處理失敗；超過 20 MB 連讀都不讀

// 邊讀邊算大小：沒有 content-length 的請求也不會整個讀進記憶體。超過回 null
async function readLimited(req: Request) {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of req.body ?? []) {
    size += part.length
    if (size > READ_LIMIT) return null
    parts.push(part)
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer())
}
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-action, x-batch-id, x-file-name, x-client-code, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

async function handle(req: Request) {
  // 排程分支（e-4b）：只認 x-cron-secret，不經登入身分；公司由 schedule.js 逐家列出（PERM-02）。其餘照原本流程
  if (req.headers.get('x-action') === 'scheduled') {
    const result = await handleScheduled({
      db, secret: req.headers.get('x-cron-secret') ?? '', expected: Deno.env.get('CRON_SECRET'),
      makeAi: (cache) => createAi({ cache, provider }),
    })
    return reply(result.status, result.body)
  }
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const who = token ? await db.whoami(token) : null
  if (!who?.person || !who?.client) return reply(403, { error: '沒有登入身分，請先登入或在頁首選身分' })
  if (!['sales', 'manager'].includes(who.role)) return reply(403, { error: '只有業務和業務主管能上傳素材' })
  const code = who.client.code
  if (req.headers.get('x-client-code') !== code) return reply(409, { error: '目前的身分已經換成別家公司，請重新整理後再做一次' })
  const mine = db.forClient(code)
  const action = req.headers.get('x-action')

  if (action === 'upload') {
    const batchId = req.headers.get('x-batch-id') ?? ''
    if (!UUID.test(batchId) || !(await mine.hasBatch(batchId))) return reply(400, { error: '找不到這次上傳的批次，請重新上傳' })
    let fileName = ''
    try {
      fileName = (decodeURIComponent(req.headers.get('x-file-name') ?? '').split(/[\\/]/).pop() ?? '').normalize('NFC').slice(0, 255)
    } catch {
      // 下面一起處理
    }
    if (!fileName) return reply(400, { error: '檔名讀不了，請改用一般的檔名' })
    const bytes = await readLimited(req)
    if (!bytes) return reply(413, { error: '檔案太大，每份上限 1 MB' })
    return reply(200, await receiveFile({ store: mine.store, client: { code }, personId: who.person.id, batchId, fileName, bytes, now: new Date().toISOString() }))
  }

  const body = await req.json().catch(() => null) ?? {}
  if (action === 'start') {
    if (!Number.isInteger(body.total) || body.total < 1) return reply(400, { error: '沒有選檔案' })
    return reply(200, { batch_id: await mine.startBatch(who.person.id, body.total) })
  }
  if (action === 'run') {
    for (const id of [body.batch_id, body.retry_id]) if (id && !UUID.test(id)) return reply(400, { error: '編號不對' })
    if (body.retry_id && !(await retryFile({ store: mine.store, id: body.retry_id }))) return reply(409, { error: '這一份現在不能重新處理，請重新整理' })
    const lease = await mine.lock()
    if (!lease) return reply(200, { processed: 0, remaining: await mine.remaining(), stop: 'locked', wait_seconds: 5 })
    try {
      const ai = createAi({ cache: mine.cache, provider })
      const client = await mine.profile()
      const result = await runBatch({ store: mine.store, ai, client })
      await mine.settleBatches(body.batch_id && (await mine.hasBatch(body.batch_id)) ? body.batch_id : null)
      const remaining = await mine.remaining()
      const matched = remaining ? {} : await matchAll({ store: mine.store, client, ai }) // 歸戶與開新案（INT-04、INT-05）；INT-09 問 AI 是不是另一案
      return reply(200, { ...result, ...matched, remaining })
    } finally {
      await mine.unlock(lease)
    }
  }
  return reply(400, { error: '不知道要做什麼（x-action 要是 start、upload 或 run）' })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return reply(405, { error: '只接受 POST' })
  try {
    return await handle(req)
  } catch (e) {
    console.error('material-import', e) // 細節只留在後端紀錄
    return reply(500, { error: '系統暫時有問題，請稍後再試；已經上傳的不會重複' })
  }
})
