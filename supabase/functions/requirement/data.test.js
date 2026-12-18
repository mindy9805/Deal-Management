// 後端函式 requirement 的資料讀寫測試（PERM-02、TECH-02、TECH-03）。用假的 fetch，不連網路。執行：node --test
// 重點：讀資料一律用呼叫者的登入權杖（列級權限），管理金鑰只用在存版本和 AI 快取。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequirementData, RequirementDataError, SYSTEM } from './data.js'

const ANON = 'anon-key-value'
const SERVICE = 'service-key-value'
function make(handler) {
  const calls = []
  const fetcher = async (url, init) => {
    const u = new URL(url)
    const call = { path: u.pathname.replace('/rest/v1/', ''), params: Object.fromEntries(u.searchParams), method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const r = (await handler(call)) ?? { status: 200, data: [] }
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => (r.data === undefined ? Promise.reject(new Error('empty')) : r.data) }
  }
  return { calls, db: createRequirementData({ url: 'http://db.test', anonKey: ANON, serviceKey: SERVICE, fetcher }) }
}
const CASE = { id: 'c1', client_code: 'RA', industry_config_id: null }

test('讀資料用登入者的權杖和公開金鑰，不用管理金鑰（PERM-02）', async () => {
  const { calls, db } = make(() => ({ status: 200, data: [{ id: 'x' }] }))
  await db.whoami('tok')
  await db.readCase('tok', 'RA-2610-001', 'RA')
  await db.readMaterials('tok', CASE)
  await db.readLatest('tok', CASE)
  await db.readConflicts('tok', 'v1')
  await db.readBaseDate('tok')
  assert.ok(calls.length >= 6)
  for (const c of calls) {
    assert.equal(c.headers.Authorization, 'Bearer tok')
    assert.equal(c.headers.apikey, ANON)
    assert.ok(!JSON.stringify(c.headers).includes(SERVICE))
  }
})

test('讀案件、素材、最新版本：只讀自己公司、這個案件，順序固定', async () => {
  const { calls, db } = make(() => ({ status: 200, data: [{ id: 'x' }] }))
  await db.readCase('tok', 'RA-2610-001', 'RA')
  assert.deepEqual([calls[0].path, calls[0].params.case_no, calls[0].params.client_code], ['cases', 'eq.RA-2610-001', 'eq.RA'])
  await db.readMaterials('tok', CASE)
  assert.equal(calls[1].path, 'materials')
  assert.equal(calls[1].params.case_id, 'eq.c1')
  assert.equal(calls[1].params.client_code, 'eq.RA')
  assert.equal(calls[1].params.status, 'eq.done')
  assert.equal(calls[1].params.order, 'id.asc')
  await db.readLatest('tok', CASE)
  assert.equal(calls[2].params.order, 'version_no.desc')
  assert.equal(calls[2].params.limit, '1')
  await db.readConflicts('tok', 'v1')
  assert.equal(calls[3].params.requirement_version_id, 'eq.v1')
})

test('找不到就回 null（案件、最新版本、基準日）', async () => {
  const { db } = make(() => ({ status: 200, data: [] }))
  assert.equal(await db.readCase('tok', 'x', 'RA'), null)
  assert.equal(await db.readLatest('tok', CASE), null)
  assert.equal(await db.readBaseDate('tok'), null)
})

test('設定檔：需求單綁的版本 > 案件綁的版本 > 這家公司生效的版本（NFR-01）', async () => {
  const seen = []
  const { db } = make((c) => {
    seen.push(c)
    if (c.path === 'clients') return { status: 200, data: [{ config_file: '示範設定.xlsx' }] }
    return { status: 200, data: [{ id: 'cfg', config_name: '示範設定', content: { fields: [] } }] }
  })
  await db.readConfig('tok', CASE, { industry_config_id: 'cfg-req' })
  assert.equal(seen[0].params.id, 'eq.cfg-req')
  seen.length = 0
  await db.readConfig('tok', { ...CASE, industry_config_id: 'cfg-case' }, null)
  assert.equal(seen[0].params.id, 'eq.cfg-case')
  seen.length = 0
  const cfg = await db.readConfig('tok', CASE, null)
  assert.equal(cfg.id, 'cfg')
  assert.equal(seen[1].params.config_name, 'eq.示範設定')
  assert.equal(seen[1].params.status, 'eq.active')
})

test('存版本：只有這一個地方用管理金鑰，送到資料庫函式', async () => {
  const { calls, db } = make(() => ({ status: 200, data: { created: true, version_no: 2 } }))
  const body = { p_case_id: 'c1', p_requirement: {}, p_input_hash: 'h' }
  const r = await db.saveVersion(body)
  assert.equal(r.version_no, 2)
  assert.equal(calls[0].path, 'rpc/save_requirement_version')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers.apikey, SERVICE)
  assert.deepEqual(calls[0].body, body)
})

test('資料庫回錯誤：丟出帶狀態與代碼的錯誤，不把細節往外丟', async () => {
  const { db } = make(() => ({ status: 403, data: { code: '42501', message: '只有這個案件的負責業務能修改需求單' } }))
  await assert.rejects(() => db.saveVersion({}), (e) => e instanceof RequirementDataError && e.status === 403 && e.code === '42501')
  const bad = make(() => ({ status: 500, data: undefined }))
  await assert.rejects(() => bad.db.readLatest('tok', CASE), (e) => e instanceof RequirementDataError && e.status === 500)
})

test('AI 快取：公司放進條件；沒有就回 null；寫入時同樣的鍵不重複寫（PERM-02、NFR-01）', async () => {
  const { calls, db } = make((c) => (c.method === 'GET' ? { status: 200, data: [] } : { status: 201, data: undefined }))
  const cache = db.aiCache('RA')
  const key = { task: 'requirement-extract', model: 'm', input_sha256: 'abc' }
  assert.equal(await cache.get(key), null)
  assert.equal(calls[0].path, 'ai_cache')
  assert.equal(calls[0].params.client_code, 'eq.RA')
  assert.equal(calls[0].params.input_sha256, 'eq.abc')
  assert.equal(calls[0].headers.apikey, SERVICE)
  await cache.put(key, { candidates: [] })
  assert.equal(calls[1].method, 'POST')
  assert.equal(calls[1].params.on_conflict, 'client_code,task,model,input_sha256')
  assert.equal(calls[1].headers.Prefer, 'resolution=ignore-duplicates,return=minimal')
  assert.deepEqual(calls[1].body, { ...key, client_code: 'RA', output: { candidates: [] } })
  const hit = make(() => ({ status: 200, data: [{ output: { candidates: [1] } }] }))
  assert.deepEqual(await hit.db.aiCache('RA').get(key), { candidates: [1] })
})

test('系統身分（收回信用）：用管理金鑰讀，仍然帶公司條件（PERM-02）', async () => {
  const { calls, db } = make(() => ({ status: 200, data: [{ id: 'x', config_file: '示範', base_date: '2026-10-14' }] }))
  await db.readMaterials(SYSTEM, CASE)
  await db.readLatest(SYSTEM, CASE)
  await db.readConfig(SYSTEM, CASE, null)
  await db.readLatestCalc(SYSTEM, CASE)
  await db.readActiveConfig(SYSTEM, CASE, '示範')
  assert.ok(calls.length >= 6)
  for (const c of calls) {
    assert.equal(c.headers.apikey, SERVICE)
    assert.ok(!JSON.stringify(c.headers).includes('Symbol'))
    assert.ok(c.params.client_code === 'eq.RA' || (c.path === 'clients' && c.params.code === 'eq.RA'), c.path)
  }
})
