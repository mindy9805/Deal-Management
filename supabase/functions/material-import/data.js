// 素材匯入：讀寫資料庫與素材儲存區（INT-11、TECH-03、PERM-02、NFR-05）。
// 用 fetch 呼叫，不加套件（和 config-import 一樣）。身分用登入者的權杖確認過，才用管理金鑰讀寫；
// 管理金鑰不受列級權限限制，所以這裡每一個讀寫都帶 client_code，公司只從身分來。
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

    // 以下都只碰這一家
    forClient(code) {
      const mine = `client_code=eq.${enc(code)}`
      const one = (rows) => rows?.[0] ?? null
      const get = async (filter) => one(await rest(`materials?select=*&${mine}&${filter}`))
      const object = (path, init) => fetch(`${url}/storage/v1/object/materials/${path}`, init)

      const store = {
        findBySha: (sha) => get(`sha256=eq.${sha}`),
        get: (id) => get(`id=eq.${enc(id)}`),
        // 同公司、同指紋已經有了就不新增，回 null（INT-11）
        insert: async (row) => one(await rest('materials?on_conflict=client_code,sha256', { method: 'POST', body: { ...row, client_code: code }, prefer: 'resolution=ignore-duplicates,return=representation' })),
        // 狀態和讀出來時不一樣就不改，回 null：兩邊同時處理時後到的不會蓋掉先到的
        update: async (row, patch) => one(await rest(`materials?${mine}&id=eq.${row.id}&status=eq.${row.status}`, { method: 'PATCH', body: patch, prefer: 'return=representation' })),
        waiting: (limit) => rest(`materials?select=*&${mine}&status=in.(pending,parsed)&storage_path=not.is.null&order=created_at,id&limit=${limit}`),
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
        remaining: async () => (await rest(`materials?select=id&${mine}&status=in.(pending,parsed)&storage_path=not.is.null`)).length,

        // 讀檔與認人要用的公司資料：網域、同事姓名、基準日（CORE-05，從設定資料表讀，不寫死）
        async profile() {
          const [clients, people, settings] = await Promise.all([rest(`clients?select=code,name,domain&code=eq.${enc(code)}`), rest(`people?select=name&${mine}`), rest('system_settings?select=base_date&id=eq.1')])
          return { ...clients[0], staff: people.map((p) => p.name), baseDate: settings[0].base_date }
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
