// FUP-05、TECH-03：日曆排程使用獨立的 Vault 密鑰；只有後端可寫官方日曆。
import { timingSafeEqual } from 'node:crypto'
import { importCalendar } from './calendar.js'

const text = new TextEncoder()
function authorized(request: Request) {
  const cronSecret = Deno.env.get('FOLLOWUP_CALENDAR_SECRET')
  if (!cronSecret) return false
  const expected = text.encode(cronSecret)
  const actual = text.encode(request.headers.get('x-cron-secret') ?? '')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return Response.json({ error: '請用 POST 匯入假日表' }, { status: 405 })
  if (!authorized(request)) return Response.json({ error: '沒有匯入假日表的權限' }, { status: 403 })
  const base = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!base || !key) return Response.json({ error: '假日表匯入服務尚未設定' }, { status: 503 })
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' }
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`
  const args = await request.json().catch(() => null)
  if (!args || typeof args !== 'object' || Array.isArray(args)) return Response.json({ error: '請提供匯入年份' }, { status: 400 })
  const year = Number(new Intl.DateTimeFormat('en', { timeZone: 'Asia/Taipei', year: 'numeric' }).format(new Date()))
  const years = args.year === undefined ? [year, year + 1] : [args.year]
  if (years.some((value) => !Number.isInteger(value) || value < 1912 || value > year + 1)) {
    return Response.json({ error: '匯入年份有誤' }, { status: 400 })
  }
  try {
    // 展示基準日所在年度也要涵蓋。單年管理呼叫可明確指定年份。
    if (args.year === undefined) {
      const settings = await fetch(new URL('/rest/v1/system_settings?id=eq.1&select=base_date', base), { headers })
      if (!settings.ok) throw new Error('讀不到系統基準日')
      const [row] = await settings.json()
      const demoYear = Number(row?.base_date?.slice(0, 4))
      if (demoYear >= 1912 && demoYear < year) years.unshift(demoYear)
    }
    const result = await importCalendar(years, {
      async upsert(rows) {
        const imported_at = new Date().toISOString()
        const response = await fetch(new URL('/rest/v1/rpc/import_followup_holidays', base), {
          method: 'POST', headers, body: JSON.stringify({ p_rows: rows, p_imported_at: imported_at }),
        })
        if (!response.ok) throw new Error('假日表存檔失敗')
      },
    })
    return Response.json({ ok: true, result })
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : '假日表匯入失敗' }, { status: 502 })
  }
})
