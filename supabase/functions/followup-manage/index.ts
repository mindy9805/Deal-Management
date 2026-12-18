// TECH-02、TECH-03、NFR-04：前端透過登入權杖使用 W01/W05；只有共同出口會寄信。
import { previewMail, sendMail } from '../_shared/mail/index.js'
import { createFollowupData } from './data.js'
import { handleFollowup } from './handlers.js'

const db = createFollowupData({
  url: Deno.env.get('SUPABASE_URL') ?? '', anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
})
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return Response.json({ ok: false, error: '請用 POST 呼叫追問服務。' }, { status: 405, headers })
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
  if (!token) return Response.json({ ok: false, error: '請先登入。' }, { status: 401, headers })
  const args = await request.json().catch(() => null)
  const { status, body } = await handleFollowup(db, token, args, { previewMail, sendMail })
  return Response.json(body, { status, headers })
})
