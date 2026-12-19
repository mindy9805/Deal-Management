// W04 需求單確認的顯示規則測試（步驟 3 里程碑 3-d，T-8）。
// 規則：REQ-01、REQ-02、REQ-11、REQ-12、REQ-14、LEAD-01、LEAD-02、FLOW-03、PERM-03、STG-03、CORE-01、CORE-03、NFR-01
// 只有虛構的花店資料（不放素材裡的公司名、人名、信箱，TECH-03）；node --test 執行。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildCheck, buildConflicts, buildGroups, buildHistory, buildW04View, changesFrom, confirmedText, displayText, lockText, sourceText, versionLabel,
} from './view-core.js'

// ---------- 虛構設定檔與需求單 ----------

const FIELDS = [
  { code: 'shop', name: '店名', dimension: '基本', type: '文字', unit: '', options: '', required: true, lead_key: '', note: '' },
  { code: 'boss', name: '聯絡人', dimension: '基本', type: '文字', unit: '', options: '', required: true, lead_key: '窗口', note: '' },
  { code: 'when', name: '送達日', dimension: '日程', type: '日期', unit: '', options: '', required: true, lead_key: '啟動時間', note: '' },
  { code: 'money', name: '預算', dimension: '錢', type: '數字', unit: '元', options: '', required: true, lead_key: '預算', note: '' },
  { code: 'kind', name: '花種', dimension: '內容', type: '選項', unit: '', options: '玫瑰／百合／向日葵', required: true, lead_key: '', note: '' },
  { code: 'vase', name: '附花瓶', dimension: '內容', type: '是否', unit: '', options: '是／否', required: true, lead_key: '', note: '' },
  { code: 'cards', name: '卡片張數', dimension: '內容', type: '數字', unit: '張', options: '', required: false, lead_key: '', note: '' },
  { code: 'area', name: '展示面積', dimension: '內容', type: '數字', unit: '坪', options: '', required: false, lead_key: '', note: '' },
]
const DERIVED = [{ code: 'stems_total', name: '總束數', formula: 'a + b' }]
const CONFIG = { id: 'cfg-1', config_name: '範例設定', version_no: 2, fields: FIELDS, derived: DERIVED }

const blank = () => ({ value: null, raw: null, approx: false, off_option: false, needs_check: false, basis: null, base_date: null, sources: [], suspicious_source: false, note: '' })
const src = (kind, file_name, date, excerpt) => ({ material_id: `m-${file_name}`, kind, file_name, date, excerpt })
const field = (extra) => ({ ...blank(), ...extra })
const FV = {
  shop: field({ value: '範例花店', raw: '範例花店', basis: 'material', sources: [src('email', '信件_1.eml', '2026-10-12', '我們是範例花店')] }),
  boss: field({ value: '王小姐', raw: '王小姐', basis: 'material', sources: [src('recording', '錄音_1.txt', '2026-10-08', '我姓王')], note: '僅錄音來源' }),
  when: field({ value: '2026-12-20', raw: '12/20', basis: 'material', base_date: '2026-10-08', sources: [src('email', '信件_1.eml', '2026-10-12', '12/20 要到')] }),
  money: field({ value: 1500000, raw: '150 萬左右', approx: true, basis: 'material', sources: [src('note', '筆記_1.txt', '2026-10-09', '預算 150 萬左右')], note: '僅筆記來源' }),
  kind: field({ raw: '向日葵加滿天星', off_option: true, basis: 'material', sources: [src('email', '信件_1.eml', '2026-10-12', '想要向日葵加滿天星')] }),
  vase: field({ value: 1, raw: '要花瓶', basis: 'material', needs_check: true, sources: [src('note', '筆記_1.txt', '2026-10-09', '要花瓶')] }),
  cards: field({ value: 1, raw: '1', basis: 'default', note: '設定檔預設' }),
  area: field({ value: 35, raw: '115 平方公尺', approx: false, basis: 'material', sources: [src('email', '信件_1.eml', '2026-10-12', '115 平方公尺')] }),
}
const defs = FIELDS
const people = [
  { id: 'p-sales', name: '範例業務', system_role: 'sales' },
  { id: 'p-boss', name: '範例主管', system_role: 'manager' },
]
const version = (extra) => ({
  id: 'v-3', version_no: 3, status: 'pending', industry_config_id: 'cfg-1', field_values: FV, lead_status: 'lead', missing: [], blockers: [],
  created_by_person_id: 'p-sales', confirmed_by_person_id: null, confirmed_at: null, created_at: '2026-10-13T01:00:00+00:00', ...extra,
})
const caseRow = { id: 'case-1', case_no: 'C-001', customer_name: '範例公司', contact_name: '王小姐', owner_person_id: 'p-sales', stage: '提案', status: '進行中', industry_config_id: 'cfg-1' }

// ---------- 分組、值、標籤（REQ-12、REQ-14、18.1）----------

test('buildGroups：依設定檔的維度分組，順序照設定檔，欄位名稱、必填、單位都讀設定檔（REQ-12、CORE-01）', () => {
  const groups = buildGroups(defs, FV, { conflictCodes: new Set(), missingCodes: new Set() })
  assert.deepEqual(groups.map((g) => g.dimension), ['基本', '日程', '錢', '內容'])
  assert.deepEqual(groups[3].rows.map((r) => r.name), ['花種', '附花瓶', '卡片張數', '展示面積'])
  const money = groups[2].rows[0]
  assert.equal(money.unit, '元')
  assert.equal(money.required, true)
})

test('buildGroups：數字、日期、文字用輸入框，選項、是否用下拉（設計「畫面 W04」）', () => {
  const rows = buildGroups(defs, FV, { conflictCodes: new Set(), missingCodes: new Set() }).flatMap((g) => g.rows)
  const by = Object.fromEntries(rows.map((r) => [r.code, r]))
  assert.equal(by.shop.control, 'input')
  assert.equal(by.money.control, 'input')
  assert.equal(by.when.control, 'input')
  assert.equal(by.kind.control, 'select')
  assert.deepEqual(by.kind.options, ['玫瑰', '百合', '向日葵'])
  assert.equal(by.vase.control, 'select')
  assert.deepEqual(by.vase.options, ['是', '否'])
})

test('displayText：數字加千分位、日期照原樣（可以直接改）、是否顯示「是／否」、選項外不替客戶猜（REQ-14）', () => {
  assert.equal(displayText(defs[3], FV.money), '1,500,000')
  assert.equal(displayText(defs[2], FV.when), '2026-12-20')
  assert.equal(displayText(defs[5], FV.vase), '是')
  assert.equal(displayText(defs[5], { ...FV.vase, value: 0 }), '否')
  assert.equal(displayText(defs[4], FV.kind), '')
  assert.equal(displayText(defs[0], undefined), '')
  assert.equal(displayText(defs[3], { ...FV.money, value: 0 }), '0')
})

test('buildGroups：約、待確認、選項外、僅某來源、手動、待補、衝突都有標籤（REQ-01、REQ-02、REQ-14）', () => {
  const tags = (code, opts = {}) => {
    const rows = buildGroups(defs, { ...FV, ...opts.fields }, { conflictCodes: new Set(opts.conflicts ?? []), missingCodes: new Set(opts.missing ?? []) }).flatMap((g) => g.rows)
    return rows.find((r) => r.code === code).tags.map((t) => t.text)
  }
  assert.deepEqual(tags('money'), ['約', '僅筆記來源'])
  assert.deepEqual(tags('boss'), ['僅錄音來源'])
  assert.deepEqual(tags('vase'), ['待確認'])
  assert.deepEqual(tags('kind'), ['選項外'])
  assert.deepEqual(tags('shop', { conflicts: ['shop'] }), ['衝突'])
  assert.deepEqual(tags('cards'), [])
  assert.deepEqual(tags('area', { fields: { area: field({ ...FV.area, basis: 'manual', note: '業務手動填寫' }) } }), ['手動填寫'])
  // 沒有這一欄的資料，而且判定列為缺項 → 待補
  assert.deepEqual(tags('area', { fields: { area: undefined }, missing: ['area'] }), ['待補'])
  assert.deepEqual(tags('area', { fields: { area: undefined } }), [])
})

test('buildGroups：選項外的欄位保留客戶原話、下拉要業務自己選，不預設歸類（REQ-14）', () => {
  const row = buildGroups(defs, FV, { conflictCodes: new Set(), missingCodes: new Set() }).flatMap((g) => g.rows).find((r) => r.code === 'kind')
  assert.equal(row.text, '')
  assert.equal(row.offOption, true)
  assert.equal(row.rawHint, '向日葵加滿天星')
})

test('sourceText：來源寫出類型、檔名、日期；預設與手動另外說明（REQ-02、18.1）', () => {
  assert.equal(sourceText(FV.shop), '信件　信件_1.eml　10/12')
  assert.equal(sourceText(FV.money), '筆記　筆記_1.txt　10/9')
  assert.equal(sourceText(FV.cards), '設定檔預設')
  assert.equal(sourceText(field({ value: 'x', basis: 'manual' })), '業務手動填寫')
  assert.equal(sourceText(field({ value: 60, basis: 'split', sources: [src('recording', '錄音_1.txt', '2026-10-08', '總共一百通')] })), '依比例拆　錄音　錄音_1.txt　10/8')
  assert.equal(sourceText(undefined), '')
  assert.equal(sourceText(field()), '')
})

test('buildGroups：原文片段取來源的原句；沒有原句時用 raw（REQ-02）', () => {
  const rows = buildGroups(defs, FV, { conflictCodes: new Set(), missingCodes: new Set() }).flatMap((g) => g.rows)
  const by = Object.fromEntries(rows.map((r) => [r.code, r]))
  assert.equal(by.shop.excerpt, '我們是範例花店')
  assert.equal(by.cards.excerpt, '1')
  assert.equal(by.money.approx, true)
})

// ---------- 檢查結果（LEAD-01、LEAD-02、REQ-13）----------

test('buildCheck：線索的版本：三要素都有、必填都已填；約值、選項外、待確認的件數都列出來（LEAD-01、REQ-08）', () => {
  const check = buildCheck(defs, version())
  assert.deepEqual(check.keys.map((k) => [k.name, k.filled]), [['窗口', true], ['啟動時間', true], ['預算', true]])
  // 必填欄位：店名、聯絡人、送達日、預算、花種、附花瓶，共 6 個；沒有缺項，全部已填
  assert.equal(check.requiredTotal, 6)
  assert.equal(check.requiredFilled, 6)
  assert.equal(check.lead.text, '線索')
  assert.deepEqual(check.missing, [])
  assert.equal(check.approxNumbers, 1)
  assert.equal(check.approxDates, 0)
  assert.equal(check.offOption, 1)
  assert.equal(check.needsCheck, 1)
})

test('buildCheck：待補資料的版本：缺項照存好的列出來，必填已填少一個，不自己重判（LEAD-01、LEAD-02）', () => {
  const missing = [{ field_code: 'vase', name: '附花瓶', lead_key: '', reason: '素材沒有提到' }]
  const check = buildCheck(defs, version({ lead_status: 'missing', missing, field_values: { ...FV, vase: undefined } }))
  assert.equal(check.lead.text, '待補資料')
  assert.equal(check.lead.hint, '還缺：附花瓶')
  assert.equal(check.requiredFilled, 5)
  assert.deepEqual(check.missing.map((m) => `${m.name}：${m.reason}`), ['附花瓶：素材沒有提到'])
  assert.equal(check.keys.every((k) => k.filled), true)
})

test('buildCheck：缺項是三要素之一時，那一項標未填（LEAD-02）', () => {
  const missing = [{ field_code: 'money', name: '預算', lead_key: '預算', reason: '素材沒有提到' }]
  const check = buildCheck(defs, version({ lead_status: 'missing', missing, field_values: { ...FV, money: undefined } }))
  assert.equal(check.requiredFilled, 5)
  assert.deepEqual(check.keys.filter((k) => !k.filled).map((k) => k.name), ['預算'])
})

test('buildCheck：三要素的名稱讀設定檔的「標記」，換一份設定檔就換名稱，程式裡沒有寫死（CORE-01）', () => {
  const other = defs.map((d) => (d.lead_key === '窗口' ? { ...d, lead_key: '承辦' } : d.lead_key === '預算' ? { ...d, lead_key: '經費' } : d))
  assert.deepEqual(buildCheck(other, version()).keys.map((k) => k.name), ['承辦', '啟動時間', '經費'])
})

test('buildCheck：線索顯示「線索」；約值的日期與數字分開數，只算從素材來的約值，不重複算「整間」照抄的（REQ-08）', () => {
  const fv = {
    ...FV,
    when: field({ ...FV.when, approx: true }),
    area: field({ value: 35, approx: true, basis: 'copied', sources: [] }), // 照抄別欄的約值，不算
    cards: field({ value: 2, approx: true, basis: 'default' }), // 設定檔預設，不算
  }
  const check = buildCheck(defs, version({ field_values: fv }))
  assert.equal(check.lead.text, '線索')
  assert.equal(check.approxNumbers, 1)
  assert.equal(check.approxDates, 1)
})

test('buildCheck：擋住試算的原因（選項外的值被公式用到）照存好的列出來（REQ-14）', () => {
  const blockers = [{ field_code: 'kind', name: '花種', reason: '客戶的說法在選項外，而且試算公式會用到這一欄，要先歸類才能試算' }]
  const check = buildCheck(defs, version({ blockers }))
  assert.deepEqual(check.blockers, ['花種：客戶的說法在選項外，而且試算公式會用到這一欄，要先歸類才能試算'])
})

// ---------- 衝突清單（REQ-01、REQ-02）----------

const CONFLICTS = [
  {
    id: 'c-2', field_code: 'stems_total',
    candidates: [{ value: 80, raw: '八十通左右', approx: true, rule: 'source_priority', source: src('recording', '錄音_1.txt', '2026-10-08', '大概八十通左右') }],
    adopted: { value: 100, raw: '100 通', source: src('email', '信件_2.eml', '2026-10-12', '尖峰是 100 通') }, rule_text: 'source_priority',
  },
  {
    id: 'c-1', field_code: 'money',
    candidates: [{ value: 2000000, raw: '兩百萬', approx: false, rule: 'newer_date', source: src('note', '筆記_1.txt', '2026-10-09', '預算兩百萬') }],
    adopted: { value: 1500000, raw: '150 萬左右', source: src('note', '筆記_2.txt', '2026-10-10', '預算 150 萬左右') }, rule_text: 'newer_date',
  },
]

test('buildConflicts：採用值、捨棄值、檔名、日期、規則、兩邊原句都列出來（REQ-02）', () => {
  const list = buildConflicts(CONFLICTS, defs, DERIVED)
  const money = list.find((c) => c.code === 'money')
  assert.equal(money.title, '預算')
  assert.equal(money.adopted.text, '1,500,000 元')
  assert.equal(money.adopted.source, '筆記　筆記_2.txt　10/10')
  assert.equal(money.adopted.excerpt, '預算 150 萬左右')
  assert.equal(money.dropped.length, 1)
  assert.equal(money.dropped[0].text, '2,000,000 元')
  assert.equal(money.dropped[0].source, '筆記　筆記_1.txt　10/9')
  assert.equal(money.dropped[0].excerpt, '預算兩百萬')
  assert.equal(money.dropped[0].rule, '同一類素材，取日期較新的')
})

test('buildConflicts：合計組（不是需求欄位）用衍生計算的名稱；規則代碼換成白話（R-6、F-1）', () => {
  const group = buildConflicts(CONFLICTS, defs, DERIVED).find((c) => c.code === 'stems_total')
  assert.equal(group.title, '總束數')
  assert.equal(group.adopted.text, '100')
  assert.equal(group.dropped[0].text, '80（約）')
  assert.equal(group.dropped[0].rule, '來信優先於錄音，錄音優先於筆記')
})

test('buildConflicts：順序固定：照設定檔欄位順序，不在設定檔裡的排後面（NFR-01）', () => {
  assert.deepEqual(buildConflicts(CONFLICTS, defs, DERIVED).map((c) => c.code), ['money', 'stems_total'])
  assert.deepEqual(buildConflicts([...CONFLICTS].reverse(), defs, DERIVED).map((c) => c.code), ['money', 'stems_total'])
})

test('buildConflicts：不認得的規則代碼原樣顯示，不編白話；手動值的衝突也看得到', () => {
  const rows = [{ id: 'x', field_code: 'shop', candidates: [{ value: '別間', raw: '別間', rule: '業務手動填寫的值優先，新素材的說法列在這裡，請確認', source: src('email', '信件_3.eml', '2026-10-13', '別間花店') }, { value: 'x', rule: 'zzz' }], adopted: { value: '範例花店', raw: '範例花店', source: { file_name: '業務手動填寫', kind: 'manual', date: null, excerpt: '範例花店' } }, rule_text: '業務手動填寫' }]
  const [c] = buildConflicts(rows, defs, DERIVED)
  assert.equal(c.dropped[0].rule, '業務手動填寫的值優先，新素材的說法列在這裡，請確認')
  assert.equal(c.dropped[1].rule, 'zzz')
  assert.equal(c.adopted.source, '業務手動填寫')
})

test('buildConflicts：選項外的捨棄值顯示客戶原話（REQ-14）', () => {
  const rows = [{ id: 'x', field_code: 'kind', candidates: [{ value: null, raw: '向日葵加滿天星', rule: 'source_priority', source: src('note', 'n.txt', '2026-10-09', '向日葵加滿天星') }], adopted: { value: '玫瑰', raw: '玫瑰', source: src('email', 'e.eml', '2026-10-12', '玫瑰') }, rule_text: 'source_priority' }]
  assert.equal(buildConflicts(rows, defs, DERIVED)[0].dropped[0].text, '向日葵加滿天星')
})

// ---------- 異動紀錄（STG-03、DEMO-02）----------

test('buildHistory：確認、新版本、手動修改都寫成白話，帶操作的人與時間（STG-03）', () => {
  const audit = [
    { id: 4, entity: 'requirement_versions', action: 'status', from_value: 'pending', to_value: 'confirmed', detail: null, acting_person_id: 'p-sales', login_email: 'a@example.test', at: '2026-10-14T02:00:00+00:00' },
    { id: 3, entity: 'requirement_versions', action: 'edit', from_value: '1500000', to_value: '1600000', detail: { field_code: 'money', version_no: 3 }, acting_person_id: 'p-sales', login_email: 'a@example.test', at: '2026-10-14T01:00:00+00:00' },
    { id: 2, entity: 'requirement_versions', action: 'create', from_value: null, to_value: 'pending', detail: null, acting_person_id: null, login_email: null, at: '2026-10-13T01:00:00+00:00' },
  ]
  const rows = buildHistory(audit, people, defs)
  assert.equal(rows[0].actor, '範例業務')
  assert.equal(rows[0].text, '確認需求單（待確認 → 已確認）')
  assert.equal(rows[1].text, '修改「預算」：1,500,000 → 1,600,000')
  assert.equal(rows[2].actor, '系統')
  assert.equal(rows[2].text, '產生新版本需求單（待確認）')
  assert.equal(rows[0].at, '10/14 10:00')
})

test('buildHistory：照時間新到舊排列；不認得的紀錄照實寫，不丟掉；沒有身分時用登入信箱', () => {
  const audit = [
    { id: 1, entity: 'cases', action: 'owner', from_value: null, to_value: 'x', detail: null, acting_person_id: null, login_email: 'b@example.test', at: '2026-10-10T00:00:00+00:00' },
    { id: 2, entity: 'requirement_versions', action: 'create', from_value: null, to_value: 'pending', detail: null, acting_person_id: null, login_email: null, at: '2026-10-12T00:00:00+00:00' },
  ]
  const rows = buildHistory(audit, people, defs)
  assert.deepEqual(rows.map((r) => r.id), [2, 1])
  assert.equal(rows[1].actor, 'b@example.test')
  assert.equal(rows[1].text, 'cases／owner')
})

test('buildHistory：案件本身的建立與狀態變更也寫成白話（STG-03）', () => {
  const audit = [
    { id: 1, entity: 'cases', action: 'create', from_value: null, to_value: '進行中', detail: null, acting_person_id: null, login_email: null, at: '2026-10-10T00:00:00+00:00' },
    { id: 2, entity: 'cases', action: 'status', from_value: '進行中', to_value: '待補資料', detail: null, acting_person_id: null, login_email: null, at: '2026-10-11T00:00:00+00:00' },
  ]
  const rows = buildHistory(audit, people, defs)
  assert.equal(rows[0].text, '案件狀態：進行中 → 待補資料')
  assert.equal(rows[1].text, '建立案件')
})

test('buildHistory：階段標記與結案（未成交）也寫成白話，結案帶出原因（STG-01～STG-03）', () => {
  const audit = [
    { id: 1, entity: 'cases', action: 'stage', from_value: '提案', to_value: '範圍確認', detail: null, acting_person_id: 'p-sales', login_email: 'a@example.test', at: '2026-10-12T00:00:00+00:00' },
    { id: 2, entity: 'cases', action: 'status', from_value: '進行中', to_value: '未成交結案', detail: { close_reason: '預算不足' }, acting_person_id: 'p-sales', login_email: 'a@example.test', at: '2026-10-13T00:00:00+00:00' },
  ]
  const rows = buildHistory(audit, people, defs)
  assert.equal(rows[0].text, '案件狀態：進行中 → 未成交結案（原因：預算不足）')
  assert.equal(rows[1].text, '階段：提案 → 範圍確認')
})

test('buildHistory：報價單的建立與狀態變更也寫成白話，狀態用 W07 同一份中文（STG-03、APV-05）', () => {
  const audit = [
    { id: 1, entity: 'quotes', action: 'create', from_value: null, to_value: 'draft', detail: null, acting_person_id: null, login_email: null, at: '2026-10-12T00:00:00+00:00' },
    { id: 2, entity: 'quotes', action: 'status', from_value: 'submitted', to_value: 'approved', detail: null, acting_person_id: 'p-sales', login_email: 'a@example.test', at: '2026-10-13T00:00:00+00:00' },
    { id: 3, entity: 'quotes', action: 'status', from_value: 'approved', to_value: 'mystery', detail: null, acting_person_id: 'p-sales', login_email: 'a@example.test', at: '2026-10-14T00:00:00+00:00' },
  ]
  const rows = buildHistory(audit, people, defs)
  assert.equal(rows[0].text, '報價單狀態：已核准 → mystery') // 不認得的狀態照實寫
  assert.equal(rows[1].text, '報價單狀態：送核中 → 已核准')
  assert.equal(rows[2].text, '建立報價單（草稿）')
})

// ---------- 確認與鎖（REQ-11、FLOW-03）----------

test('lockText：試算鎖住的原因逐項說白話，沒有原因時說已解鎖（REQ-11、REQ-14、INV-3）', () => {
  assert.deepEqual(lockText({ ready: true, reasons: [] }), { locked: false, text: '可以試算：需求單已確認、是線索、沒有擋住的選項外的值' })
  const locked = lockText({ ready: false, reasons: ['not_confirmed', 'not_lead', 'blocked'] })
  assert.equal(locked.locked, true)
  assert.match(locked.text, /還沒確認/)
  assert.match(locked.text, /待補資料/)
  assert.match(locked.text, /選項外/)
  assert.match(lockText({ ready: false, reasons: ['no_requirement'] }).text, /還沒有需求單/)
  assert.equal(lockText(null).locked, true)
})

test('confirmedText：已確認顯示確認人、時間、版本；待確認顯示待確認（REQ-11、STG-03）', () => {
  assert.equal(confirmedText(version({ status: 'confirmed', confirmed_by_person_id: 'p-sales', confirmed_at: '2026-10-14T02:00:00+00:00' }), people), '已由範例業務於 10/14 10:00 確認（v3）')
  assert.equal(confirmedText(version(), people), '待確認（v3）')
})

test('versionLabel：版本下拉選單的文字', () => {
  assert.equal(versionLabel(version({ status: 'confirmed' })), 'v3　已確認')
  assert.equal(versionLabel(version({ version_no: 2 })), 'v2　待確認')
})

// ---------- 整個畫面（PERM-03、REQ-11）----------

const base = (extra = {}) => ({
  caseRow, people, versions: [version()], versionNo: null, config: CONFIG, conflicts: CONFLICTS, materials: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }], audit: [],
  ready: { ready: false, version_id: 'v-3', reasons: ['not_confirmed'] }, whoPersonId: 'p-sales', role: 'sales', ...extra,
})

test('buildW04View：負責業務看最新版可以修改、確認；表頭、版本、素材份數、設定版本都帶出來', () => {
  const v = buildW04View(base())
  assert.equal(v.state, 'ok')
  assert.equal(v.case.owner_name, '範例業務')
  assert.equal(v.case.stage, '提案')
  assert.equal(v.configLabel, '範例設定 v2')
  assert.equal(v.materialCount, 3)
  assert.equal(v.version.version_no, 3)
  assert.equal(v.version.status, 'pending')
  assert.equal(v.canEdit, true)
  assert.equal(v.canConfirm, true)
  assert.equal(v.readOnlyReason, null)
  assert.equal(v.lock.locked, true)
  assert.equal(v.groups.length, 4)
  assert.equal(v.conflicts.length, 2)
})

test('buildW04View：業務主管與總經理只能看，不能修改、不能確認（PERM-03、PERM-04）', () => {
  for (const role of ['manager', 'gm']) {
    const v = buildW04View(base({ role, whoPersonId: 'p-boss' }))
    assert.equal(v.canEdit, false, role)
    assert.equal(v.canConfirm, false, role)
    assert.match(v.readOnlyReason, /只能查看/)
  }
})

test('buildW04View：不是負責業務的業務不能改；待指派的案件沒有人能改（PERM-03）', () => {
  const other = buildW04View(base({ whoPersonId: 'p-other' }))
  assert.equal(other.canEdit, false)
  assert.match(other.readOnlyReason, /負責業務/)
  const unassigned = buildW04View(base({ caseRow: { ...caseRow, owner_person_id: null } }))
  assert.equal(unassigned.canEdit, false)
  assert.match(unassigned.readOnlyReason, /還沒有指派/)
})

test('buildW04View：看舊版本只能看，不能改、不能確認（R-9）', () => {
  const v = buildW04View(base({ versions: [version(), version({ id: 'v-2', version_no: 2, status: 'confirmed', confirmed_by_person_id: 'p-sales', confirmed_at: '2026-10-14T02:00:00+00:00' })], versionNo: 2 }))
  assert.equal(v.version.version_no, 2)
  assert.equal(v.version.isLatest, false)
  assert.equal(v.canEdit, false)
  assert.equal(v.canConfirm, false)
  assert.match(v.readOnlyReason, /舊版本/)
  assert.deepEqual(v.versionOptions.map((o) => o.value), [3, 2])
})

test('buildW04View：已確認的最新版不能再按確認；改了內容會是新版本待確認（REQ-11、FLOW-03）', () => {
  const confirmed = version({ status: 'confirmed', confirmed_by_person_id: 'p-sales', confirmed_at: '2026-10-14T02:00:00+00:00' })
  const v = buildW04View(base({ versions: [confirmed], ready: { ready: true, version_id: 'v-3', reasons: [] } }))
  assert.equal(v.canConfirm, false)
  assert.equal(v.canEdit, true) // 還可以改：改了就存成新版本、回到待確認
  assert.equal(v.lock.locked, false)
  assert.match(v.confirmedText, /已由範例業務/)
})

test('buildW04View：確認和試算分開（Q-071-4 選 A）：待補資料的版本可以確認，但試算還鎖著', () => {
  const v = buildW04View(base({ versions: [version({ lead_status: 'missing' })] }))
  assert.equal(v.canConfirm, true)
  assert.equal(v.lock.locked, true)
})

test('buildW04View：還沒有需求單時回「素材還沒整理」狀態，只有負責業務能按整理（設計「其他狀態」）', () => {
  const v = buildW04View(base({ versions: [], conflicts: [], ready: { ready: false, version_id: null, reasons: ['no_requirement'] }, config: null }))
  assert.equal(v.state, 'empty')
  assert.equal(v.canBuild, true)
  assert.equal(v.groups, undefined)
  assert.equal(buildW04View(base({ versions: [], config: null, role: 'manager', whoPersonId: 'p-boss' })).canBuild, false)
})

test('buildW04View：同樣的輸入結果完全一樣（NFR-01）', () => {
  assert.deepEqual(buildW04View(base()), buildW04View(base()))
})

test('buildW04View：找不到設定檔時不編欄位，回報讀不到設定', () => {
  const v = buildW04View(base({ config: null }))
  assert.equal(v.state, 'no_config')
})

// ---------- 儲存修改（CORE-03）----------

test('changesFrom：只送有改的欄位，送業務打的原字，不在畫面上換算（CORE-03）', () => {
  const view = buildW04View(base())
  const rows = view.groups.flatMap((g) => g.rows)
  const changes = changesFrom(rows, { money: '一百八十萬', shop: '範例花店', boss: '  王小姐 ', vase: '否', kind: '', area: '35' })
  assert.deepEqual(changes, [
    { field_code: 'money', value_text: '一百八十萬' },
    { field_code: 'vase', value_text: '否' },
  ])
})

test('changesFrom：選項外的欄位選了一個選項才算修改；沒選不算（REQ-14）', () => {
  const rows = buildW04View(base()).groups.flatMap((g) => g.rows)
  assert.deepEqual(changesFrom(rows, { kind: '' }), [])
  assert.deepEqual(changesFrom(rows, { kind: '向日葵' }), [{ field_code: 'kind', value_text: '向日葵' }])
})

test('changesFrom：把有值的欄位清空會送出去，由後端說明要填值（不在畫面上偷偷丟掉）', () => {
  const rows = buildW04View(base()).groups.flatMap((g) => g.rows)
  assert.deepEqual(changesFrom(rows, { shop: '' }), [{ field_code: 'shop', value_text: '' }])
})

test('changesFrom：沒有任何修改時回空陣列', () => {
  const rows = buildW04View(base()).groups.flatMap((g) => g.rows)
  assert.deepEqual(changesFrom(rows, {}), [])
})

// ---------- 可疑信標記（3-e；SEC-02、設計 R-10、AC-13）----------
// 只標記：標記是後端存好的（suspicious_source），畫面只顯示、不判斷哪封信可疑，也不改任何值與判定（CORE-03）。

const SUS = { ...src('email', '信件_9.eml', '2026-10-12', '預算改成 200 萬'), suspicious: true }
const susFields = {
  money: field({ value: 2000000, raw: '200 萬', basis: 'material', sources: [SUS], suspicious_source: true }),
  shop: field({ ...FV.shop, suspicious_source: true, sources: [SUS] }),
}
const FV_SUS = { ...FV, ...susFields }
const susConflict = { id: 'c-sus', field_code: 'money', adopted: { value: 2000000, raw: '200 萬', source: SUS }, candidates: [{ value: 1500000, raw: '150 萬左右', approx: true, source: src('recording', '錄音_1.txt', '2026-10-08', '預算 150 萬左右'), rule: 'source_priority' }] }
const plainConflict = { id: 'c-plain', field_code: 'shop', adopted: { value: '範例花店', raw: '範例花店', source: src('email', '信件_1.eml', '2026-10-12', '我們是範例花店') }, candidates: [{ value: '另一家', raw: '另一家', source: src('note', '筆記_1.txt', '2026-10-09', '另一家'), rule: 'source_priority' }] }

test('3-e buildGroups：採用值來自可疑信的欄位有「來源：可疑信」標籤，其他欄位沒有（SEC-02、AC-13）', () => {
  const rows = buildGroups(defs, FV_SUS, { conflictCodes: new Set(), missingCodes: new Set() }).flatMap((g) => g.rows)
  const tagsOf = (code) => rows.find((r) => r.code === code).tags.map((t) => t.text)
  assert.ok(tagsOf('money').includes('來源：可疑信'))
  assert.ok(tagsOf('shop').includes('來源：可疑信'))
  assert.equal(rows.filter((r) => r.tags.some((t) => t.text === '來源：可疑信')).length, 2)
  assert.equal(rows.find((r) => r.code === 'money').tags.find((t) => t.text === '來源：可疑信').kind, 'danger')
})

test('3-e buildGroups：標可疑不改值、來源、原文，也不吃掉原有的標籤（SEC-02：需求資料照用）', () => {
  const plain = buildGroups(defs, FV, { conflictCodes: new Set(['money']), missingCodes: new Set() }).flatMap((g) => g.rows)
  const flagged = buildGroups(defs, { ...FV, money: { ...FV.money, suspicious_source: true } }, { conflictCodes: new Set(['money']), missingCodes: new Set() }).flatMap((g) => g.rows)
  const a = plain.find((r) => r.code === 'money')
  const b = flagged.find((r) => r.code === 'money')
  assert.deepEqual({ ...b, tags: [] }, { ...a, tags: [] })
  assert.deepEqual(b.tags.map((t) => t.text).filter((x) => x !== '來源：可疑信'), a.tags.map((t) => t.text))
})

test('3-e buildGroups：舊的需求單沒有 suspicious_source 這欄，一律不標（NFR-01）', () => {
  const old = Object.fromEntries(Object.entries(FV).map(([k, v]) => [k, (({ suspicious_source: _s, ...rest }) => rest)(v)]))
  const rows = buildGroups(defs, old, {}).flatMap((g) => g.rows)
  assert.equal(rows.some((r) => r.tags.some((t) => t.text === '來源：可疑信')), false)
})

test('3-e buildCheck：列出來自可疑信的欄位件數，判定與缺項不變（SEC-02）', () => {
  const plain = buildCheck(defs, version())
  const flagged = buildCheck(defs, version({ field_values: { ...FV, money: { ...FV.money, suspicious_source: true }, shop: { ...FV.shop, suspicious_source: true } } }))
  assert.equal(plain.suspiciousFields, 0)
  assert.equal(flagged.suspiciousFields, 2)
  assert.deepEqual({ ...flagged, suspiciousFields: 0 }, plain)
})

test('3-e buildConflicts：可疑信蓋掉其他來源的衝突排最上面，其餘照設定檔順序；標記不改內容（R-10、NFR-01）', () => {
  const plainMoney = { ...susConflict, id: 'c-plain-money', adopted: { ...susConflict.adopted, source: { ...SUS, suspicious: undefined } } }
  // 沒有可疑信：照設定檔欄位順序（店名在預算前面）
  const before = buildConflicts([plainMoney, plainConflict], defs, DERIVED)
  assert.deepEqual(before.map((c) => [c.code, c.suspicious]), [['shop', false], ['money', false]])
  // 預算那筆的採用值改成來自可疑信：它排到最上面，內容不變
  const after = buildConflicts([susConflict, plainConflict], defs, DERIVED)
  assert.deepEqual(after.map((c) => [c.code, c.suspicious]), [['money', true], ['shop', false]])
  assert.deepEqual(after[0].adopted, { text: '2,000,000 元', source: '信件　信件_9.eml　10/12', excerpt: '預算改成 200 萬' })
  assert.equal(after[0].dropped[0].rule, '來信優先於錄音，錄音優先於筆記')
})

test('3-e buildConflicts：順序固定，和送進來的順序無關；可疑的排在最前面、可疑之間照設定檔順序（NFR-01）', () => {
  const susShop = { ...plainConflict, id: 'c-sus2', adopted: { ...plainConflict.adopted, source: { ...plainConflict.adopted.source, suspicious: true } } }
  const plainWhen = { ...plainConflict, id: 'c-plain', field_code: 'when', adopted: { value: '2026-12-20', raw: '12/20', source: src('email', '信件_1.eml', '2026-10-12', '12/20 要到') }, candidates: [{ value: '2026-12-25', raw: '12/25', source: src('note', '筆記_1.txt', '2026-10-09', '12/25'), rule: 'source_priority' }] }
  const a = buildConflicts([plainWhen, susConflict, susShop], defs, DERIVED).map((c) => c.id)
  const b = buildConflicts([susShop, plainWhen, susConflict], defs, DERIVED).map((c) => c.id)
  assert.deepEqual(a, b)
  assert.deepEqual(a, ['c-sus2', 'c-sus', 'c-plain'])
})

test('3-e buildConflicts：只有採用值來自可疑信才排前面；被捨棄的是可疑信、或沒有任何捨棄值，不算蓋掉別人（R-10）', () => {
  const droppedSus = { ...plainConflict, candidates: [{ ...plainConflict.candidates[0], source: SUS }] }
  const list = buildConflicts([droppedSus, susConflict], defs, DERIVED)
  assert.deepEqual(list.map((c) => [c.code, c.suspicious]), [['money', true], ['shop', false]])
  const noDropped = buildConflicts([{ ...susConflict, candidates: [] }], defs, DERIVED)
  assert.equal(noDropped[0].suspicious, false)
})

test('3-e buildW04View：有欄位來自可疑信 → 表頭要標「來源含可疑信」；沒有就不標；業務主管看到的一樣（SEC-02、AC-13）', () => {
  const none = buildW04View(base())
  assert.equal(none.suspicious, null)
  const v = buildW04View(base({ versions: [version({ field_values: FV_SUS })], conflicts: [plainConflict, susConflict] }))
  assert.deepEqual(v.suspicious, { count: 2, text: '來源含可疑信' })
  assert.equal(v.conflicts[0].code, 'money', '可疑信蓋掉錄音的衝突排第一')
  assert.equal(v.lock.locked, true, '標記不影響試算的鎖')
  assert.equal(v.canConfirm, true, '標記不影響確認')
  assert.deepEqual(buildW04View(base({ role: 'manager', whoPersonId: 'p-boss', versions: [version({ field_values: FV_SUS })] })).suspicious, { count: 2, text: '來源含可疑信' })
})

test('3-e buildW04View：看舊版本時，表頭照那一版的欄位判斷（SEC-02）', () => {
  const old = version({ id: 'v-2', version_no: 2, field_values: FV })
  const latest = version({ field_values: FV_SUS })
  assert.equal(buildW04View(base({ versions: [latest, old], versionNo: 2 })).suspicious, null)
  assert.equal(buildW04View(base({ versions: [latest, old], versionNo: 3 })).suspicious.count, 2)
})

// ---------- 程式裡沒有寫死產業或欄位代碼（CORE-01、INV-5）----------

test('view-core.js 沒有產業名稱，也沒有設定檔的欄位代碼或三要素名稱（CORE-01）', async () => {
  const { readFile } = await import('node:fs/promises')
  const text = await readFile(new URL('./view-core.js', import.meta.url), 'utf8')
  for (const word of ['裝修', '客服', '活動', '展覽', '窗口', '預算', '啟動時間', 'budget', 'contact', 'peak_total']) {
    assert.ok(!text.includes(word), `view-core.js 不應該出現「${word}」`)
  }
})

test('buildHistory：登記回覆和電話補件寫成白話，看得到回覆日和通話內容（FUP-03、FUP-07、STG-06）', () => {
  const base = { from_value: null, to_value: null, detail: null, acting_person_id: 'p-sales', login_email: null }
  const rows = buildHistory([
    { ...base, id: 2, entity: 'case', action: 'followup_phone_recorded', detail: { note: '窗口說週五給信箱' }, at: '2026-10-14T02:00:00+00:00' },
    { ...base, id: 1, entity: 'followup', action: 'followup_reply_recorded', to_value: '2026-10-14', at: '2026-10-14T01:00:00+00:00' },
  ], people, defs)
  assert.deepEqual(rows.map((row) => row.text), ['電話補件通話紀錄：窗口說週五給信箱', '登記客戶回覆（回覆日 2026-10-14）'])
})

