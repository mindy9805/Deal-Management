// 列級權限自動檢查（里程碑 1-v；PERM-02、NFR-05、DEMO-02；設計 AC-3、AC-4）。
// 用展示帳號的登入權杖，輪流切換成每一個人，直接向資料庫查每一張表，數有沒有別家的資料。
// 本機驗收（step1.js）和正式網站（瀏覽器主控台）跑的是同一段程式。只回筆數，不回姓名、信箱或內容。
// 會做的改變只有切換身分：每切一次，異動紀錄多一筆（DEMO-02 規定要記）；最後切回原本的人。

// 每張有試用客戶欄的表（clients 用 code）。新增資料表忘了加進來，tests/security.test.js 會失敗
export const CLIENT_TABLES = [
  'clients', 'people', 'client_settings', 'approval_thresholds', 'company_aliases', 'holiday_confirmations',
  'client_holidays', 'industry_configs', 'material_batches', 'materials', 'cases', 'requirement_versions',
  'conflicts', 'followups', 'calc_results', 'quotes', 'approvals', 'audit_logs', 'mail_logs', 'inbound_mails',
  'ai_cache', 'weekly_reports',
]

export async function sweep({ url, key, token, tables }) {
  const call = async (path, body) => {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { ok: res.ok, data: await res.json().catch(() => null) }
  }
  const start = await call('rpc/whoami', {})
  const list = await call('rpc/list_switchable_people', {})
  if (!list.ok) throw new Error('拿不到身分清單：要用展示帳號登入（DEMO-02）')

  const companies = [...new Set(list.data.map((p) => p.client_code))]
  const result = { identities: list.data.length, companies: companies.length, tables: tables.length, queries: 0, problems: [], ownRows: {} }
  for (const person of list.data) {
    const own = person.client_code
    const who = `${own} ${person.system_role}`
    const now = await call('rpc/switch_identity', { p_person_id: person.id })
    if (!now.ok || now.data?.client?.code !== own || now.data?.role !== person.system_role) {
      result.problems.push(`${who}：切換身分沒有成功`)
      continue
    }
    const others = companies.filter((c) => c !== own).join(',')
    await Promise.all(tables.map(async (table) => {
      const col = table === 'clients' ? 'code' : 'client_code'
      // 一次不加條件、一次指定查別家（開發順序「直接查資料庫也拿不到」）
      const [all, direct] = await Promise.all([call(`${table}?select=${col}`), call(`${table}?select=${col}&${col}=in.(${others})`)])
      result.queries += 2
      if (!all.ok || !direct.ok) return result.problems.push(`${who}：${table} 查詢失敗`)
      const foreign = all.data.filter((r) => r[col] !== own).length
      if (foreign || direct.data.length) result.problems.push(`${who}：${table} 看得到別家資料 ${Math.max(foreign, direct.data.length)} 筆`)
      const rows = (result.ownRows[table] ??= {})
      rows[own] = Math.max(rows[own] ?? 0, all.data.length - foreign)
    }))
    // 展示帳號清單和身分紀錄，誰都不能直接讀
    for (const table of ['demo_accounts', 'demo_sessions']) {
      result.queries += 1
      if ((await call(`${table}?select=*`)).ok) result.problems.push(`${who}：${table} 可以直接讀`)
    }
  }
  if (start.data?.person) await call('rpc/switch_identity', { p_person_id: start.data.person.id })
  return result
}
