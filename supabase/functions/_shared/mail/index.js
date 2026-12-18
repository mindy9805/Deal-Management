// 唯一寄信出口：其他後端函式只能引用這個檔案（NFR-04、TECH-02；用法見 docs/寄信出口.md）
// 收件人、副本、附件都由這裡查，呼叫的人不能傳；所有信只寄到測試信箱（DEMO-01）。
import { createStore } from './data.js'
import { createGmail } from './gmail.js'
import { createMailer } from './mailer.js'

const env = (name) => globalThis.Deno?.env.get(name) ?? '' // 金鑰只放 Supabase 密鑰設定（TECH-03）
const call = (...args) => fetch(...args)

const gmail = createGmail({ fetch: call, env })

export const { previewMail, sendMail } = createMailer({
  store: createStore({ fetch: call, url: env('SUPABASE_URL'), anonKey: env('SUPABASE_ANON_KEY'), serviceKey: env('SUPABASE_SERVICE_ROLE_KEY') }),
  gmail,
  cronSecret: () => env('CRON_SECRET'),
})

// EXT-01：讀寄信帳號的回信，只給 reply-fetch 用（tests/mail-outlet.test.js 會擋其他引用）。只讀不寫
export const readInbox = { thread: gmail.thread, search: gmail.search, raw: gmail.raw }
