// 後端函式 mail-test：部署後寄一封固定內容的測試信，確認 Gmail 真的寄得出去（m-c，T-7；設計 Q-057-3）
// 規則：NFR-04、DEMO-01、PERM-03。只有業務主管能按；信只會寄到測試信箱；內容寫死，不收任何輸入。
// 步驟 4 第一封追問信寄成後就刪掉：repo 的資料夾和雲端的函式都要刪（L-4）。
import { sendMail } from '../_shared/mail/index.js'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
  if (req.method !== 'POST') return reply(405, { error: '只接受 POST' })

  const result = await sendMail({
    kind: 'test',
    token: (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, ''),
    subject: '寄信出口測試',
    text: '您好：\n這是業務案件管理系統的測試信，用來確認寄信功能正常。\n看到這封信，而且上面三行寫著原收件人和原副本，就代表成功。\n不用回覆。',
  })
  return reply(result.ok ? 200 : result.code === 'not_allowed' ? 403 : 400, result)
})
