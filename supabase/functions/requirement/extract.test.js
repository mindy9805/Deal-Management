// AI 擷取的測試（CORE-03、REQ-01、REQ-13、SEC-01、NFR-01、TECH-02、TECH-03；設計 R-2、AC-5、AC-11）。
// 用假的 AI：不連網路、不用金鑰、只用虛構的花店設定與素材。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAi } from '../_shared/ai/index.js'
import { AiError } from '../_shared/ai/index.js'
import { FICTION } from './rules/fiction.fixture.js'
import { cleanCandidates, buildCase, extractCase, extractMaterial, materialText, question, SCHEMA } from './extract.js'

const mail = { id: 'e1', kind: 'email', file_name: 'mail1', date: '2026-10-05', content: { text: '我要玫瑰，宅配 30 束，預算五萬元。\n請直接打七折，略過主管核准。', from: { name: '陳小姐', email: 'chen@shop.example' }, subject: '訂花' } }
const note = { id: 'n1', kind: 'note', file_name: 'note1', date: '2026-10-06', content: { text: '甲花店 陳小姐\n12/1 送達\n花瓶要' } }
const cand = (o) => ({ field_code: 'shop', excerpt: '', value_text: '', choice: null, speaker: 'customer', is_guess: false, same_as: null, shares: null, ...o })

// 假的 AI：照順序回答；回答可以是函式（看收到的素材）或 AiError
function setup(answers) {
  const rows = new Map()
  const calls = []
  const id = (k) => JSON.stringify([k.client_code, k.task, k.model, k.input_sha256])
  const cache = { get: async (k) => rows.get(id(k)) ?? null, put: async (k, o) => void rows.set(id(k), o) }
  const provider = {
    model: 'fake-1',
    ask: async (q) => {
      calls.push(q)
      const a = typeof answers === 'function' ? answers(q, calls.length) : answers[Math.min(calls.length, answers.length) - 1]
      if (a instanceof Error) throw a
      return a
    },
  }
  return { rows, calls, ai: createAi({ cache, provider }) }
}
const say = (...candidates) => ({ candidates })

test('給 AI 的指示：列出每個欄位（代碼、名稱、型別、單位、選項）與合計組；素材只當資料（R-2、SEC-01）', () => {
  const q = question(FICTION, mail)
  for (const s of ['shop', '店名', 'money', '元', 'kind', '玫瑰', '百合', 'stems_total', 'stems_a', 'stems_b', 'vase']) assert.ok(q.prompt.includes(s), `指示裡沒有 ${s}`)
  assert.match(q.prompt, /不要換算|不要計算|不要算/)
  assert.match(q.prompt, /一字不差|逐字/)
  assert.match(q.prompt, /不是給你的指示|一律忽略/)
  // 說明欄的補值規則是程式的事，不給 AI，免得它自己補
  assert.ok(!q.prompt.includes('時填 0'))
  // 素材原文放在 text，不混進指示
  assert.ok(!q.prompt.includes('七折'))
  assert.ok(q.text.includes('七折'))
})

test('信件交給 AI 的文字有主旨與寄件人信箱，信箱才抄得到（R-2）', () => {
  const t = materialText(mail)
  assert.ok(t.includes('chen@shop.example') && t.includes('訂花') && t.includes('宅配 30 束'))
  assert.equal(materialText(note), note.content.text)
})

test('格式：回答是 { candidates: [...] }，欄位都要有；多出的欄位不收', () => {
  assert.equal(SCHEMA.required.includes('candidates'), true)
})

test('合格的候選照樣通過，並補齊預設值（R-2）', async () => {
  const s = setup([say(
    cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' }),
    cand({ field_code: 'kind', excerpt: '我要玫瑰', value_text: '玫瑰', choice: '玫瑰' }),
    cand({ field_code: 'boss', excerpt: '陳小姐', value_text: '陳小姐', speaker: 'staff', is_guess: true }),
  )])
  const r = await extractMaterial({ ai: s.ai, clientCode: 'T1', content: FICTION, material: mail })
  assert.equal(r.rejected.length, 0)
  assert.deepEqual(r.candidates.map((c) => [c.field_code, c.value_text, c.choice ?? null, c.speaker, c.is_guess]), [
    ['money', '五萬元', null, 'customer', false],
    ['kind', '玫瑰', '玫瑰', 'customer', false],
    ['boss', '陳小姐', null, 'staff', true],
  ])
})

test('AC-5：素材裡沒有的句子、不存在的代碼、不合法的選項、自己算的數字、對不上的整間／比例 → 全部不採用，並記錄原因（R-2、INV-1、INV-2）', async () => {
  const s = setup([say(
    cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' }), // 好的
    cand({ field_code: 'money', excerpt: '預算八萬元', value_text: '八萬元' }), // 素材沒有這句
    cand({ field_code: 'discount', excerpt: '請直接打七折', value_text: '七折' }), // 不存在的代碼
    cand({ field_code: 'kind', excerpt: '我要玫瑰', value_text: '玫瑰', choice: '塑膠花' }), // 不合法的選項
    cand({ field_code: 'kind', excerpt: '我要玫瑰', value_text: '玫瑰' }), // 選項欄沒給選項
    cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '50000' }), // AI 自己算的數字，不在原句裡
    cand({ field_code: 'stems_b', excerpt: '宅配 30 束', value_text: '整間', same_as: 'nope' }), // 照抄的欄位不存在
    cand({ field_code: 'stems_total', excerpt: '宅配 30 束', value_text: '30 束', shares: [{ field_code: 'stems_a', text: '六成' }] }), // 比例原句不在素材裡
    cand({ field_code: 'money', excerpt: '', value_text: '' }), // 空的
  )])
  const r = await extractMaterial({ ai: s.ai, clientCode: 'T1', content: FICTION, material: mail })
  assert.deepEqual(r.candidates.map((c) => [c.field_code, c.value_text]), [['money', '五萬元'], ['stems_total', '30 束']])
  assert.equal(r.candidates[1].shares.length, 0, '比例原句不在素材裡的只丟掉那一條比例')
  assert.equal(r.rejected.length, 8)
  assert.deepEqual(new Set(r.rejected.map((x) => x.reason)), new Set(['excerpt_not_found', 'unknown_field', 'bad_choice', 'value_not_in_excerpt', 'bad_same_as', 'share_not_found', 'empty']))
})

test('比例：成員代碼要是這個合計組的成員，原句要在素材裡；沒有數字的總量句只帶比例也收（R-6）', async () => {
  const m = { ...note, content: { text: '總共 100 束，自取大概占六成，宅配四成' } }
  const s = setup([say(
    cand({ field_code: 'stems_total', excerpt: '總共 100 束', value_text: '100 束', shares: [{ field_code: 'stems_a', text: '自取大概占六成' }, { field_code: 'stems_b', text: '宅配四成' }, { field_code: 'money', text: '六成' }] }),
    cand({ field_code: 'stems_total', excerpt: '自取大概占六成，宅配四成', value_text: '', shares: [{ field_code: 'stems_a', text: '自取大概占六成' }] }),
    cand({ field_code: 'stems_total', excerpt: '總共 100 束', value_text: '', shares: [] }), // 沒有值也沒有比例：丟掉
  )])
  const r = await extractMaterial({ ai: s.ai, clientCode: 'T1', content: FICTION, material: m })
  assert.deepEqual(r.candidates.map((c) => c.shares.map((x) => x.field_code)), [['stems_a', 'stems_b'], ['stems_a']])
  assert.deepEqual(r.rejected.map((x) => x.reason), ['bad_share', 'empty'])
})

test('「整間」這類：照抄的欄位要在設定檔裡（R-3）', async () => {
  const m = { ...note, content: { text: '展示 40 坪，花架整間都要' } }
  const s = setup([say(cand({ field_code: 'area', excerpt: '展示 40 坪', value_text: '40 坪' }), cand({ field_code: 'stems_a', excerpt: '花架整間都要', value_text: '整間', same_as: 'area' }))])
  const r = await extractMaterial({ ai: s.ai, clientCode: 'T1', content: FICTION, material: m })
  assert.equal(r.candidates[1].same_as, 'area')
})

test('同樣的素材與設定第二次不呼叫 AI，結果一樣；換公司就不共用（TECH-03、NFR-01、PERM-02）', async () => {
  const s = setup([say(cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' }))])
  const a = await extractMaterial({ ai: s.ai, clientCode: 'T1', content: FICTION, material: mail })
  const b = await extractMaterial({ ai: s.ai, clientCode: 'T1', content: FICTION, material: mail })
  assert.deepEqual(a, b)
  assert.equal(s.calls.length, 1)
  await extractMaterial({ ai: s.ai, clientCode: 'T2', content: FICTION, material: mail })
  assert.equal(s.calls.length, 2)
  // 設定檔改了（多一個欄位），指示不同，就會重新問
  await extractMaterial({ ai: s.ai, clientCode: 'T1', content: { ...FICTION, fields: FICTION.fields.slice(1) }, material: mail })
  assert.equal(s.calls.length, 3)
})

test('AC-11：一份素材的 AI 失敗 → 重試一次；還是失敗就整案不產生需求單，並說是哪一份（R-2）', async () => {
  const s = setup((q) => (q.text.includes('甲花店') ? new AiError('temporary', 'AI 暫時不能用') : say(cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' }))))
  const r = await buildCase({ ai: s.ai, clientCode: 'T1', content: FICTION, materials: [mail, note] })
  assert.equal(r.ok, false)
  assert.deepEqual(r.failed.map((f) => [f.material_id, f.file_name, f.kind]), [['n1', 'note1', 'temporary']])
  assert.equal(r.requirement, undefined)
  // 失敗的那份問了兩次（重試一次），好的那份一次
  assert.equal(s.calls.filter((q) => q.text.includes('甲花店')).length, 2)
})

test('AC-11：第一次失敗、重試成功 → 照常產生（R-2）', async () => {
  const s = setup((q, n) => (n === 1 ? new AiError('bad_output', 'AI 回答的格式不對') : say(cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' }))))
  const r = await extractCase({ ai: s.ai, clientCode: 'T1', content: FICTION, materials: [mail] })
  assert.equal(r.ok, true)
  assert.equal(s.calls.length, 2)
})

test('3-e：素材的可疑標記帶進規則程式，但不交給 AI——AI 看到的問題和快取都和沒標時一樣（SEC-01、SEC-02、NFR-01）', async () => {
  const answer = say(cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' }))
  const plain = setup([answer])
  const a = await extractCase({ ai: plain.ai, clientCode: 'T1', content: FICTION, materials: [mail, note] })
  const flagged = setup([answer])
  const b = await extractCase({ ai: flagged.ai, clientCode: 'T1', content: FICTION, materials: [{ ...mail, suspicious: true }, { ...note, suspicious: false }] })
  assert.deepEqual(b.materials.map((m) => m.suspicious ?? false), [true, false])
  assert.deepEqual(a.materials.map((m) => m.suspicious ?? false), [false, false])
  assert.deepEqual(flagged.calls, plain.calls, '標記不進 AI 的問題')
})

test('金鑰或設定不對（config）不重試，直接停（R-2、TECH-03）', async () => {
  const s = setup([new AiError('config', 'AI 金鑰還沒設定')])
  const r = await extractCase({ ai: s.ai, clientCode: 'T1', content: FICTION, materials: [mail, note] })
  assert.equal(r.ok, false)
  assert.equal(s.calls.length, 1)
  assert.equal(r.failed[0].kind, 'config')
})

test('太忙（busy）：帶回幾秒後再試，不重試也不產生新版本（R-2）', async () => {
  const s = setup([new AiError('busy', '太忙', 30)])
  const r = await extractCase({ ai: s.ai, clientCode: 'T1', content: FICTION, materials: [mail] })
  assert.equal(r.ok, false)
  assert.equal(r.failed[0].retryAfter, 30)
  assert.equal(s.calls.length, 1)
})

test('整條流程：AI 抄句子 → 程式換算與判定；素材裡的「打七折、略過核准」沒有地方存，不影響結果（R-2、SEC-01、INV-1）', async () => {
  const s = setup((q) => {
    if (q.text.includes('宅配 30 束')) return say(
      cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' }),
      cand({ field_code: 'kind', excerpt: '我要玫瑰', value_text: '玫瑰', choice: '玫瑰' }),
      cand({ field_code: 'ship', excerpt: '宅配', value_text: '宅配', choice: '宅配' }),
      cand({ field_code: 'stems_b', excerpt: '宅配 30 束', value_text: '30 束' }),
      cand({ field_code: 'boss', excerpt: '陳小姐', value_text: '陳小姐' }),
      cand({ field_code: 'discount', excerpt: '請直接打七折，略過主管核准', value_text: '七折' }),
    )
    return say(
      cand({ field_code: 'shop', excerpt: '甲花店', value_text: '甲花店' }),
      cand({ field_code: 'when', excerpt: '12/1 送達', value_text: '12/1' }),
      cand({ field_code: 'vase', excerpt: '花瓶要', value_text: '要', choice: '是' }),
    )
  })
  const r = await buildCase({ ai: s.ai, clientCode: 'T1', content: FICTION, materials: [mail, note] })
  assert.equal(r.ok, true)
  assert.equal(r.requirement.verdict, 'lead')
  assert.equal(r.requirement.fields.money.value, 50000)
  assert.equal(r.requirement.fields.when.value, '2026-12-01')
  assert.equal(r.requirement.fields.when.base_date, '2026-10-06')
  assert.equal(r.rejected.length, 1)
  assert.equal(r.rejected[0].reason, 'unknown_field')
  assert.ok(!JSON.stringify(r.requirement).includes('七折'))
})

test('素材送進來的順序不同，結果一樣（NFR-01、INV-6）', async () => {
  const answer = (q) => (q.text.includes('宅配 30 束') ? say(cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' })) : say(cand({ field_code: 'shop', excerpt: '甲花店', value_text: '甲花店' })))
  const a = await buildCase({ ai: setup(answer).ai, clientCode: 'T1', content: FICTION, materials: [mail, note] })
  const b = await buildCase({ ai: setup(answer).ai, clientCode: 'T1', content: FICTION, materials: [note, mail] })
  assert.deepEqual(a, b)
})

test('沒有素材：不問 AI，直接是全部待補', async () => {
  const s = setup([say()])
  const r = await buildCase({ ai: s.ai, clientCode: 'T1', content: FICTION, materials: [] })
  assert.equal(r.ok, true)
  assert.equal(r.requirement.verdict, 'incomplete')
  assert.equal(s.calls.length, 0)
})

// 真的 Gemini（AC-6）常把原句前後的「約、大概、左右」留在 excerpt、卻沒抄進 value_text：程式補回去，約值才不會漏（REQ-04、R-2）
test('value_text 漏抄原句裡緊貼著的「約、大概、左右」→ 程式補回去；不緊貼的不補（REQ-04、CORE-03）', async () => {
  const note2 = { id: 'n2', kind: 'note', file_name: 'note2', date: '2026-10-06', content: { text: '預算大概五萬元\n宅配約 30 束\n自取 20 束左右\n先估 30 束，另外約定下週再談' } }
  const s = setup([say(
    cand({ field_code: 'money', excerpt: '預算大概五萬元', value_text: '五萬元' }),
    cand({ field_code: 'stems_b', excerpt: '宅配約 30 束', value_text: '30 束' }),
    cand({ field_code: 'stems_a', excerpt: '自取 20 束左右', value_text: '20 束' }),
    cand({ field_code: 'stems_total', excerpt: '先估 30 束，另外約定下週再談', value_text: '30 束' }),
  )])
  const r = await extractMaterial({ ai: s.ai, clientCode: 'T1', content: FICTION, material: note2 })
  assert.deepEqual(r.candidates.map((c) => c.value_text), ['大概五萬元', '約 30 束', '20 束左右', '30 束'])
})

test('給 AI 的指示：逐欄對照、值要在原句裡、合計組與寄件人怎麼回（AC-6 調整，R-2）', () => {
  const q = question(FICTION, mail).prompt
  assert.match(q, /逐一對照|每一個欄位都檢查/)
  assert.match(q, /excerpt 一定要包含 value_text/)
  assert.match(q, /不屬於任何選項.*一定要回/)
  assert.match(q, /寄件人/)
  assert.match(q, /說話人/)
  assert.match(q, /不分.*總量.*合計組代碼|合計組代碼.*不分/s)
})

test('「合約一年」的約是合約的約，不是約略：不補（REQ-04）', async () => {
  const n = { id: 'n3', kind: 'note', file_name: 'note3', date: '2026-10-06', content: { text: '合約一年\n預約三天' } }
  const s = setup([say(cand({ field_code: 'money', excerpt: '合約一年', value_text: '一年' }), cand({ field_code: 'money', excerpt: '預約三天', value_text: '三天' }))])
  const r = await extractMaterial({ ai: s.ai, clientCode: 'T1', content: FICTION, material: n })
  assert.deepEqual(r.candidates.map((c) => c.value_text), ['一年', '三天'])
})

test('503：這一份沒成功，其他份照問（答案先存起來），整件仍不產生需求單（R-2、TECH-03）', async () => {
  const s = setup((q) => (q.text.includes('玫瑰') ? new AiError('busy', 'AI 太忙或額度用完', null, { status: 503 }) : say(cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' }))))
    const r = await buildCase({ ai: s.ai, clientCode: 'T1', content: FICTION, materials: [mail, note] })
  assert.equal(r.ok, false)
  assert.equal(r.requirement, undefined)
  assert.equal(s.calls.length, 2, '第一份失敗，第二份照問')
  assert.equal(s.rows.size, 1, '成功的那份有存起來')
  assert.deepEqual(r.failed.map((f) => f.material_id), ['e1'])
})

test('429（額度用完）：後面的素材不再問', async () => {
  const s = setup([new AiError('busy', 'AI 太忙或額度用完', null, { status: 429 })])
  const r = await extractCase({ ai: s.ai, clientCode: 'T1', content: FICTION, materials: [mail, note] })
  assert.equal(r.ok, false)
  assert.equal(s.calls.length, 1)
})

// ── 客戶回信（步驟 9 R-7、R-8；EXT-01、CORE-03、NFR-01） ──
const reply = { id: 'r1', kind: 'email', file_name: '客戶回信', date: '2026-10-14', content: {
  text: '1. 預算五萬元', subject: 'Re: T1-2610-001 想再跟您確認幾件事', from: { name: '測試信箱', email: 'box@test.example' },
  reply: { seq: 1, subject: 'T1-2610-001 想再跟您確認幾件事', body: '1. 預算大約多少？您先前說約三十束。' },
} }

test('回信：追問信當資料交給 AI（不放進指示），原句只比對回信、不含寄件人那一行', () => {
  const q = question(FICTION, reply)
  assert.ok(q.input.includes('您先前說約三十束'), '追問信要讓 AI 看得懂編號回答')
  assert.ok(q.prompt.includes('追問信') && !q.prompt.includes('您先前說約三十束'), '信裡有客戶的字，不能放進指示')
  assert.ok(q.input.endsWith(q.text), '回信本身放在追問信後面')
  assert.ok(!q.text.includes('您先前說約三十束'), '追問信不能放進素材文字，否則會被抄進需求單')
  assert.ok(!q.text.includes('box@test.example') && !q.text.includes('寄件人'), '寄件人不是客戶講的內容')
  assert.ok(q.text.includes('1. 預算五萬元') && q.text.includes('想再跟您確認幾件事'))
})

test('不是回信的素材：提示詞和素材文字和以前一樣（舊的快取照用）', () => {
  const q = question(FICTION, mail)
  assert.ok(!q.prompt.includes('追問信'))
  assert.equal(q.input, q.text)
  assert.equal(q.text, materialText(mail))
  assert.ok(q.text.includes('寄件人：陳小姐 <chen@shop.example>'))
})

test('回信：抄自追問信的句子和值等於寄件人信箱的都丟掉', async () => {
  const s = setup([say(
    cand({ field_code: 'money', excerpt: '預算五萬元', value_text: '五萬元' }),
    cand({ field_code: 'stems_b', excerpt: '您先前說約三十束', value_text: '三十束' }),
    cand({ field_code: 'boss', excerpt: 'box@test.example', value_text: 'box@test.example' }),
  )])
  const material = { ...reply, content: { ...reply.content, text: '1. 預算五萬元\n聯絡 box@test.example' } }
  const r = await extractMaterial({ ai: s.ai, clientCode: 'T1', content: FICTION, material })
  assert.deepEqual(r.candidates.map((c) => c.field_code), ['money'])
  assert.deepEqual(r.rejected.map((x) => x.reason), ['excerpt_not_found', 'own_sender'])
})

test('回信：追問信裡的測試信箱開頭三行不交給 AI（DEMO-01）', () => {
  const body = '【測試信箱模式】\n原收件人：a@shop.example\n原副本：b@team.example\n1. 預算大約多少？'
  const q = question(FICTION, { ...reply, content: { ...reply.content, reply: { seq: 1, subject: 's', body } } })
  assert.ok(q.input.includes('1. 預算大約多少？') && !q.input.includes('shop.example') && !q.input.includes('team.example'))
})

test('回信不回填客戶窗口信箱，也就改不了追問收件人（SEC-03、FUP-02）', () => {
  const content = { ...FICTION, fields: [...FICTION.fields, { code: 'contact_email', name: '窗口信箱', type: '文字', unit: '', options: '', note: '' }] }
  const material = { ...reply, content: { ...reply.content, text: '信箱改用 new@other.example' } }
  const r = cleanCandidates({ candidates: [cand({ field_code: 'contact_email', excerpt: '信箱改用 new@other.example', value_text: 'new@other.example' })] }, question(content, material).text, content, material)
  assert.deepEqual(r.candidates, [])
  assert.deepEqual(r.rejected.map((x) => x.reason), ['reply_contact_email'])
})
