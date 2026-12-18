// TECH-02、TECH-03：W09 主管週報與每天排程的後端入口。
// 登入者（業務主管、總經理、業務）用登入權杖；排程用標頭 x-cron-secret（密鑰只放函式密鑰設定與 Vault，不進 repo）。
// 管理金鑰只留在 Edge Function。週報信只經過唯一寄信出口（NFR-04、DEMO-01）。
import { sendMail } from '../_shared/mail/index.js'
import { createReportData } from './data.js'
import { handleReport } from './handlers.js'

const db = createReportData({
  url: Deno.env.get('SUPABASE_URL') ?? '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
})
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (status: number, body: unknown) => Response.json(body, { status, headers: cors })

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (request.method !== 'POST') return reply(405, { ok: false, error: '請用 POST 呼叫週報服務' })
  let args
  try {
    args = await request.json()
  } catch {
    return reply(400, { ok: false, error: '請提供 JSON 格式的週報資料' })
  }
  // 去掉開頭的 "Bearer " 再傳（寄信出口要求，docs/寄信出口.md）
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? ''
  const cronSecret = request.headers.get('x-cron-secret') ?? undefined
  const { status, body } = await handleReport(db, { token, cronSecret }, args, {
    mail: { sendMail },
    expectedCronSecret: () => Deno.env.get('CRON_SECRET'),
  })
  return reply(status, body)
})
