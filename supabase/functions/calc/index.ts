// TECH-02、TECH-03：W06 的後端入口。用登入權杖驗證，管理金鑰只留在 Edge Function。
import { createCalcData } from './data.js'
import { handleCalc } from './handlers.js'

const db = createCalcData({
  url: Deno.env.get('SUPABASE_URL') ?? '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
})
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const reply = (status: number, body: unknown) =>
  Response.json(body, { status, headers: cors })

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (request.method !== 'POST') return reply(405, { ok: false, error: '請用 POST 呼叫試算' })
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? ''
  if (!token) return reply(401, { ok: false, error: '請先登入' })
  let args
  try {
    args = await request.json()
  } catch {
    return reply(400, { ok: false, error: '請提供 JSON 格式的試算資料' })
  }
  const { status, body } = await handleCalc(db, token, args)
  return reply(status, body)
})
