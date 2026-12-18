// 收檔、分批處理與歸戶的流程（INT-01～INT-06、INT-08、INT-11、TECH-03、NFR-01；設計 R-1、R-4、R-12）。
// 這裡不直接碰資料庫：讀寫都經過 store（真的在 data.js，測試用假的），所以規則可以單獨測。
//
// 一份素材的狀態：pending 已收 → parsed 已讀 → identified 已認人 → done 已歸戶。
// 讀不進來是 failed；電子報、自動回覆、重複轉寄是 skipped（INT-02）；對不上的留在 identified，標待指定歸戶（INT-04）。
// 每做完一步就存一次。中斷後再跑，會從那一步接著做；AI 問過的有快取，不會重複問。
import { PROMPT_VERSION, SCHEMA, TASK, cleanIdentity, emailOf, question } from './identify.js'
import { parseEmail } from './email.js'
import { planMatches } from './match.js'
import { dedupeKey } from './noise.js'
import { SCREEN_SCHEMA, SCREEN_TASK, SCREEN_VERSION, aiFindings, keywordFindings, screenQuestion, screenResult } from './screen.js'
import { OTHER_SCHEMA, OTHER_TASK, OTHER_VERSION, materialText, otherCaseFinding, otherCaseQuestion } from './other-case.js'
import { parseText } from './text.js'

export const MAX_BYTES = 1024 * 1024 // 每份上限 1 MB
export const MAX_TRIES = 3
const BATCH_SIZE = 5 // TECH-03：後端函式每次最多 150 秒、2 秒 CPU，所以一次只做幾份
const START_LIMIT_MS = 60_000 // 超過就不再開始新的；加上最慢一次 AI（30 秒）仍遠低於 150 秒

async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const extension = (fileName) => fileName.match(/\.(txt|eml)$/i)?.[1].toLowerCase()

function fileProblem(fileName, size) {
  if (!extension(fileName)) return { code: 'format', message: '格式不支援，只收 .txt 和 .eml' }
  if (!size) return { code: 'empty', message: '檔案是空的' }
  if (size > MAX_BYTES) return { code: 'too_large', message: '檔案太大，每份上限 1 MB' }
  return null
}

// 收一份檔案。result：new 新的、retry 之前失敗這次重跑、duplicate 已上傳過、failed 處理失敗
export async function receiveFile({ store, client, personId, batchId, fileName, bytes, now }) {
  const sha = await sha256(bytes)
  const problem = fileProblem(fileName, bytes.length)
  const fresh = {
    batch_id: batchId, file_name: fileName, uploaded_by_person_id: personId, uploaded_at: now, storage_path: null,
    status: problem ? 'failed' : 'pending', error: problem, attempts: 0,
    kind: null, material_date: null, material_time: null, content: null, identity: null,
  }
  let row = await store.insert({ ...fresh, sha256: sha }) // 同公司同指紋只能有一列，重複時回 null（INT-11）
  let result = 'new'
  if (!row) {
    const old = await store.findBySha(sha)
    // 只有處理失敗，或上次傳到一半沒存到檔案的，才重跑同一列
    if (old.status !== 'failed' && old.storage_path) return { result: 'duplicate', file_name: old.file_name, uploaded_at: old.uploaded_at }
    row = await store.update(old, fresh)
    if (!row) return { result: 'duplicate', file_name: old.file_name, uploaded_at: old.uploaded_at } // 別的視窗剛好在處理
    result = 'retry'
  }
  if (problem) return { result: 'failed', error: problem }
  // 先記一列再存檔；路徑用素材編號，不用中文檔名（設計 F-4），重傳時蓋掉同一個檔
  const path = `${client.code}/${row.id}.${extension(fileName)}`
  try {
    await store.putFile(path, bytes)
  } catch {
    const error = { code: 'store', message: '檔案沒有存成功，請再上傳一次' }
    await store.update(row, { status: 'failed', error })
    return { result: 'failed', error }
  }
  await store.update(row, { storage_path: path })
  return { result }
}

// 「重新處理」：已經讀好的從認人接著做，其他從頭讀
export async function retryFile({ store, id }) {
  const row = await store.get(id)
  if (row?.status !== 'failed' || !row.storage_path) return false
  return (await store.update(row, { status: row.content ? 'parsed' : 'pending', error: null, attempts: 0 })) !== null
}

async function identify(row, { ai, client }) {
  const email = emailOf(row.kind, row.content, client)
  // 找不到客戶原文的轉寄信，內文是同事寫的，不問 AI
  if (row.content.missing_original) return { companies: [], contact: null, ...email }
  const { prompt, text } = question(row.kind, row.content, client)
  const { output } = await ai.askJson({ clientCode: client.code, task: TASK, promptVersion: PROMPT_VERSION, prompt, schema: SCHEMA, text })
  return { ...cleanIdentity(output, text, client), ...email }
}

// SEC-01、SEC-03（步驟 8 R-1～R-3）：客戶來信再查一次有沒有要我們照做的事。
// 回傳 { row, patch }：patch 是查完要一起存的欄位；null 代表這次 AI 沒完成，下次再查
async function screen(row, { store, ai, client, now }) {
  const done = (patch) => ({ row, patch: { ...patch, screened_at: new Date(now()).toISOString() } })
  if (row.content.missing_original) return done({}) // 內文是同事寫的，不是客戶來信
  const keyword = keywordFindings(row.content.subject, row.content.text)
  const only = (reason) => done({ ...screenResult(keyword, row.content, client), screen_error: reason })
  const tries = row.screen_attempts ?? 0
  if (tries >= MAX_TRIES) return only('AI 試了三次都沒有完成，只用關鍵字檢查')
  // 先記「又試一次」再問：函式被平台中止也會算進三次
  row = await store.update(row, { ...screenResult(keyword, row.content, client), screen_attempts: tries + 1 })
  const { prompt, text } = screenQuestion(row.content)
  try {
    const { output } = await ai.askJson({ clientCode: client.code, task: SCREEN_TASK, promptVersion: SCREEN_VERSION, prompt, schema: SCREEN_SCHEMA, text })
    const found = aiFindings(output, text)
    const extra = found.filter((f) => !keyword.some((k) => k.type === f.type))
    return done({ ...screenResult([...keyword, ...extra], row.content, client), screen_error: null })
  } catch (e) {
    if (e.kind === 'busy' || e.kind === 'config') {
      await store.update(row, { screen_attempts: tries }) // 不是這份的問題，不算一次
      throw e
    }
    return tries + 1 >= MAX_TRIES ? only('AI 試了三次都沒有完成，只用關鍵字檢查') : { row, patch: null }
  }
}

const GAVE_UP = {
  read: { code: 'read', message: '檔案試了三次都讀不到，可以按「重新處理」' },
  ai: { code: 'ai', message: 'AI 試了三次都沒有可用的回答，可以按「重新處理」' },
}

// 處理下一批。回傳 { processed }，提早停下時多 stop（busy、config）
// startBy：呼叫端給的「最晚幾點可以開新的一份」（每日排程用，TECH-03）；沒給就只看這一批自己的 60 秒
export async function runBatch({ store, ai, client, now = Date.now, log = console.error, startBy = Infinity }) {
  const start = now()
  let processed = 0
  // 開始一步之前先記「又試一次」。就算函式被平台中止、來不及記錯誤，也會算進三次，不會永遠卡在同一份（TECH-03）
  const begin = async (row, step) => {
    if (row.attempts < MAX_TRIES) return store.update(row, { attempts: row.attempts + 1 })
    await store.update(row, { status: 'failed', error: GAVE_UP[step] })
    return null
  }
  for (const waiting of await store.waiting(BATCH_SIZE)) {
    if (now() - start > START_LIMIT_MS || now() > startBy) break
    processed++
    let row = waiting
    let step = row.status === 'pending' ? 'read' : 'ai'
    try {
      // 已經認完人或歸戶、還沒查過的客戶來信：只補做可疑檢查（步驟 8 R-1）
      if (row.status !== 'pending' && row.status !== 'parsed') {
        const checked = await screen(row, { store, ai, client, now })
        if (checked.patch) await store.update(checked.row, checked.patch)
        continue
      }
      if (!(row = await begin(row, step))) continue
      if (step === 'read') {
        const bytes = await store.readFile(row.storage_path)
        const r = extension(row.file_name) === 'eml' ? parseEmail(bytes, { ownDomain: client.domain }) : parseText(bytes, { fileName: row.file_name, baseDate: client.baseDate })
        row = await store.update(row, r.ok
          ? {
              // 電子報、自動回覆到這裡為止，不問 AI（INT-02、INT-03）
              ...(r.noise ? { status: 'skipped', skip_reason: r.noise } : { status: 'parsed' }),
              kind: r.kind, material_date: r.date, material_time: r.time, content: r.content, dedupe_key: r.noise === 'newsletter' ? null : await dedupeKey(r), attempts: 0,
              // 關鍵字不用等 AI，讀完就先標（步驟 8 R-3）
              ...(r.kind === 'email' && r.noise !== 'newsletter' ? screenResult(keywordFindings(r.content.subject, r.content.text), r.content, client) : {}),
            }
          : { status: 'failed', error: r.error }) // 讀不進來的列進處理失敗，其他照跑（INT-08）
        if (row?.status !== 'parsed') continue
        step = 'ai'
        if (!(row = await begin(row, step))) continue
      }
      const identity = await identify(row, { ai, client })
      let extra = {}
      if (row.kind === 'email') {
        const checked = await screen(row, { store, ai, client, now })
        row = checked.row
        if (!checked.patch) {
          await store.update(row, { attempts: 0 }) // 認人沒問題；等可疑檢查完成才算「已認人」
          continue
        }
        extra = checked.patch
      }
      await store.update(row, { status: 'identified', identity, attempts: 0, ...extra })
    } catch (e) {
      if (e.kind === 'busy' || e.kind === 'config') {
        if (step !== 'read' && ['pending', 'parsed'].includes(row.status)) await store.update(row, { attempts: row.attempts - 1 }) // 不是這份素材的問題，不算一次
        return e.kind === 'busy' ? { processed, stop: 'busy', wait_seconds: e.retryAfter ?? 20 } : { processed, stop: 'config', message: e.message }
      }
      log('material-import', step, waiting.id, e.kind ?? e) // 只記編號與原因，不記內容
      if (row?.attempts >= MAX_TRIES) await store.update(row, { status: 'failed', error: GAVE_UP[step] })
    }
  }
  return { processed }
}

// 歸戶：全部讀完、認完才做，一次寫完；寫到一半失敗就全部不寫（設計 R-12）。
// 每次都把還沒定案的一起重算，所以補好別名後再跑一次就會自動歸戶。
// 既有案件還沒匯入就先不歸戶，素材留著；匯入後再跑一次就會接著做（INT-05、STG-05）
// INT-09：給了 ai 時，先照原規則比一次；自動歸到「原本就有的進行中案件」的素材，問 AI 是不是另一案，再重比一次。
export async function matchAll({ store, client, newId = () => crypto.randomUUID(), ai = null }) {
  for (let i = 0; i < 3; i++) {
    const state = await store.loadForMatch()
    const otherCase = ai ? await askOtherCase({ store, ai, client, state, first: planMatches({ ...state, client, newId }) }) : new Map()
    const plan = planMatches({ ...state, client, newId, otherCase })
    if (!plan.materials.length && !plan.notes.length) return {}
    if (client.awaitingLegacy) return { stop: 'legacy', message: '素材都讀好了，但這家公司的既有案件還沒匯入，先不歸戶' }
    // 讀完到寫入之間，如果業務剛好開了新案或指定了歸戶，資料庫會拒絕，重讀再比對
    if (await store.saveMatch(plan, state.cases.length)) return {}
  }
  throw new Error('歸戶時一直有人同時在改案件')
}

// INT-09：回傳「素材 id|案件 id」→ AI 判定的原句。只問自動歸到原本就有、進行中、而且已經有素材可比的案件。
// AI 出任何錯都當成沒標（照原規則歸戶，不卡流程，設計 R-8）；同樣的兩份文字走 AI 快取，結果一樣（NFR-01）。
async function askOtherCase({ store, ai, client, state, first }) {
  const found = new Map()
  const existing = new Map(state.cases.filter((c) => !['已成交', '未成交結案'].includes(c.status)).map((c) => [c.id, c]))
  const byId = new Map(state.materials.map((m) => [m.id, m]))
  const pairs = first.materials.filter((r) => r.status === 'done' && r.assign_status === 'auto' && existing.has(r.case_id) && byId.has(r.id))
  if (!pairs.length || !store.caseReferences) return found
  const refs = await store.caseReferences([...new Set(pairs.map((r) => r.case_id))])
  for (const r of pairs) {
    const caseText = refs.get(r.case_id)
    if (!caseText) continue
    const newText = materialText(byId.get(r.id))
    const { prompt, text } = otherCaseQuestion({ caseText, newText })
    try {
      const { output } = await ai.askJson({ clientCode: client.code, task: OTHER_TASK, promptVersion: OTHER_VERSION, prompt, schema: OTHER_SCHEMA, text })
      const f = otherCaseFinding(output, caseText, newText)
      if (f) found.set(`${r.id}|${r.case_id}`, f)
    } catch {
      // 不標，照原規則歸戶
    }
  }
  return found
}

