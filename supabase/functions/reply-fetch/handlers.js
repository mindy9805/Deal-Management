// 收客戶回信並回填需求單（步驟 9；EXT-01、INT-03、INT-10、FUP-07、SEC-01、SEC-03、PERM-02、NFR-01、TECH-03）。
// 流程：讀追問信的郵件串與主旨 → 跳過寄過、收過的 → 解信去引用 → 對回案件 → 查可疑 → 一次寫入 → 整理需求單。
// 兩個入口：handleFetch（W02 按鈕，只收自己公司）、handleScheduled（排程逐家收）。讀寫資料在 data.js。
import { createAi } from '../_shared/ai/index.js'
import { MAX_TRIES } from '../material-import/intake.js'
import { parseEmail } from '../material-import/email.js'
import { aiFindings, keywordFindings, SCREEN_SCHEMA, SCREEN_TASK, SCREEN_VERSION, screenQuestion, screenResult } from '../material-import/screen.js'
import { classify, findCase, isClosed, replyDate, spoofed, taipei } from './match.js'
import { dropEcho, stripQuoted } from './strip.js'

export const MAX_NEW = 3 // 一家一次最多處理幾封，超過的下次再收（TECH-03）
export const START_LIMIT_MS = 50_000 // 超過就不再開始下一封或下一案：最慢一次整理 90 秒，後端上限 150 秒（TECH-03）
const MAX_BYTES = 1024 * 1024
const OURS = '【測試信箱模式】' // 寄信出口在每封信開頭加的字（DEMO-01）
const FOLLOWUP_KINDS = ['followup', 'overdue']

const response = (status, body) => ({ status, body })
const problem = (status, error) => response(status, { ok: false, error })
const emptyCounts = () => ({ applied: 0, needs_confirm: 0, skipped: 0, failed: 0, waiting: 0, remaining: 0 })

async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

class Stop extends Error {} // AI 忙線或沒設定：這次先停，不是這封信的問題

// SEC-01（R-6）：和上傳的客戶來信同一套。回傳要存的欄位；null 代表這次沒完成，下次再查
async function screen({ content, client, ai, tries }) {
  const keyword = keywordFindings(content.subject, content.text)
  const done = (findings, error) => ({ ...screenResult(findings, content, client), screen_error: error })
  const only = () => done(keyword, 'AI 試了三次都沒有完成，只用關鍵字檢查')
  if (tries >= MAX_TRIES) return only()
  const { prompt, text } = screenQuestion(content)
  try {
    const { output } = await ai.askJson({ clientCode: client.code, task: SCREEN_TASK, promptVersion: SCREEN_VERSION, prompt, schema: SCREEN_SCHEMA, text })
    const found = aiFindings(output, text)
    return done([...keyword, ...found.filter((f) => !keyword.some((k) => k.type === f.type))], null)
  } catch (e) {
    if (e.kind === 'busy' || e.kind === 'config') throw new Stop(e.kind)
    return tries + 1 >= MAX_TRIES ? only() : null
  }
}

// 一封信：回傳 'saved' | 'needs_confirm' | 'skipped' | 'failed' | 'busy' | 'retry' | null（不是回信，不記）
async function takeMail({ deps, client, settings, index, followups, ref, known }) {
  const mail = await deps.inbox.raw(ref.id)
  const parsed = parseEmail(mail.bytes, { ownDomain: client.domain })
  const content = parsed.ok ? parsed.content : null
  const caseRow = findCase({ threadId: mail.threadId, subject: content?.subject }, index)
  if (!caseRow) return null
  if (content?.text?.startsWith(OURS)) return null

  const at = taipei(mail.receivedAt)
  // 寄件人看信封外層的人：解析器會把轉寄區塊裡的寄件人換上來，那不是寄這封信的人（SEC-03）
  const sender = content?.forwarded_by?.email ?? content?.from?.email ?? null
  const info = {
    gmail_message_id: ref.id, gmail_thread_id: mail.threadId, from_address: sender, subject: content?.subject ?? null,
    received_at: new Date(mail.receivedAt).toISOString(),
  }
  const save = async (status, reason, { material = null, replyOn = null, note = null, attempts } = {}) => {
    const result = await deps.db.saveReply({
      p_client_code: client.code, p_mail: { ...info, status, reason, ...(attempts === undefined ? {} : { attempts }) },
      p_case_id: caseRow.id, p_material: material, p_reply_on: replyOn, p_note: note,
    })
    return result.status
  }
  const grouped = (status) => (status === 'auto_reply' || status === 'ignored' ? 'skipped' : status)

  if (!parsed.ok) return grouped(await save('failed', `信件讀不進來：${parsed.error.message}`))
  if (mail.bytes.length > MAX_BYTES) return grouped(await save('failed', '信超過 1 MB，請到寄信帳號看信'))

  const sent = followups.filter((f) => f.case_id === caseRow.id).sort((a, b) => b.seq - a.seq)
  const letters = sent.map((f) => f.body?.text ?? '').join('\n')
  const body = parsed.noise === 'newsletter' ? '' : dropEcho(stripQuoted(content.text), letters)
  const verdict = classify({ caseRow, sender, body, noise: parsed.noise, testMailbox: settings.test_mailbox })
  if (verdict.status === 'auto_reply') {
    const [, month, day] = at.date.split('-').map(Number)
    const note = `【自動回覆 ${month}/${day}】${content.subject}\n${(body || content.text).slice(0, 500)}` // INT-03
    return grouped(await save(verdict.status, verdict.reason, { note }))
  }
  if (verdict.status !== 'saved') return grouped(await save(verdict.status, verdict.reason))
  if (content.forwarded_by) return grouped(await save('needs_confirm', '信裡轉寄了另一封信，請到寄信帳號看信'))
  if (spoofed(mail.bytes)) return grouped(await save('needs_confirm', '寄件人網域驗證沒通過，可能是冒用，請到寄信帳號看信'))

  // 回的是哪一輪就用哪一封追問信；不在郵件串裡就用最新一封（R-8、R-9）
  const followup = sent.find((f) => f.id === index.rounds.get(mail.threadId)) ?? sent[0]
  if (!followup) return 'busy' // 寄出紀錄還沒收尾：這次不收，下次再試（FUP-07）
  const clean = {
    text: body, from: content.from, subject: content.subject, sent_at: `${at.date} ${at.time}`,
    reply: { seq: followup.seq, subject: followup.subject ?? content.subject, body: followup.body?.text ?? '' },
  }
  const tries = known?.attempts ?? 0
  const ai = createAi({ cache: deps.db.aiCache(client.code), provider: deps.provider })
  const checked = await screen({ content: clean, client, ai, tries })
  if (!checked) return save('retry', '可疑內容檢查沒有完成，下次再試', { attempts: tries + 1 })

  const material = {
    file_name: `客戶回信 ${at.date} ${at.time} ${sender}「${String(content.subject ?? '').slice(0, 60)}」`,
    material_date: replyDate(at.date, followup.sent_on, settings.base_date), material_time: at.time,
    sha256: await sha256(mail.bytes), content: clean, identity: { email: sender },
    screened_at: new Date(deps.now()).toISOString(), ...checked,
  }
  return save('saved', null, { material, replyOn: material.material_date })
}

// 一家公司。run：{ startBy }，整趟共用
async function fetchCompany(deps, client, settings, run) {
  const counts = emptyCounts()
  let stop = null
  const sent = await deps.db.sentMail()
  const mine = sent.filter((m) => m.client_code === client.code && FOLLOWUP_KINDS.includes(m.kind) && m.case_id)
  const threaded = mine.filter((m) => m.gmail_thread_id)
  const ownIds = new Set(sent.map((m) => m.gmail_message_id).filter(Boolean))
  const threads = new Map(threaded.map((m) => [m.gmail_thread_id, m.case_id]))
  const rounds = new Map(threaded.map((m) => [m.gmail_thread_id, m.ref_id]))
  const otherThreads = new Set(sent.filter((m) => m.gmail_thread_id && !threads.has(m.gmail_thread_id)).map((m) => m.gmail_thread_id))
  const caseIds = [...new Set(mine.map((m) => m.case_id))]

  if (caseIds.length) {
    const [cases, followups] = await Promise.all([deps.db.cases(client.code, caseIds), deps.db.followups(client.code, caseIds)])
    const index = { threads, rounds, otherThreads, cases }

    // 候選信：郵件串裡的，加上主旨帶案件編號的（INT-10）。查信本身也算在時限裡（TECH-03）
    const found = new Map()
    const lookups = [
      ...[...threads.keys()].map((thread) => () => deps.inbox.thread(thread)),
      ...cases.map((c) => () => deps.inbox.search(`subject:"${c.case_no}"`)),
    ]
    for (const lookup of lookups) {
      if (deps.now() > run.startBy) {
        stop = 'time'
        break
      }
      for (const m of await lookup()) if (!found.has(m.id)) found.set(m.id, m)
    }
    // 別種信、別家公司的郵件串連原始信都不讀（PERM-02）
    const ids = [...found.values()].filter((m) => !ownIds.has(m.id) && !otherThreads.has(m.threadId)).map((m) => m.id)
    const known = new Map((ids.length ? await deps.db.known(ids) : []).map((r) => [r.gmail_message_id, r]))
    // 收過的不再處理（NFR-01）；新信排在重試中的前面，重試的不會擋住新的
    const queue = ids.filter((id) => !known.has(id) || known.get(id).status === 'retry').map((id) => found.get(id))
      .sort((a, b) => Number(known.has(a.id)) - Number(known.has(b.id)) || (a.receivedAt ?? Infinity) - (b.receivedAt ?? Infinity) || (a.id < b.id ? -1 : 1))

    let handled = 0
    for (const [i, ref] of queue.entries()) {
      if (handled >= MAX_NEW || deps.now() > run.startBy) {
        counts.remaining += queue.length - i
        break
      }
      let result
      try {
        result = await takeMail({ deps, client, settings, index, followups, ref, known: known.get(ref.id) })
      } catch (e) {
        if (e?.code === 'gmail_read') {
          deps.log?.(`reply-fetch｜公司 ${client.code}｜有一封讀不到，下次再試`)
          counts.remaining++
          continue // 一封讀不到不拖累其他封
        }
        if (!(e instanceof Stop)) throw e
        stop = e.message
        counts.remaining += queue.length - i
        break
      }
      if (result === null) continue
      if (result === 'busy') {
        counts.remaining++
        continue // 沒有記下任何東西，不佔這次的名額
      }
      handled++
      if (result === 'needs_confirm') counts.needs_confirm++
      else if (result === 'skipped') counts.skipped++
      else if (result === 'failed') counts.failed++
      else if (result === 'retry') counts.remaining++
    }
  }

  // 整理需求單：包含之前收下、還沒整理成功的（R-10、FUP-07）
  const pending = await deps.db.pendingBuilds(client.code)
  const byCase = new Map()
  for (const r of pending) byCase.set(r.case_id, [...(byCase.get(r.case_id) ?? []), r.id])
  const rows = byCase.size ? await deps.db.cases(client.code, [...byCase.keys()]) : []
  for (const caseRow of rows) {
    const mails = byCase.get(caseRow.id)
    if (isClosed(caseRow)) { // STG-02：收下之後才結案的，不再整理
      await deps.db.markClosed(client.code, mails)
      counts.skipped += mails.length
      continue
    }
    if (deps.now() > run.startBy) {
      counts.waiting += mails.length
      continue
    }
    const result = await deps.build(caseRow)
    if (result.status === 200) {
      await deps.db.markBuilt(client.code, mails)
      counts.applied += mails.length
    } else {
      await deps.db.noteFailure(client.code, mails, result.body.error)
      counts.waiting += mails.length
    }
  }

  // 信還沒看完就不算收過，排程下一輪接著收
  const fetchedAt = stop === 'time' ? null : new Date(deps.now()).toISOString()
  if (fetchedAt) await deps.db.touch(client.code, fetchedAt)
  deps.log?.(`reply-fetch｜公司 ${client.code}｜回填 ${counts.applied}、待看 ${counts.needs_confirm}、略過 ${counts.skipped}、失敗 ${counts.failed}、剩 ${counts.remaining}${stop ? `｜停止原因 ${stop}` : ''}`)
  return { ...counts, fetched_at: fetchedAt, ...(stop ? { stop } : {}) }
}

// 讀信或資料庫失敗時回給畫面的話；信件內容不進紀錄（TECH-03）
function failure(e, log) {
  log?.(`reply-fetch 失敗：${e?.message ?? e}`)
  if (e?.code === 'gmail_read_auth' || e?.code === 'gmail_read') return problem(502, e.message)
  return problem(500, '收取回信時出了問題，請稍後再試；已經收下的不會重複')
}

// W02「收取回信」。deps：{ db, inbox, provider, build(caseRow), now, log }
export async function handleFetch(deps, token, args) {
  if (!token) return problem(401, '請先登入')
  if (args?.action !== 'fetch') return problem(400, '不知道要做什麼')
  try {
    const who = await deps.db.whoami(token)
    if (!who?.person?.id || !who.client?.code) return problem(403, '請先登入或在頁首選身分')
    if (!['sales', 'manager'].includes(who.role)) return problem(403, '只有業務和業務主管能收取回信')
    if (args.client_code !== who.client.code) return problem(409, '目前的身分已經換成別家公司，請重新整理後再做一次') // PERM-02
    const client = (await deps.db.listClients()).find((c) => c.code === who.client.code)
    if (!client) return problem(404, '找不到這家公司')
    const settings = await deps.db.settings()
    const result = await fetchCompany(deps, client, settings, { startBy: deps.now() + START_LIMIT_MS })
    return response(200, { ok: true, ...result })
  } catch (e) {
    return failure(e, deps.log)
  }
}

// 密鑰比對：先各自取雜湊值再比，不洩漏猜對了幾個字
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))))
  return x.reduce((diff, v, i) => diff | (v ^ y[i]), 0) === 0
}

// 排程：逐家收，距上次還不到設定的間隔就跳過（EXT-01、PERM-02）
export async function handleScheduled(deps, secret, expected) {
  if (!expected || !secret || !(await same(secret, expected))) return problem(403, '沒有權限')
  try {
    const settings = await deps.db.settings()
    const interval = settings.reply_fetch_interval_minutes * 60_000
    const run = { startBy: deps.now() + START_LIMIT_MS }
    const results = []
    // 最久沒收的公司先收，時間不夠時不會一直輪不到同一家
    const oldest = (c) => (c.reply_fetched_at ? Date.parse(c.reply_fetched_at) : 0)
    for (const client of [...(await deps.db.listClients())].sort((a, b) => oldest(a) - oldest(b) || (a.code < b.code ? -1 : 1))) {
      if (client.reply_fetched_at && deps.now() - Date.parse(client.reply_fetched_at) < interval) {
        results.push({ client_code: client.code, skipped_company: 'interval' })
        continue
      }
      if (deps.now() > run.startBy) {
        results.push({ client_code: client.code, skipped_company: 'time' })
        continue
      }
      try {
        results.push({ client_code: client.code, ...(await fetchCompany(deps, client, settings, run)) })
      } catch (e) {
        const { body } = failure(e, deps.log) // 一家失敗不影響其他家
        results.push({ client_code: client.code, error: body.error })
      }
    }
    results.sort((a, b) => (a.client_code < b.client_code ? -1 : 1)) // 回報固定照公司代碼
    return response(200, { ok: true, results })
  } catch (e) {
    return failure(e, deps.log)
  }
}
