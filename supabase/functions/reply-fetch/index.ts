// 後端函式 reply-fetch：收客戶回信並回填需求單（步驟 9；EXT-01、INT-10、FUP-07、TECH-02、TECH-03、PERM-02）
//
// 呼叫方式（前端 supabase.functions.invoke）：POST，內容 { action: 'fetch', client_code }，業務或業務主管的登入權杖
//   回 { ok, applied, needs_confirm, skipped, failed, waiting, remaining, fetched_at, stop? }
// 排程（pg_cron）：標頭 x-action: scheduled、x-cron-secret；逐家收，距上次不到設定間隔就跳過
// 流程在 handlers.js。讀信只經過寄信出口的 readInbox（SYS-INV-1）。
import { FALLBACK_MODEL, geminiProvider } from '../_shared/ai/gemini.js'
import { readInbox } from '../_shared/mail/index.js'
import { createRequirementData } from '../requirement/data.js'
import { buildCaseAsSystem } from '../requirement/handlers.js'
import { createReplyData } from './data.js'
import { handleFetch, handleScheduled } from './handlers.js'
import { createSentMail } from './sent-mail.js'

const options = {
  url: Deno.env.get('SUPABASE_URL') ?? '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
}
const apiKey = Deno.env.get('GEMINI_API_KEY') ?? '' // 只在 Supabase 密鑰（TECH-03）
const provider = geminiProvider({ apiKey })
const fallback = geminiProvider({ apiKey, model: FALLBACK_MODEL })
const requirement = createRequirementData(options)
const deps = {
  db: { ...createReplyData(options), sentMail: createSentMail(options), aiCache: requirement.aiCache },
  inbox: readInbox,
  provider,
  build: (caseRow: { id: string; client_code: string }) => buildCaseAsSystem({ db: requirement, provider, fallback }, caseRow),
  now: Date.now, // 只用來算時限與收信間隔，不影響業務日期（CORE-05）
  log: console.log,
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-action, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (status: number, body: unknown) => Response.json(body, { status, headers: CORS })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return reply(405, { ok: false, error: '請用 POST 呼叫' })
  if (req.headers.get('x-action') === 'scheduled') {
    const result = await handleScheduled(deps, req.headers.get('x-cron-secret') ?? '', Deno.env.get('CRON_SECRET') ?? '')
    return reply(result.status, result.body)
  }
  const token = req.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? ''
  const args = await req.json().catch(() => null)
  const result = await handleFetch(deps, token, args)
  return reply(result.status, result.body)
})
