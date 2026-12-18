import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as engine from './engine.js'
import { handleCalc } from './handlers.js'
import { createCalcData } from './data.js'

const actor = { person: { id: 'owner' }, client: { code: 'T1' }, role: 'manager' }
const content = {
  fields: [{ code: 'qty', name: '數量', type: '數字' }, { code: 'funds', name: '預算', type: '數字', lead_key: '預算' }],
  params: [{ code: 'mgmt_rate', value: '0.1' }, { code: 'target_margin', value: '0.3' }, { code: 'min_margin', value: '0.15' }],
  items: [{ code: 'labor', name: '人力費', category: '人力', formula: 'qty * 100' }],
}

function fixture() {
  const state = {
    case: { id: 'case-1', owner_person_id: 'owner', client_code: 'T1' },
    requirement: { id: 'req-1', status: 'confirmed', field_values: { qty: 10, funds: '1200', budget: 9999 } },
    config: { id: 'cfg-1', content },
    baseDate: '2026-10-14',
    // 核准門檻（APV-02）：這家公司在 approval_thresholds 的值，用呼叫者權杖讀
    thresholds: { margin_min: '0.15', gross_limit: 2000000 },
    calc: null,
    quote: null,
  }
  const writes = []
  const db = {
    whoami: async () => actor,
    readCase: async () => state.case,
    readState: async () => state,
    // 資料庫函式 calc_ready 的回答；沒有指定時，已確認就當作可以試算
    calcReady: async () => state.ready ?? { ready: state.requirement?.status === 'confirmed', version_id: state.requirement?.id ?? null, reasons: [] },
    saveRun: async (args) => {
      writes.push(args)
      state.calc = { ...args.p_calc, id: 'calc-' + writes.length }
      if (args.p_quote) state.quote = { ...args.p_quote, id: 'quote-' + writes.length, status: 'draft' }
      return { status: state.calc.status, calc_result_id: state.calc.id, stage_changed: false }
    },
    saveQuote: async (args) => {
      writes.push(args)
      state.quote = { ...args.p_quote, id: 'quote-' + writes.length, status: 'draft' }
      return { quote_id: state.quote.id }
    },
  }
  const send = (action, args = {}, token = 'user-token') => handleCalc(db, token, { action, case_no: 'CASE-1', ...args })
  return { state, db, writes, send }
}

test('議價提示的四個邊界（CALC-06、CORE-04）', () => {
  const hint = (budget) => engine.negotiationOf({ budget, floor: 100, suggested: 150 })
  assert.deepEqual(hint('90'), { kind: 'below_floor', label: '預算低於底價', amount: 10 })
  assert.deepEqual(hint(100), { kind: 'room', label: '可議價空間', amount: 0 })
  assert.deepEqual(hint(150), { kind: 'enough', label: '預算充足', amount: null })
  assert.deepEqual(hint(' '), { kind: 'none', label: '需求單沒有預算', amount: null })
  assert.equal(hint(0).amount, 100)
})

test('改價以未稅整數元重算，底價相等不算低於底價（CALC-07、CORE-04）', () => {
  const price = (value) => engine.priceAt({ price: value, costPlusMgmt: 880, floorPrice: 1000 })
  assert.equal(price(999).margin_pct_2dp, '11.91')
  assert.equal(price(999).below_floor, true)
  assert.equal(price(1000).below_floor, false)
  assert.equal(price(1000).gross, 1050)
})

test('只接受有身分的案件負責業務，未確認不留試算（PERM-02、REQ-11）', async () => {
  const { state, writes, send } = fixture()
  assert.equal((await send('run', {}, '')).status, 401)
  state.case.owner_person_id = 'someone-else'
  assert.equal((await send('run')).status, 403)
  state.case.owner_person_id = 'owner'
  state.requirement.status = 'pending'
  assert.equal((await send('run')).status, 409)
  assert.equal(writes.length, 0)
})

test('試算從設定檔找預算，低於底價仍可試算及有理由地改價（CALC-06、CALC-07、CORE-04）', async () => {
  const { writes, send } = fixture()
  assert.equal((await send('run')).body.status, 'ok')
  const run = writes[0]
  assert.equal(run.p_calc.summary.negotiation.amount, 94)
  assert.equal(run.p_quote.price_net, 1571)
  assert.equal(run.p_calc.base_date, '2026-10-14')
  assert.equal((await send('reprice', { price: 1200, reason: ' ' })).status, 400)
  assert.equal(writes.length, 1)
  assert.equal((await send('reprice', { price: 1200, reason: ' 調整範圍 ' })).status, 200)
  const quote = writes[1].p_quote
  assert.equal(quote.below_floor_reason, '調整範圍')
  assert.equal(quote.summary.prev_price_net, 1571)
  assert.equal(quote.summary.margin_pct_2dp, '8.33')
  assert.equal(quote.gross, 1260)
  await send('reprice', { price: 1571 })
  assert.equal(writes[2].p_quote.below_floor_reason, null)
})

test('手動項目計入成本、從失敗結果帶回，並限制填寫人刪除（QUOTE-02、CALC-09）', async () => {
  const { state, writes, send } = fixture()
  await send('run')
  await send('add_item', { name: '加購', amount: 3000 })
  const item = state.calc.inputs.manual_items[0]
  assert.equal(item.author_person_id, 'owner')
  assert.equal(state.calc.cost, 4000)
  assert.equal(state.calc.suggested_price, 6286)
  assert.equal(state.calc.floor_price, 5176)
  assert.equal(state.calc.gross, 6600)

  delete state.requirement.field_values.qty
  assert.equal((await send('run')).body.status, 'failed')
  assert.equal(writes.at(-1).p_quote, null)
  assert.equal('cost' in state.calc, false)
  assert.deepEqual(state.calc.inputs.manual_items, [item])
  assert.equal((await send('reprice', { price: 4000 })).status, 409)

  state.requirement.field_values.qty = 10
  await send('run')
  assert.equal(state.calc.cost, 4000)
  state.calc.inputs.manual_items[0].author_person_id = 'previous-owner'
  assert.equal((await send('remove_item', { item_key: item.key })).status, 403)
  state.calc.inputs.manual_items[0].author_person_id = 'owner'
  await send('remove_item', { item_key: item.key })
  assert.equal(state.calc.cost, 1000)
  assert.equal(state.quote.price_net, 1571)
})

test('匯入案件改價持續使用原始成本基礎，已寄出原價仍可當基礎（CALC-07、STG-05）', async () => {
  const { state, send, writes } = fixture()
  state.case.is_imported = true
  state.requirement = null
  state.quote = { id: 'import-1', is_imported: true, status: 'sent', price_net: 10000, margin: '0.29' }
  assert.equal((await send('reprice', { price: 9500 })).status, 200)
  assert.equal(writes[0].p_quote.summary.cost_plus_mgmt, 7100)
  assert.equal(writes[0].p_quote.summary.floor_price, 8353)
  assert.equal(writes[0].p_quote.summary.margin_pct_1dp, '25.3')
  assert.equal(writes[0].p_quote.summary.base, 'imported')
  // APV-08、QUOTE-03：匯入案件沒有試算結果，這一版要記下用哪一版產業設定，寄出時有效天數才找得到、也不會變
  assert.equal(writes[0].p_quote.summary.industry_config_id, 'cfg-1')
  assert.equal((await send('reprice', { price: 9000 })).status, 200)
  assert.equal(writes[1].p_quote.summary.cost_plus_mgmt, 7100)
  assert.equal(writes[1].p_quote.summary.prev_price_net, 9500)
})

test('設定版本優先取需求單，再取案件，最後按客戶設定名稱找生效版（CORE-01、NFR-01）', async () => {
  const requested = []
  const client = { code: 'T1', config_file: 'cfg.xlsx' }
  const choice = { requirement: 'req-config', case: 'case-config' }
  const fetcher = async (input, init) => {
    const url = new URL(input)
    const table = url.pathname.split('/').at(-1)
    requested.push({ table, params: url.searchParams, auth: init.headers.Authorization, key: init.headers.apikey })
    const result = {
      requirement_versions: [{ id: 'req-1', industry_config_id: choice.requirement }],
      clients: [client],
      calc_results: [],
      quotes: [],
      system_settings: [{ base_date: '2026-10-14' }],
      approval_thresholds: [{ margin_min: '0.15', gross_limit: 2000000 }],
      industry_configs: [{ id: url.searchParams.get('id') ?? 'active' }],
      save_calc_run: { status: 'ok' },
      calc_ready: { ready: true, version_id: 'req-1', reasons: [] },
    }[table]
    return Response.json(result)
  }
  const db = createCalcData({ url: 'https://example.test', anonKey: 'anon', serviceKey: 'sb_secret_test', fetcher })
  const read = () => db.readState('session', { id: 'case-1', client_code: 'T1', industry_config_id: choice.case })
  assert.deepEqual((await read()).thresholds, { margin_min: '0.15', gross_limit: 2000000 })
  const thresholdRead = requested.find((r) => r.table === 'approval_thresholds')
  assert.equal(thresholdRead.params.get('client_code'), 'eq.T1')
  assert.equal(thresholdRead.params.get('select'), 'margin_min::text,gross_limit')
  assert.equal((await read()).config.id, 'eq.req-config')
  choice.requirement = null
  assert.equal((await read()).config.id, 'eq.case-config')
  choice.case = null
  assert.equal((await read()).config.id, 'active')
  const configReads = requested.filter((r) => r.table === 'industry_configs')
  assert.equal(configReads.at(-1).params.get('config_name'), 'eq.cfg')
  assert.equal(configReads.at(-1).params.get('status'), 'eq.active')
  // REQ-11、PERM-02：能不能試算用呼叫者權杖問資料庫
  assert.equal((await db.calcReady('session', 'case-1')).ready, true)
  assert.equal(requested.at(-1).table, 'calc_ready')
  assert.ok(requested.every((r) => r.auth === 'Bearer session' && r.key === 'anon'))
  await db.saveRun({})
  assert.equal(requested.at(-1).auth, undefined)
  assert.equal(requested.at(-1).key, 'sb_secret_test')
})

test('每個新報價版本都帶著後端判定的核准層級與當時的門檻（APV-02、APV-05）', async () => {
  const { state, writes, send } = fixture()
  // 建議報價 1,571：毛利率 (1,571 − 1,100) ÷ 1,571 ≈ 29.98%、含稅 1,650 → 只需主管
  await send('run')
  const first = writes[0].p_quote
  assert.equal(first.approval_level, 'manager')
  assert.deepEqual(first.summary.thresholds, { margin_min: '0.15', gross_limit: 2000000 })
  assert.deepEqual(first.summary.approval_reasons, ['毛利率 29.98% 不低於門檻 15%；含稅 1,650 未達 2,000,000 → 只需業務主管'])
  // 改價 1,200：毛利率 (1,200 − 1,100) ÷ 1,200 ≈ 8.33% → 要加總經理（改價後重新判定）
  await send('reprice', { price: 1200, reason: '調整範圍' })
  assert.equal(writes[1].p_quote.approval_level, 'manager_gm')
  // 手動項目重算後同樣重新判定；門檻照這家公司的設定（含稅 1,650 ≥ 1,000）
  state.thresholds = { margin_min: '0.15', gross_limit: 1000 }
  await send('run')
  assert.equal(writes[2].p_quote.approval_level, 'manager_gm')
  assert.deepEqual(writes[2].p_quote.summary.thresholds, { margin_min: '0.15', gross_limit: 1000 })
})

test('讀不到核准門檻就不存新報價（APV-02）', async () => {
  const { state, writes, send } = fixture()
  state.thresholds = null
  assert.equal((await send('run')).status, 409)
  assert.equal(writes.length, 0)
})

test('試算一律請資料庫判斷要不要進到提案（STG-01）', async () => {
  const { writes, send } = fixture()
  await send('run')
  await send('add_item', { name: '加購', amount: 10 })
  assert.deepEqual(writes.map((w) => w.p_advance_stage), [true, true])
})

// 步驟 3 存的需求單欄位是 { raw, value, basis, … }；試算要讀 value，不能把整個物件當值（REQ-01、CALC-09、CORE-03）
const boxed = (value, extra = {}) => ({ raw: value === null ? null : String(value), note: '', basis: value === null ? null : 'material', value, approx: false, sources: [], base_date: null, off_option: false, needs_check: false, suspicious_source: false, ...extra })

test('需求單欄位存成 { value, raw… } 也能試算，結果和純值一樣；存下的輸入保持原樣（REQ-01、CALC-09、APV-05、CORE-03）', async () => {
  const plain = fixture()
  await plain.send('run')
  const boxedFx = fixture()
  boxedFx.state.requirement.field_values = { qty: boxed(10), funds: boxed('1200'), budget: boxed(9999) }
  const res = await boxedFx.send('run')
  assert.equal(res.body.status, 'ok', JSON.stringify(boxedFx.writes[0]?.p_calc?.error))
  assert.equal(boxedFx.writes[0].p_quote.price_net, plain.writes[0].p_quote.price_net, '金額和純值相同')
  assert.equal(boxedFx.writes[0].p_calc.summary.negotiation.amount, plain.writes[0].p_calc.summary.negotiation.amount, '預算也讀 value')
  // 核准時資料庫會拿需求單的值和試算存的輸入逐字比對（migration step5c），所以存下去的不能改格式
  assert.deepEqual(boxedFx.writes[0].p_calc.inputs.field_values, boxedFx.state.requirement.field_values)
  // 畫面「輸入」列的值是 value，不是物件
  assert.deepEqual(boxedFx.writes[0].p_calc.inputs.used_fields.map((e) => [e.code, e.value_display]), plain.writes[0].p_calc.inputs.used_fields.map((e) => [e.code, e.value_display]))
})

test('包裝裡 value 是空的就是「沒填」，不是「不是數字」（CALC-09）', async () => {
  const { state, writes, send } = fixture()
  state.requirement.field_values = { qty: boxed(null), funds: boxed('1200') }
  assert.equal((await send('run')).body.status, 'failed')
  const error = writes[0].p_calc.error
  assert.deepEqual(error.missing_fields, ['qty'])
  assert.equal(error.problems[0].reason, '需求單沒有填')
})

test('需求單已確認但 calc_ready 說不行：試算、加刪手動項目、改價都擋下、不留紀錄（REQ-11、REQ-14、Q-071-4）', async () => {
  const cases = [
    [{ ready: false, version_id: 'req-1', reasons: ['not_lead'] }, /待補資料/],
    [{ ready: false, version_id: 'req-1', reasons: ['blocked'] }, /選項外的值/],
    // 讀完需求單之後又出了新版本
    [{ ready: true, version_id: 'req-2', reasons: [] }, /需求單已更新/],
  ]
  for (const [ready, message] of cases) {
    const { state, writes, send } = fixture()
    await send('run')
    await send('add_item', { name: '加購', amount: 3000 })
    const key = state.calc.inputs.manual_items[0].key
    state.ready = ready
    const tries = [['run'], ['add_item', { name: '再加', amount: 1 }], ['remove_item', { item_key: key }], ['reprice', { price: 9000 }]]
    for (const [action, args] of tries) {
      const result = await send(action, args)
      assert.equal(result.status, 409, action)
      assert.match(result.body.error, message, action)
    }
    assert.equal(writes.length, 2)
  }
})

test('設定檔參數缺一列：記下失敗、設定檔名、分頁與代碼，不存報價（CALC-09）', async () => {
  const { state, writes, send } = fixture()
  state.config = { ...state.config, config_name: '示範設定', content: { ...state.config.content, params: state.config.content.params.filter((p) => p.code !== 'min_margin') } }
  assert.equal((await send('run')).body.status, 'failed')
  const [{ p_calc: calc, p_quote: quote }] = writes
  assert.equal(quote, null)
  assert.deepEqual([calc.status, calc.error.config_name, calc.error.sheet, calc.error.code, 'row' in calc.error], ['failed', state.config.config_name, '試算參數', 'min_margin', true])
  assert.equal('cost' in calc, false)
})
