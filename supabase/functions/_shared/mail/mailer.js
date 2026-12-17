// 唯一寄信出口：整個流程（m-b，T-5）。其他程式請用 index.js，這個檔案只有它和測試能引用。
// 規則：NFR-04、DEMO-01、FUP-02、FUP-08、PERM-02、PERM-03、FLOW-03、CORE-05；設計 A-057「處理順序」
import { CASE_KINDS, checkInput, checkMail } from './checks.js'
import { buildMessage, onlyTo, recipientsFor, recipientsOf, testModeText } from './message.js'

const DENIED = { code: 'not_allowed', message: '找不到這筆資料，或你沒有權限寄這封信' }
const DB_DOWN = { code: 'log_failed', message: '資料庫讀不到或寫不進去，所以信沒有寄出，請稍後再按' }

async function same(a, b) { // 比對密鑰：先各自取雜湊值再比，不洩漏猜對了幾個字
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
  const [x, y] = await Promise.all([hash(a), hash(b)])
  return x.reduce((diff, v, i) => diff | (v ^ y[i]), 0) === 0
}

// store：讀寫資料庫（data.js）；gmail：寄出（gmail.js）；cronSecret()：排程密鑰；build：組信，測試用它放進壞掉的信
export function createMailer({ store, gmail, cronSecret, build = buildMessage }) {
  // 第 2 步：先確認權限，再讀其他資料（R-9）。沒過回 null，什麼都不說
  async function authorize(mail) {
    const { kind, refId } = mail
    if (mail.cronSecret !== undefined) { // 排程只能寄週報；沒設定密鑰就一律不能
      const secret = cronSecret()
      const ok = kind === 'weekly_report' && secret && typeof mail.cronSecret === 'string' && await same(mail.cronSecret, secret)
      const ref = ok ? await store.refForSystem(refId) : null
      return ref && { system: true, personId: null, ref, clientCode: ref.client_code }
    }
    if (typeof mail.token !== 'string' || !mail.token) return null
    const who = await store.whoami(mail.token)
    if (!who) return null
    const base = { system: false, personId: who.personId, clientCode: who.clientCode }
    if (kind === 'test') return who.role === 'manager' ? { ...base, ref: null } : null
    const ref = await store.refForUser(mail.token, kind, refId) // 別家的列級權限就讀不到（PERM-02）
    if (!ref) return null
    const allowed = CASE_KINDS.includes(kind) ? await store.isOwner(mail.token, ref.case_id) : who.role === 'manager'
    return allowed ? { ...base, ref } : null
  }

  async function prepare(mail, preview) {
    const input = checkInput(mail)
    if (!input.ok) return { stop: { code: 'bad_input', message: input.message } }
    const auth = await authorize(mail)
    if (!auth) return { stop: DENIED }
    const data = { ...await store.load(mail.kind, auth, preview), ...auth, preview }
    return { auth, data, problems: checkMail(mail, data), original: recipientsFor(mail.kind, data) }
  }

  const text = (problems) => problems.map((p) => p.message).join('；')

  async function previewMail(mail) {
    const p = await prepare(mail, true).catch(dbDown)
    if (p.stop) return { ok: false, ...p.stop }
    return {
      ok: p.problems.length === 0,
      ...(p.problems.length ? { code: p.problems[0].code, message: text(p.problems) } : {}),
      to: p.original.to, cc: p.original.cc, ...testModeText(mail, p.original), sentOn: p.data.settings?.base_date ?? null, problems: p.problems,
    }
  }

  async function sendMail(mail) {
    const p = await prepare(mail, false).catch(dbDown)
    if (p.stop === DENIED) return { ok: false, ...DENIED } // 沒有權限：只有代碼和固定訊息（INV-7）
    if (p.stop) return { ok: false, ...p.stop, problems: [p.stop], unknown: false, mailLogId: null, sentOn: null }
    const { auth, data, original } = p
    const fail = (problems, more) => ({ ok: false, code: problems[0].code, message: text(problems), problems, unknown: false, mailLogId: null, sentOn: null, ...more })
    const already = (log, problems) => fail(problems, { mailLogId: log?.id ?? null, sentOn: log?.sent_on ?? data.ref?.sent_on ?? null, unknown: problems[0].code === 'send_unknown' })

    const log = {
      client_code: auth.clientCode, case_id: data.ref?.case_id ?? null, ref_id: mail.refId ?? null, kind: mail.kind, subject: `[測試] ${mail.subject}`,
      original_to: original.to.map((r) => r.email), original_cc: original.cc.map((r) => r.email), sent_by_person_id: auth.personId,
    }
    // 沒有寄出的也留紀錄（R-6）；留不下來不影響結果，反正信沒有寄
    const reject = async (problems) => {
      const saved = await store.insertLog({ ...log, status: 'failed', actual_to: [], actual_cc: [], error_code: problems[0].code, error: text(problems) }).catch(() => null)
      return fail(problems, { mailLogId: saved?.id ?? null })
    }

    if (p.problems.length) {
      if (['already_sent', 'send_unknown'].includes(p.problems[0].code)) return already(data.log, p.problems)
      if (p.problems[0].code === 'bad_input') return fail(p.problems)
      return reject(p.problems)
    }

    const box = data.settings.test_mailbox
    const { raw } = build(mail, original, box, mail.kind === 'quote' ? { fileName: `${data.ref.quote_no}.pdf`, bytes: data.attachment.bytes } : null)
    if (!onlyTo(raw, box)) return reject([{ code: 'recipient_blocked', message: '最後檢查發現收件人不是測試信箱，所以沒有寄，請找 Mindy（DEMO-01）' }])

    // 先記「寄送中」再寄：連按兩次或排程重跑，資料庫只讓一個過（INV-5）
    const actual = recipientsOf(raw)
    let row
    try {
      row = await store.insertLog({ ...log, status: 'sending', actual_to: actual.to, actual_cc: actual.cc, sent_on: data.settings.base_date })
    } catch (e) {
      if (!e.duplicate) return fail([DB_DOWN])
      const now = await store.findLog(mail.refId).catch(() => null)
      return already(now, checkMail(mail, { ...data, system: true, log: now ?? { status: 'sending' } }))
    }

    let sent
    try {
      sent = await gmail.send(raw)
    } catch (e) {
      const error = e.code ? e : { code: 'send_unknown', message: '程式中斷，不確定信有沒有寄出。先不要再寄，請 Mindy 查寄件備份', unknown: true }
      // 不確定的維持「寄送中」，不能當成失敗（PAIN-07）
      const patch = { error_code: error.code, error: error.message, ...(error.unknown ? {} : { status: 'failed', sent_on: null }) }
      await save(row.id, patch)
      return fail([{ code: error.code, message: error.message }], { mailLogId: row.id, unknown: !!error.unknown })
    }
    const done = await save(row.id, { status: 'sent', gmail_message_id: sent.id, gmail_thread_id: sent.threadId, sent_at: new Date().toISOString() })
    if (!done) console.error('mail: sent but log not updated', row.id, sent.id) // 停在「寄送中」，靠這行查（設計「寄信紀錄的狀態」）
    return { ok: true, mailLogId: row.id, gmailMessageId: sent.id, gmailThreadId: sent.threadId, sentOn: data.settings.base_date }
  }

  // 重試的是寫紀錄，不是寄信
  async function save(id, patch) {
    for (let i = 0; i < 3; i++) if (await store.updateLog(id, patch).then(() => true, () => false)) return true
    return false
  }

  function dbDown(e) {
    console.error('mail: database error', e?.message)
    return { stop: DB_DOWN }
  }

  return { previewMail, sendMail }
}
