// 只有一個寄信出口的檢查（m-c，T-6；NFR-04、DEMO-01、TECH-03；設計 A-057 AC-12、INV-1）。執行：node --test
// 每次跑測試都掃整個 repo：有人在別的地方自己寄信、讀 Gmail 密鑰、寫寄信紀錄，或引用出口的內部檔案，就失敗。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const OUTLET = 'supabase/functions/_shared/mail/'
const READER = 'supabase/functions/reply-fetch/'

const FORBIDDEN = {
  '直接呼叫 Gmail': /gmail\.googleapis\.com|googleapis\.com\/(upload\/)?gmail|oauth2\.googleapis\.com/i,
  '讀 Gmail 密鑰': /GMAIL_[A-Z_]+/,
  '用其他寄信服務': /api\.resend\.com|api\.sendgrid\.com|api\.mailgun\.net|api\.postmarkapp\.com|api\.brevo\.com|email\.[a-z0-9-]+\.amazonaws\.com/i,
  '用寄信套件或 SMTP': /\b(nodemailer|denomailer|smtpjs|emailjs)\b|smtp\.[a-z0-9-]+\.[a-z]+|Deno\.connect/i,
  '用登入信的後台寄信': /inviteUserByEmail|\/auth\/v1\/(invite|magiclink|recover|otp)\b|auth\.admin\b/,
}
// 從後端寫寄信紀錄：只有出口能寫（migration 定義資料表，不算）
const WRITES_LOG = /(insert\s+into|update|delete\s+from)\s+(public\.)?mail_logs\b|from\(\s*['"`]mail_logs['"`]\s*\)\s*\.\s*(insert|update|upsert|delete)/i
const REST_LOG = /['"`/]mail_logs\b/

export function findBypass(files) {
  const found = []
  for (const { path, text } of files) {
    const isCode = /\.(jsx?|tsx?|mjs|cjs|sql|html|ya?ml)$/.test(path)
    const isTest = /\.test\.(js|sql)$/.test(path) || path.startsWith('tests/')
    if (!isCode || isTest || path.startsWith(OUTLET)) continue
    for (const [what, re] of Object.entries(FORBIDDEN)) if (re.test(text)) found.push(`${path}：${what}`)
    if (WRITES_LOG.test(text) || (path.startsWith('supabase/functions/') && REST_LOG.test(text) && /\b(POST|PATCH|PUT|DELETE)\b/.test(text))) found.push(`${path}：自己寫寄信紀錄`)
    for (const [, spec] of text.matchAll(/(?:from|import)\s*\(?\s*['"`]([^'"`]+)['"`]/g)) {
      const target = spec.startsWith('.') ? posix.join(posix.dirname(path), spec) : spec
      if (target.includes('_shared/mail/') && !target.endsWith('_shared/mail/index.js')) found.push(`${path}：引用寄信出口的內部檔案`)
    }
    // EXT-01：讀得到整個信箱的入口只給收回信的函式用
    if (!path.startsWith(READER) && /\breadInbox\b/.test(text)) found.push(`${path}：引用讀信入口`)
  }
  return found
}

test('repo 裡只有寄信出口會寄信（AC-12、INV-1）', () => {
  const list = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root }).toString('utf8').split('\0').filter((f) => f && existsSync(root + f))
  const files = list.map((path) => ({ path, text: readFileSync(root + path, 'utf8') }))
  assert.ok(files.some((f) => f.path === `${OUTLET}index.js`), '掃不到寄信出口，檢查方式可能壞了')
  assert.deepEqual(findBypass(files), [], '寄信一律呼叫 supabase/functions/_shared/mail/index.js 的 sendMail()，見 docs/寄信出口.md')
})

test('出口裡只有 gmail.js 碰 Gmail，只有 data.js 寫寄信紀錄；對外只有寄信兩個函式和讀信入口（INV-1、INV-6、EXT-01）', async () => {
  for (const f of ['index.js', 'mailer.js', 'checks.js', 'message.js', 'data.js']) assert.doesNotMatch(readFileSync(root + OUTLET + f, 'utf8'), /googleapis|GMAIL_/, f)
  for (const f of ['index.js', 'mailer.js', 'checks.js', 'message.js', 'gmail.js']) assert.doesNotMatch(readFileSync(root + OUTLET + f, 'utf8'), /rest\/v1|['"`]mail_logs/, f)
  assert.deepEqual(Object.keys(await import(`../${OUTLET}index.js`)).sort(), ['previewMail', 'readInbox', 'sendMail'])
})

test('故意繞過的寫法都抓得到（AC-12）', () => {
  const fn = 'supabase/functions/quote-send/index.ts'
  const bad = {
    Gmail網址: "await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send')",
    換權杖: "fetch('https://oauth2.googleapis.com/token')",
    密鑰: "Deno.env.get('GMAIL_REFRESH_TOKEN')",
    別的服務: "fetch('https://api.resend.com/emails')",
    套件: "import nodemailer from 'npm:nodemailer'",
    直接連線: "await Deno.connect({ hostname, port: 587 })",
    登入信: 'supabase.auth.admin.inviteUserByEmail(x)',
    內部檔案: "import { createGmail } from '../_shared/mail/gmail.js'",
    動態引用: "const m = await import('../_shared/mail/mailer.js')",
    寫紀錄: "supabase.from('mail_logs').insert({ status: 'sent' })",
    用網址寫紀錄: "fetch(`${url}/rest/v1/mail_logs`, { method: 'POST' })",
    讀信: "import { readInbox } from '../_shared/mail/index.js'",
  }
  for (const [why, text] of Object.entries(bad)) assert.equal(findBypass([{ path: fn, text }]).length >= 1, true, why)
  assert.equal(findBypass([{ path: 'src/pages/W05FollowupsPage.jsx', text: "fetch('https://gmail.googleapis.com/x')" }]).length, 1)
  assert.equal(findBypass([{ path: 'supabase/migrations/2.sql', text: "select net.http_post('https://api.resend.com/emails')" }]).length, 1)
  assert.equal(findBypass([{ path: 'supabase/migrations/2.sql', text: "insert into public.mail_logs (kind) values ('quote')" }]).length, 1)

  const good = "import { sendMail } from '../_shared/mail/index.js'\nconst r = await rest('mail_logs?select=status', { token })\nawait sendMail({})"
  assert.deepEqual(findBypass([{ path: fn, text: good }]), [], '正常的用法不會被擋')
  assert.deepEqual(findBypass([{ path: 'supabase/functions/reply-fetch/index.ts', text: "import { readInbox } from '../_shared/mail/index.js'" }]), [], '收回信的函式可以讀')
})

// 畫面上會顯示的訊息：業務看不懂規則編號，也不該被叫去找某個人（A-062 Q-062-2）。編號寫在程式註解與紀錄裡
export function findBadMessages(files) {
  const found = []
  for (const { path, text } of files) {
    text.split('\n').forEach((line, i) => {
      const code = line.split(/\s\/\/\s/)[0] // 行尾的註解不算
      if (!/message|add\(|MailError\(/.test(code)) return
      if (/[（(][A-Z]+-\d+/.test(code) || /Mindy/.test(code)) found.push(`${path}:${i + 1}`)
    })
  }
  return found
}

test('寄信出口回給畫面的訊息沒有規則編號，也沒有「Mindy」', () => {
  const files = ['checks.js', 'mailer.js', 'gmail.js', 'message.js', 'data.js'].map((f) => ({ path: OUTLET + f, text: readFileSync(root + OUTLET + f, 'utf8') }))
  assert.deepEqual(findBadMessages(files), [])
})

test('訊息檢查抓得到規則編號和人名', () => {
  const bad = (text) => findBadMessages([{ path: 'x.js', text }]).length
  assert.equal(bad("add('a', '不能寄（SEC-04）')"), 1)
  assert.equal(bad("add('a', '請找 Mindy')"), 1)
  assert.equal(bad("add('a', '請聯絡系統管理員') // 規則 SEC-04（INV-6）"), 0)
})
