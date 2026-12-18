// 素材匯入：讀寫資料庫與素材儲存區（INT-11、TECH-03、PERM-02、NFR-05）。
// 用 fetch 呼叫，不加套件（和 config-import 一樣）。身分用登入者的權杖確認過，才用管理金鑰讀寫；
// 管理金鑰不受列級權限限制，所以這裡每一個讀寫都帶 client_code，公司只從身分來。
import { materialText } from './other-case.js'
const enc = encodeURIComponent
const LEASE_SECONDS = 170 // 比後端函式最長 150 秒多一點；當掉時過了就自動失效（設計 R-12）

export function createDb({ url, anonKey, serviceKey, fetch = globalThis.fetch }) {
  // 管理金鑰是舊式（JWT）才放 Authorization，新式只放 apikey
  const service = { apikey: serviceKey, ...(serviceKey.startsWith('eyJ') ? { Authorization: `Bearer ${serviceKey}` } : {}) }

  async function rest(path, { method = 'GET', body, prefer, headers = service } = {}) {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method, headers: { ...headers, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    // 錯誤只留狀態、表名、代碼：資料庫的說明可能夾帶素材內容，不能進紀錄
    if (!res.ok) throw new Error(`資料庫 ${res.status} ${path.split('?')[0]} ${text.match(/"code":\s*"(\w+)"/)?.[1] ?? ''}`)
    return text ? JSON.parse(text) : null
  }

  return {
    // 目前是誰（展示帳號＝頁首切換的身分，DEMO-02）
    whoami: (token) => rest('rpc/whoami', { method: 'POST', body: {}, headers: { apikey: anonKey, Authorization: `Bearer ${token}` } }).catch(() => null),

    // 排程逐家處理要用的公司清單（e-4b；INT-11）。只列代碼；之後每個讀寫都經過 forClient(code)
    listClients: async () => (await rest('clients?select=code&order=code')).map((r) => r.code),

    // 以下都只碰這一家
    forClient(code) {
      const mine = `client_code=eq.${enc(code)}`
      const one = (rows) => rows?.[0] ?? null
      const get = async (filter) => one(await rest(`materials?select=*&${mine}&${filter}`))
      const object = (path, init) => fetch(`${url}/storage/v1/object/materials/${path}`, init)
      // 還要後端做的：沒讀完、沒認完，或還沒做可疑檢查的客戶來信（步驟 8 R-1；前端 view-core.js 的 isUnfinished 同一套）
      const todo = `or=(status.in.(pending,parsed),and(kind.eq.email,screened_at.is.null,status.in.(identified,done)),and(kind.eq.email,screened_at.is.null,status.eq.skipped,skip_reason.eq.auto_reply))&storage_path=not.is.null`

      const store = {
        findBySha: (sha) => get(`sha256=eq.${sha}`),
        get: (id) => get(`id=eq.${enc(id)}`),
        // 同公司、同指紋已經有了就不新增，回 null（INT-11）
        insert: async (row) => one(await rest('materials?on_conflict=client_code,sha256', { method: 'POST', body: { ...row, client_code: code }, prefer: 'resolution=ignore-duplicates,return=representation' })),
        // 狀態和讀出來時不一樣就不改，回 null：兩邊同時處理時後到的不會蓋掉先到的
        update: async (row, patch) => one(await rest(`materials?${mine}&id=eq.${row.id}&status=eq.${row.status}`, { method: 'PATCH', body: patch, prefer: 'return=representation' })),
        waiting: (limit) => rest(`materials?select=*&${mine}&${todo}&order=created_at,id&limit=${limit}`),
        // 歸戶要看的資料（INT-02～INT-05）：還沒定案的素材、還沒記到備註的自動回覆、案件、別名；
        // 再加上已經定案、指紋相同的信，後來才上傳的才認得出是重複
        async loadForMatch() {
          const columns = 'id,kind,file_name,material_date,material_time,status,skip_reason,assign_status,content,identity,dedupe_key,suspicious,contact_change,screened_at'
          const [identified, replies, cases, aliases, swaps] = await Promise.all([
            rest(`materials?select=${columns}&${mine}&status=eq.identified`),
            rest(`materials?select=${columns}&${mine}&status=eq.skipped&skip_reason=eq.auto_reply&case_id=is.null`),
            rest(`cases?select=id,customer_name,contact_name,contact_email,status&${mine}`),
            rest(`company_aliases?select=canonical_name,alias&${mine}`),
            // 換窗口信提到、還沒查證成立的信箱（SEC-03）
            rest(`materials?select=contact_change&${mine}&contact_change=not.is.null&or=(contact_decision.is.null,contact_decision.eq.kept)`),
          ])
          // 還沒做可疑檢查的來信先不歸戶（步驟 8 R-1）
          const waiting = identified.filter((m) => m.kind !== 'email' || m.screened_at)
          const materials = [...waiting, ...replies]
          const keys = [...new Set(materials.map((m) => m.dedupe_key).filter(Boolean))]
          const ids = new Set(materials.map((m) => m.id))
          const same = keys.length ? await rest(`materials?select=id,dedupe_key&${mine}&status=in.(done,skipped)&duplicate_of=is.null&dedupe_key=in.(${keys.join(',')})`) : []
          return { materials, settled: same.filter((m) => !ids.has(m.id)), cases, aliases, blockedEmails: swaps.flatMap((s) => s.contact_change.emails ?? []) }
        },
        // INT-09：每個案件最早歸進去的那份素材，給 AI 比「是不是另一案」。只讀這一家（PERM-02）
        async caseReferences(caseIds) {
          if (!caseIds.length) return new Map()
          const rows = await rest(`materials?select=case_id,kind,content,material_date,material_time,file_name&${mine}&status=eq.done&case_id=in.(${caseIds.map(enc).join(',')})&order=material_date.asc.nullslast,material_time.asc.nullsfirst,file_name.asc`)
          const refs = new Map()
          for (const m of rows) if (!refs.has(m.case_id)) refs.set(m.case_id, materialText(m))
          return refs
        },
        // 一個交易寫完；回 false 代表讀完之後案件或素材被別人改過，要重讀
        saveMatch: (plan, seenCases) => rest('rpc/save_intake_matches', { method: 'POST', body: { p_client_code: code, p_seen_cases: seenCases, p_plan: plan } }),
        async putFile(path, bytes) {
          const res = await object(path, { method: 'POST', headers: { ...service, 'x-upsert': 'true', 'Content-Type': 'application/octet-stream' }, body: bytes })
          if (!res.ok) throw new Error(`儲存區 ${res.status}`)
        },
        async readFile(path) {
          const res = await object(path, { headers: service })
          if (!res.ok) throw new Error(`儲存區 ${res.status}`)
          return new Uint8Array(await res.arrayBuffer())
        },
      }

      // AI 快取（TECH-03）
      const cache = {
        get: async (k) => one(await rest(`ai_cache?select=output&${mine}&task=eq.${enc(k.task)}&model=eq.${enc(k.model)}&input_sha256=eq.${k.input_sha256}`))?.output ?? null,
        put: (k, output) => rest('ai_cache?on_conflict=client_code,task,model,input_sha256', { method: 'POST', body: { ...k, client_code: code, output }, prefer: 'resolution=ignore-duplicates,return=minimal' }),
      }

      return {
        store,
        cache,
        startBatch: async (personId, total) => one(await rest('material_batches', { method: 'POST', body: { client_code: code, uploaded_by_person_id: personId, total }, prefer: 'return=representation' })).id,
        hasBatch: async (id) => (await rest(`material_batches?select=id&${mine}&id=eq.${enc(id)}`)).length === 1,
        remaining: async () => (await rest(`materials?select=id&${mine}&${todo}`)).length,

        // 讀檔、認人與歸戶要用的公司資料：網域、同事姓名（歸戶只看在職的，INT-06）、基準日（CORE-05，從設定資料表讀，不寫死）
        async profile() {
          const [clients, people, settings, legacy] = await Promise.all([rest(`clients?select=code,name,domain,has_legacy_cases&code=eq.${enc(code)}`), rest(`people?select=name,active&${mine}`), rest('system_settings?select=base_date&id=eq.1'), rest(`cases?select=id&${mine}&is_imported=is.true&limit=1`)])
          // awaitingLegacy：既有案件還沒匯入，先不能歸戶（INT-05）
          return { ...clients[0], awaitingLegacy: clients[0].has_legacy_cases && !legacy.length, staff: people.map((p) => p.name), activeStaff: people.filter((p) => p.active).map((p) => p.name), baseDate: settings[0].base_date }
        },

        // 同一家同時只有一個在處理：拿到回代號，有人在處理回 null
        async lock() {
          const id = crypto.randomUUID()
          const until = new Date(Date.now() + LEASE_SECONDS * 1000).toISOString()
          const free = `or=(intake_lease_until.is.null,intake_lease_until.lt.${enc(new Date().toISOString())})`
          return (await rest(`clients?code=eq.${enc(code)}&${free}`, { method: 'PATCH', body: { intake_lease_id: id, intake_lease_until: until }, prefer: 'return=representation' })).length ? id : null
        },
        unlock: (id) => rest(`clients?code=eq.${enc(code)}&intake_lease_id=eq.${id}`, { method: 'PATCH', body: { intake_lease_id: null, intake_lease_until: null }, prefer: 'return=minimal' }),

        // 更新批次的份數與進度；closing 是剛上傳完的那一批，全部重複（0 份）也要結束
        async settleBatches(closing) {
          const open = (await rest(`material_batches?select=id&${mine}&status=eq.processing&order=created_at.desc&limit=20`)).map((b) => b.id)
          for (const id of new Set(closing ? [closing, ...open] : open)) {
            const rows = await rest(`materials?select=status&${mine}&batch_id=eq.${enc(id)}`)
            if (!rows.length && id !== closing) continue
            const done = rows.filter((r) => !['pending', 'parsed'].includes(r.status)).length
            await rest(`material_batches?${mine}&id=eq.${enc(id)}`, { method: 'PATCH', body: { total: rows.length, done, status: done === rows.length ? 'done' : 'processing' }, prefer: 'return=minimal' })
          }
        },
      }
    },
  }
}
