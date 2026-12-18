// TECH-02、TECH-03：W04 的後端入口。用登入權杖驗證，管理金鑰與 AI 金鑰只留在 Edge Function。
// 呼叫方式（前端 supabase.functions.invoke）：POST，內容 { action, case_no, … }
//   build：{ action: 'build', case_no }                                  整理需求單（讀素材 → AI 抄句子 → 規則換算判定 → 存新版本）
//   save ：{ action: 'save', case_no, version_no, changes: [{ field_code, value_text }] }   業務改幾個欄位後存新版本
// 確認需求單與問能不能試算，前端直接呼叫資料庫函式 confirm_requirement、calc_ready（登入權杖）。
import { FALLBACK_MODEL, geminiProvider } from '../_shared/ai/gemini.js'
import { createRequirementData } from './data.js'
import { handleRequirement } from './handlers.js'

const db = createRequirementData({
  url: Deno.env.get('SUPABASE_URL') ?? '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
})
const apiKey = Deno.env.get('GEMINI_API_KEY') ?? '' // 只在 Supabase 密鑰（TECH-03）
const provider = geminiProvider({ apiKey })
const fallback = geminiProvider({ apiKey, model: FALLBACK_MODEL })
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const reply = (status: number, body: unknown) => Response.json(body, { status, headers: cors })

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (request.method !== 'POST') return reply(405, { ok: false, error: '請用 POST 呼叫' })
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? ''
  if (!token) return reply(401, { ok: false, error: '請先登入' })
  let args
  try {
    args = await request.json()
  } catch {
    return reply(400, { ok: false, error: '請提供 JSON 格式的資料' })
  }
  const { status, body } = await handleRequirement({ db, provider, fallback }, token, args)
  return reply(status, body)
})
