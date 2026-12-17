// TECH-02、TECH-03：W07 報價單的後端入口。用登入權杖驗證，管理金鑰只留在 Edge Function。
// view、submit、prepare、send 用 JSON；save_files 用 multipart/form-data（欄位 action、case_no、quote_id，檔案 pdf、docx）。
// 報價信只經過唯一寄信出口（NFR-04、DEMO-01）：掃描用 previewMail、寄出用 sendMail。
import { previewMail, sendMail } from '../_shared/mail/index.js'
import { createQuoteData } from './data.js'
import { handleQuoteDoc } from './handlers.js'

const db = createQuoteData({
  url: Deno.env.get('SUPABASE_URL') ?? '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
})
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (status: number, body: unknown) => Response.json(body, { status, headers: cors })
const MAX_BODY = 7 * 1024 * 1024 // 兩個檔各 3MB 以內，加上表單欄位

async function readArgs(request: Request) {
  if (!(request.headers.get('Content-Type') ?? '').startsWith('multipart/form-data')) return await request.json()
  // 沒有 Content-Length（分段傳送）就不收，避免整包讀進記憶體後才發現太大（A-103 審查）
  const length = Number(request.headers.get('Content-Length') ?? NaN)
  if (!Number.isFinite(length) || length > MAX_BODY) throw new Error('too large')
  const form = await request.formData()
  const args: Record<string, unknown> = {}
  for (const key of ['action', 'case_no', 'quote_id']) {
    const value = form.get(key)
    if (typeof value === 'string') args[key] = value
  }
  for (const key of ['pdf', 'docx']) {
    const file = form.get(key)
    if (file instanceof File) args[key] = new Uint8Array(await file.arrayBuffer())
  }
  return args
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (request.method !== 'POST') return reply(405, { ok: false, error: '請用 POST 呼叫報價單服務' })
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? ''
  if (!token) return reply(401, { ok: false, error: '請先登入' })
  let args
  try {
    args = await readArgs(request)
  } catch {
    return reply(400, { ok: false, error: '請提供報價單資料（檔案不能超過 3MB）' })
  }
  const { status, body } = await handleQuoteDoc(db, token, args, { previewMail, sendMail })
  return reply(status, body)
})
