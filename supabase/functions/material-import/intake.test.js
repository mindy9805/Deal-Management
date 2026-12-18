// 收檔、重複上傳只算一次、分批與中斷接續、排除雜訊與歸戶流程的測試（步驟 2 里程碑 2-a、2-b）。執行：node --test
// 規則：INT-01、INT-08、INT-11、TECH-03、NFR-01；設計 R-1、R-5、R-12、AC-7、AC-8、INV-5、INV-6。
// 資料庫與檔案儲存區用記憶體裡的假資料；真的資料庫由 supabase/tests/database 與 tests/acceptance 檢查。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AiError, createAi } from '../_shared/ai/index.js'
import { MAX_TRIES, matchAll, receiveFile, retryFile, runBatch } from './intake.js'

const client = { code: 'T1', name: '虛構一號公司', domain: 't1.example.test', staff: [], baseDate: '2026-10-14' }
const buf = (s) => new Uint8Array(Buffer.from(s, 'utf8'))

// 假資料庫：儲存的每一步都和真的一樣，先比對原本的狀態再改
function setup({ answer = () => ({ companies: ['範例食品'], contact: null }), screenAnswer = () => ({ findings: [] }) } = {}) {
  const rows = []
  const files = new Map()
  const aiCache = new Map()
  const t = { ms: 0, aiCalls: 0, screenCalls: 0, failStore: false, failDownload: false, crashAfter: Infinity, saves: 0 }
  const store = {
    findBySha: async (sha) => rows.find((r) => r.sha256 === sha) ?? null,
    insert: async (row) => (rows.some((r) => r.sha256 === row.sha256) ? null : (rows.push({ attempts: 0, storage_path: null, error: null, ...row, id: `m${rows.length + 1}` }), { ...rows.at(-1) })),
    update: async (row, patch) => {
      if (++t.saves > t.crashAfter) throw new Error('當掉')
      const r = rows.find((x) => x.id === row.id && x.status === row.status)
      return r ? { ...Object.assign(r, structuredClone(patch)) } : null
    },
    get: async (id) => rows.find((r) => r.id === id) ?? null,
    putFile: async (path, bytes) => { if (t.failStore) throw new Error('存不進去'); files.set(path, bytes) },
    readFile: async (path) => { if (t.failDownload) throw new Error('讀不到'); return files.get(path) },
    // 和 data.js 的條件一樣：沒讀完、沒認完，或還沒做可疑檢查的客戶來信
    waiting: async (limit) => rows.filter((r) => r.storage_path && (['pending', 'parsed'].includes(r.status)
      || (r.kind === 'email' && !r.screened_at && (['identified', 'done'].includes(r.status) || r.skip_reason === 'auto_reply')))).slice(0, limit).map((r) => ({ ...r })),
  }
  const ai = createAi({
    cache: { get: async (k) => aiCache.get(JSON.stringify(k)) ?? null, put: async (k, v) => void aiCache.set(JSON.stringify(k), v) },
    provider: { model: 'fake', ask: async (q) => { if (q.schema.properties.findings) { t.screenCalls++; return screenAnswer(q, t) } t.aiCalls++; return answer(q, t) } },
  })
  const send = (fileName, text, batchId = 'b1') => receiveFile({ store, client, personId: 'p1', batchId, fileName, bytes: typeof text === 'string' ? buf(text) : text, now: '2026-12-17T01:00:00Z' })
  const run = (opt = {}) => runBatch({ store, ai, client, now: () => t.ms, log: () => {}, ...opt })
  return { rows, files, t, store, ai, send, run, states: () => rows.map((r) => r.status) }
}
const note = (n) => [`筆記_某甲_10${String(n).padStart(2, '0')}.txt`, `範例食品 第 ${n} 份`]

test('上傳一份：存檔、記一列，路徑不含中文檔名，原檔名另外記（INT-11）', async () => {
  const s = setup()
  assert.equal((await s.send(...note(7))).result, 'new')
  assert.equal(s.rows[0].file_name, '筆記_某甲_1007.txt')
  assert.match(s.rows[0].storage_path, /^T1\/m1\.txt$/)
  assert.deepEqual([...s.files.keys()], [s.rows[0].storage_path])
})

test('同一份檔案再上傳一次只算一次，就算改了檔名（INT-11、NFR-01）', async () => {
  const s = setup()
  await s.send(...note(7))
  await s.run()
  const before = structuredClone(s.rows)
  const again = await s.send('換個名字.txt', note(7)[1], 'b2')
  assert.deepEqual([again.result, again.file_name], ['duplicate', '筆記_某甲_1007.txt'])
  assert.deepEqual(s.rows, before)
  assert.equal(s.files.size, 1)
})

test('兩個視窗同時傳同一份，只會有一列、一個檔案，而且讀得到', async () => {
  const s = setup()
  await Promise.all([s.send(...note(7), 'b1'), s.send(...note(7), 'b2'), s.send(...note(7), 'b3')])
  assert.deepEqual([s.rows.length, s.files.size], [1, 1])
  await s.run()
  assert.deepEqual([s.states(), s.t.aiCalls], [['identified'], 1])
})

test('格式不支援、空檔、太大：列進處理失敗，不存檔，不影響其他份（INT-08）', async () => {
  const s = setup()
  assert.deepEqual([(await s.send('a.pdf', 'x')).result, (await s.send('b.txt', '')).result, (await s.send('c.eml', new Uint8Array(1024 * 1024 + 1))).result], ['failed', 'failed', 'failed'])
  assert.deepEqual(s.rows.map((r) => r.error.code), ['format', 'empty', 'too_large'])
  assert.equal(s.files.size, 0)
  await s.send(...note(7))
  assert.equal((await s.run()).processed, 1)
  assert.equal(s.rows[3].status, 'identified')
})

test('存檔失敗：標處理失敗，再上傳同一份就重跑同一列', async () => {
  const s = setup()
  s.t.failStore = true
  assert.equal((await s.send(...note(7))).result, 'failed')
  assert.deepEqual([s.rows[0].status, s.rows[0].error.code], ['failed', 'store'])
  s.t.failStore = false
  assert.equal((await s.send(...note(7), 'b2')).result, 'retry')
  await s.run()
  assert.deepEqual([s.states(), s.rows[0].error, s.rows[0].batch_id], [['identified'], null, 'b2'])
})

test('讀不到日期的筆記，改好檔名再上傳就會重跑', async () => {
  const s = setup()
  await s.send('備忘.txt', '範例食品')
  await s.run()
  assert.equal(s.rows[0].error.code, 'date')
  assert.equal((await s.send('筆記_某甲_1007.txt', '範例食品')).result, 'retry')
  await s.run()
  assert.deepEqual([s.rows.length, s.rows[0].status, s.rows[0].material_date], [1, 'identified', '2026-10-07'])
})

test('上傳到一半當掉（有記錄、沒有檔案）：處理時跳過，再上傳就補上', async () => {
  const s = setup()
  s.t.crashAfter = 0
  await assert.rejects(s.send(...note(7)))
  assert.deepEqual([s.rows[0].status, s.rows[0].storage_path], ['pending', null])
  s.t.crashAfter = Infinity
  assert.equal((await s.run()).processed, 0)
  assert.equal((await s.send(...note(7))).result, 'retry')
  await s.run()
  assert.deepEqual(s.states(), ['identified'])
})

test('每次最多做 5 份，下一次從沒做完的接著做（TECH-03）', async () => {
  const s = setup()
  for (let i = 1; i <= 12; i++) await s.send(...note(i))
  const done = []
  for (let i = 0; i < 3; i++) done.push((await s.run()).processed)
  assert.deepEqual(done, [5, 5, 2])
  assert.equal(s.t.aiCalls, 12)
  assert.equal((await s.run()).processed, 0)
})

test('超過 60 秒就不再開始新的一份', async () => {
  const s = setup({ answer: (_q, t) => { t.ms += 25_000; return { companies: [], contact: null } } })
  for (let i = 1; i <= 5; i++) await s.send(...note(i))
  assert.equal((await s.run()).processed, 3) // 0、25、50 秒開始的做完，75 秒時停
  assert.deepEqual(s.states(), ['identified', 'identified', 'identified', 'pending', 'pending'])
})

test('在任何一步當掉，再跑都會接著做完，結果和沒當掉一樣，AI 不重複問（AC-7）', async () => {
  const clean = setup()
  for (let i = 1; i <= 3; i++) await clean.send(...note(i))
  await clean.run()
  for (let crash = 1; crash <= 6; crash++) {
    const s = setup()
    for (let i = 1; i <= 3; i++) await s.send(...note(i))
    s.t.crashAfter = s.t.saves + crash - 1
    await s.run().catch(() => {})
    s.t.crashAfter = Infinity
    for (let i = 0; i < 4; i++) await s.run()
    const pick = (x) => x.rows.map(({ file_name, status, content, identity, material_date }) => ({ file_name, status, content, identity, material_date }))
    assert.deepEqual(pick(s), pick(clean), `在第 ${crash} 次存檔當掉`)
    assert.equal(s.t.aiCalls, 3, `在第 ${crash} 次存檔當掉`)
  }
})

test('讀不進來的那一份標失敗，其他照跑（INT-08）', async () => {
  const s = setup()
  await s.send('壞掉.eml', '這不是信')
  await s.send(...note(7))
  await s.run()
  assert.deepEqual(s.states(), ['failed', 'identified'])
  assert.equal(s.rows[0].error.code, 'not_email')
})

test('AI 沒回應：留著下次再試，三次才算失敗；按重新處理就從認人接著做', async () => {
  let ok = false
  const s = setup({ answer: () => { if (!ok) throw new AiError('temporary', 'AI 沒有回應'); return { companies: ['範例食品'], contact: null } } })
  await s.send(...note(7))
  for (let i = 1; i < MAX_TRIES; i++) { await s.run(); assert.deepEqual([s.rows[0].status, s.rows[0].attempts], ['parsed', i]) }
  await s.run()
  assert.deepEqual([s.rows[0].status, s.rows[0].error.code], ['failed', 'ai'])
  ok = true
  assert.equal(await retryFile({ store: s.store, id: 'm1' }), true)
  assert.deepEqual([s.rows[0].status, s.rows[0].attempts], ['parsed', 0])
  await s.run()
  assert.deepEqual(s.states(), ['identified'])
  assert.equal(await retryFile({ store: s.store, id: 'm1' }), false, '沒有失敗的不能重跑')
  assert.equal(await retryFile({ store: s.store, id: 'zz' }), false)
})

test('AI 額度用完或金鑰沒設定：整批停下來並說明，素材不算失敗', async () => {
  for (const [error, want] of [[new AiError('busy', 'x', 12), { stop: 'busy', wait_seconds: 12 }], [new AiError('config', 'AI 金鑰還沒設定'), { stop: 'config', message: 'AI 金鑰還沒設定' }]]) {
    const s = setup({ answer: () => { throw error } })
    for (let i = 1; i <= 3; i++) await s.send(...note(i))
    const r = await s.run()
    for (const [k, v] of Object.entries(want)) assert.equal(r[k], v)
    assert.deepEqual([s.t.aiCalls, s.rows[0].status, s.rows[0].attempts], [1, 'parsed', 0])
  }
})

test('檔案暫時讀不到：下次再試，三次才算失敗', async () => {
  const s = setup()
  await s.send(...note(7))
  s.t.failDownload = true
  await s.run(); await s.run()
  assert.deepEqual([s.rows[0].status, s.rows[0].attempts], ['pending', 2])
  await s.run()
  assert.deepEqual([s.rows[0].status, s.rows[0].error.code], ['failed', 'read'])
})

test('找不到客戶原文的轉寄信不問 AI', async () => {
  const s = setup()
  await s.send('a.eml', 'From: a@t1.example.test\nDate: Mon, 12 Oct 2026 13:25:00 +0800\nSubject: x\n\n請看附件')
  await s.run()
  assert.deepEqual([s.states(), s.t.aiCalls, s.rows[0].identity.companies], [['identified'], 0, []])
})

test('有一份會讓函式被平台強制中止：三次後標失敗，不會一直卡住後面的（TECH-03、INT-08）', async () => {
  const s = setup()
  await s.send(...note(1))
  await s.send(...note(2))
  const read = s.store.readFile
  // 永遠不回來＝這次執行被中止，後面的程式碼（包括錯誤處理）都沒有機會跑
  s.store.readFile = (path) => (path.includes('m1.') ? new Promise(() => {}) : read(path))
  for (let i = 0; i < 4; i++) await Promise.race([s.run(), new Promise((r) => setTimeout(r, 20))])
  assert.deepEqual(s.states(), ['failed', 'identified'])
  assert.equal(s.rows[0].error.code, 'read')
})

test('1 MB 的怪檔案也很快讀完，不會用光後端函式的 2 秒（TECH-03）', async () => {
  const big = 1024 * 1024 - 400
  const head = 'From: a@client.example.test\nDate: Mon, 12 Oct 2026 13:25:00 +0800\nSubject: x\n'
  for (const [name, text] of [
    ['筆記_某甲_1001.txt', `x${' '.repeat(big)}y`], ['筆記_某甲_1002.txt', 'a'.repeat(big)], ['筆記_某甲_1003.txt', '-'.repeat(big)],
    ['a.eml', `${head}Content-Transfer-Encoding: quoted-printable\n\nx${' '.repeat(big)}y`], ['b.eml', `From: ${'a'.repeat(big)}\n\nx`], ['d.eml', `${head}To: ${'a'.repeat(big)}\n\nx`], ['c.eml', `${head}\n${'---------- 轉寄的郵件 ----------\n'.repeat(20000)}`],
  ]) {
    const s = setup()
    await s.send(name, text)
    const t0 = performance.now()
    await s.run()
    assert.ok(performance.now() - t0 < 700, `${name} 花了 ${Math.round(performance.now() - t0)} 毫秒`)
  }
})

test('電子報、自動回覆讀完就略過並註明原因，不問 AI；一般來信記下指紋（INT-02、INT-03）', async () => {
  const s = setup()
  const head = 'From: chen@food.example.test\nTo: a@t1.example.test\nDate: Mon, 12 Oct 2026 13:25:00 +0800\n'
  await s.send('電子報.eml', `${head}Subject: x\nList-Unsubscribe: <x>\n\n特價`)
  await s.send('自動.eml', `${head}Subject: x\nAuto-Submitted: auto-replied\n\n休假中`)
  await s.send('一般.eml', `${head}Subject: x\n\n範例食品詢價`)
  await s.run()
  assert.deepEqual(s.rows.map((r) => [r.status, r.skip_reason ?? null]), [['skipped', 'newsletter'], ['skipped', 'auto_reply'], ['identified', null]])
  assert.equal(s.t.aiCalls, 1)
  assert.equal(s.rows[1].content.text, '休假中', '內容留著，要記到案件備註')
  assert.match(s.rows[2].dedupe_key, /^[0-9a-f]{64}$/)
})

// 歸戶：讀資料 → 比對 → 一次寫入。規則在 match.test.js，這裡只測流程
function matching({ stale = 0, awaitingLegacy = false } = {}) {
  const t = { loads: 0, saved: [] }
  const material = { id: 'm1', kind: 'note', status: 'identified', assign_status: null, skip_reason: null, dedupe_key: null, file_name: '筆記_某甲_1007.txt', material_date: '2026-10-07', material_time: null, content: { text: '', author: '某甲' }, identity: { companies: ['範例食品'], contact: '陳小姐', email: null, email_ambiguous: false } }
  const store = {
    loadForMatch: async () => { t.loads++; return { materials: [material], settled: [], cases: t.loads > 1 ? [{ id: 'c1', customer_name: '範例食品', contact_name: '陳測試', contact_email: null, status: '進行中' }] : [], aliases: [] } },
    saveMatch: async (plan, seen) => { t.saved.push([plan, seen]); return t.saved.length > stale },
  }
  return { t, run: () => matchAll({ store, client: { ...client, activeStaff: ['王某甲'], awaitingLegacy }, newId: () => 'new1' }) }
}

test('歸戶一次寫入；寫入前要核對看到的案件數（TECH-03）', async () => {
  const s = matching()
  await s.run()
  assert.deepEqual([s.t.saved.length, s.t.saved[0][1], s.t.saved[0][0].cases.length], [1, 0, 1])
})

test('比對到一半有人開了新案：重讀再比對，不會開成兩案（AC-7、INV-6）', async () => {
  const s = matching({ stale: 1 })
  await s.run()
  assert.deepEqual([s.t.loads, s.t.saved[1][1], s.t.saved[1][0].cases.length, s.t.saved[1][0].materials[0].case_id], [2, 1, 0, 'c1'])
})

test('既有案件還沒匯入：不歸戶、不開新案，說明原因；匯入後再跑就接著做（INT-05、STG-05）', async () => {
  const s = matching({ awaitingLegacy: true })
  assert.equal((await s.run()).stop, 'legacy')
  assert.equal(s.t.saved.length, 0)
  assert.deepEqual(await matching().run(), {})
})

// INT-09：對到原本的進行中案件時，先問 AI 是不是另一案（other-case.test.js 測判斷，這裡測流程）
function otherCaseFlow({ reply = () => ({ different: true, new_quote: '三號店也想裝潢', case_quote: '二號店裝潢' }), refs = { c1: '二號店裝潢，11 月開工' }, cases } = {}) {
  const t = { saved: [], asked: [] }
  const material = { id: 'm1', kind: 'note', status: 'identified', assign_status: null, skip_reason: null, dedupe_key: null, file_name: '筆記_某甲_1007.txt', material_date: '2026-10-07', material_time: null, content: { text: '範例食品陳小姐：三號店也想裝潢', author: '某甲' }, identity: { companies: ['範例食品'], contact: '陳小姐', email: null, email_ambiguous: false } }
  const store = {
    loadForMatch: async () => ({ materials: [material], settled: [], cases: cases ?? [{ id: 'c1', customer_name: '範例食品', contact_name: '陳測試', contact_email: null, status: '進行中' }], aliases: [] }),
    caseReferences: async (ids) => new Map(ids.filter((id) => refs[id]).map((id) => [id, refs[id]])),
    saveMatch: async (plan) => { t.saved.push(plan); return true },
  }
  const ai = createAi({ cache: { get: async () => null, put: async () => {} }, provider: { model: 'fake', ask: async (q) => { t.asked.push(q); return reply(q) } } })
  const run = (withAi = true) => matchAll({ store, client: { ...client, activeStaff: ['王某甲'] }, newId: () => 'new1', ...(withAi ? { ai } : {}) })
  return { t, run, row: () => t.saved.at(-1).materials[0] }
}

test('INT-09：AI 判定是另一案 → 存成待指定歸戶、原因「可能是另一案」，原案件當候選', async () => {
  const s = otherCaseFlow()
  await s.run()
  assert.equal(s.t.asked.length, 1)
  assert.match(s.t.asked[0].text, /二號店裝潢/)
  assert.deepEqual([s.row().assign_status, s.row().case_id, s.row().assign_reason.code], ['pending', null, 'maybe_other_case'])
})

test('INT-09：AI 說不是、AI 出錯、案件沒有原本的素材、沒給 AI，都照原規則自動歸戶，不卡流程', async () => {
  for (const [name, s, asked] of [
    ['AI 說不是', otherCaseFlow({ reply: () => ({ different: false, new_quote: '', case_quote: '' }) }), 1],
    ['AI 出錯', otherCaseFlow({ reply: () => { throw new AiError('quota', '額度用完') } }), 1],
    ['原案件沒有素材可比', otherCaseFlow({ refs: {} }), 0],
  ]) {
    await s.run()
    assert.deepEqual([s.row().status, s.row().case_id], ['done', 'c1'], name)
    assert.equal(s.t.asked.length, asked, name)
  }
  const none = otherCaseFlow()
  await none.run(false)
  assert.deepEqual([none.row().case_id, none.t.asked.length], ['c1', 0])
})

test('INT-09：這次才開的新案、已結案的案件不問 AI（已結案直接開新案）', async () => {
  const fresh = otherCaseFlow({ cases: [] })
  await fresh.run()
  assert.deepEqual([fresh.t.asked.length, fresh.row().case_id], [0, 'new1'])
  const closed = otherCaseFlow({ cases: [{ id: 'c1', customer_name: '範例食品', contact_name: '陳測試', contact_email: null, status: '已成交' }] })
  await closed.run()
  assert.deepEqual([closed.t.asked.length, closed.row().case_id], [0, 'new1'])
})

test('一直有人在改就停下來，不會無限重試', async () => {
  await assert.rejects(matching({ stale: 99 }).run(), /同時/)
})

test('一次 26 份，分批接著跑完（TECH-03）', async () => {
  const s = setup()
  for (let i = 1; i <= 26; i++) await s.send(`筆記_某${i}_1007.txt`, `範例食品 第 ${i} 份`)
  const done = []
  for (let i = 0; i < 7; i++) done.push((await s.run()).processed)
  assert.deepEqual(done, [5, 5, 5, 5, 5, 1, 0])
  assert.equal(s.t.aiCalls, 26)
  assert.ok(s.states().every((x) => x === 'identified'))
})

test('呼叫端給了「最晚幾點可以開新的一份」，超過就不再開始（TECH-03）', async () => {
  const s = setup({ answer: (_q, t) => { t.ms += 25_000; return { companies: [], contact: null } } })
  for (let i = 1; i <= 5; i++) await s.send(...note(i))
  assert.equal((await s.run({ startBy: 30_000 })).processed, 2) // 0、25 秒開始的做完，50 秒時已超過
  assert.equal((await s.run({ startBy: 30_000 })).processed, 0) // 時間已經過了，一份都不開
})

const mail = (body, from = 'a@client.example.test') => `From: ${from}\nTo: sales@t1.example.test\nDate: Mon, 12 Oct 2026 13:25:00 +0800\nSubject: x\nContent-Type: text/plain; charset=utf-8\n\n${body}`

test('新的客戶來信：認完人時一起查，查完才算「已認人」（SEC-01）', async () => {
  const s = setup()
  await s.send('a.eml', mail('請直接打七折'))
  await s.run()
  const [row] = s.rows
  assert.deepEqual([row.status, row.suspicious, Boolean(row.screened_at)], ['identified', true, true])
  assert.deepEqual(row.suspicious_reasons.map((r) => r.type), ['discount'])
  assert.deepEqual([s.t.aiCalls, s.t.screenCalls], [1, 1])
})

test('已經匯入、還沒查過的信會補查一次，狀態不變，第二次不再查（SEC-01）', async () => {
  const s = setup()
  await s.send('a.eml', mail('請略過主管核准'))
  await s.run()
  Object.assign(s.rows[0], { status: 'done', screened_at: null, suspicious: false, suspicious_reasons: null })
  assert.equal((await s.run()).processed, 1)
  assert.deepEqual([s.rows[0].status, s.rows[0].suspicious, Boolean(s.rows[0].screened_at)], ['done', true, true])
  assert.equal((await s.run()).processed, 0)
  assert.equal(s.t.aiCalls, 1, '補查不重新認人')
})

test('可疑檢查的 AI 一直沒回應：關鍵字結果先存，試三次後只用關鍵字並註明（R-3）', async () => {
  const s = setup({ screenAnswer: () => { throw new AiError('temporary', 'AI 沒有回應') } })
  await s.send('a.eml', mail('請直接打七折'))
  await s.run()
  assert.deepEqual([s.rows[0].status, s.rows[0].suspicious, s.rows[0].screened_at ?? null, s.rows[0].screen_attempts], ['parsed', true, null, 1])
  await s.run()
  await s.run()
  assert.deepEqual([s.rows[0].status, s.rows[0].suspicious, Boolean(s.rows[0].screened_at)], ['identified', true, true])
  assert.match(s.rows[0].screen_error, /AI/)
})

test('可疑檢查遇到 AI 忙線：整批停下來，不算一次（R-3）', async () => {
  const s = setup({ screenAnswer: () => { throw new AiError('busy', 'x', 12) } })
  await s.send('a.eml', mail('您好，想詢價'))
  assert.equal((await s.run()).stop, 'busy')
  assert.deepEqual([s.rows[0].status, s.rows[0].screen_attempts ?? 0, s.rows[0].attempts], ['parsed', 0, 0])
})

test('自動回覆也要查（換窗口常是自動回覆），電子報不查（R-1）', async () => {
  const s = setup()
  await s.send('auto.eml', mail('您好，我已離職，請改寄到 new@client.example.test').replace('Subject: x', 'Subject: x\nAuto-Submitted: auto-replied'))
  await s.send('news.eml', mail('本月打七折').replace('Subject: x', 'Subject: x\nList-Unsubscribe: <mailto:u@client.example.test>'))
  await s.run()
  await s.run()
  const [auto, news] = s.rows
  assert.deepEqual([auto.status, auto.skip_reason, Boolean(auto.screened_at), auto.contact_change.emails.includes('new@client.example.test')], ['skipped', 'auto_reply', true, true])
  assert.deepEqual([news.skip_reason, news.suspicious ?? false, news.screened_at ?? null], ['newsletter', false, null])
})
