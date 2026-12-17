// 測試需求單的檢查（步驟 5 的前置；CALC-05、AC-02）。執行：node --test tests/
// 只檢查測試需求單這些檔案本身，不做試算；試算的測試在步驟 5（5-a）。
// - tests/fixtures/calc/：算例 A、B（試算說明 §6、§7），沒有素材與客戶資料，進 repo。
// - _private/測試需求單/AC-02/：AC-02 各案（有案件名稱），只在組員電腦、不進 repo（TECH-03）；找不到就跳過。
// 欄位代碼要和 _private/設定檔/ 的產業設定檔一致（CORE-01）；找不到設定檔就跳過這一項。
// 格式說明：tests/fixtures/calc/README.md
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readXlsx } from './helpers/read-xlsx.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const repoDir = join(root, 'tests', 'fixtures', 'calc')
const privateDir = join(root, '_private', '測試需求單', 'AC-02')
const configDir = join(root, '_private', '設定檔')

const jsonFiles = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [])
const load = (dir, f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v)

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

// 每一份都要有的內容（格式見 README）
function checkShape(fx, name) {
  for (const key of ['id', 'title', 'config_file', 'source', 'expected_source']) {
    assert.ok(typeof fx[key] === 'string' && fx[key].trim(), `${name}：缺少「${key}」`)
  }
  assert.equal(`${fx.id}.json`, name, `${name}：id 要和檔名相同`)
  for (const key of ['field_values', 'field_sources', 'expected']) {
    assert.ok(isObject(fx[key]), `${name}：「${key}」要是物件`)
  }
  if ('not_given' in fx) assert.ok(isObject(fx.not_given), `${name}：「not_given」要是物件`)
  for (const key of ['derived', 'items']) {
    if (key in fx.expected) assert.ok(isObject(fx.expected[key]), `${name}：expected.${key} 要是物件`)
  }
  // AC-02 與算例都至少寫了建議報價與公司底價（PRD AC-02、CALC-05）
  for (const key of ['suggested_price', 'floor_price']) {
    assert.ok(isNumber(fx.expected[key]), `${name}：expected 缺少「${key}」`)
  }
  // 欄位值不推算、不留空（設計 INV-3）：每個值都要有原文出處，出處也不能多出沒有值的欄位
  for (const [code, value] of Object.entries(fx.field_values)) {
    assert.ok(value !== null && value !== undefined && value !== '', `${name}：欄位「${code}」是空的；文件沒寫的放 not_given`)
    assert.ok(typeof fx.field_sources[code] === 'string' && fx.field_sources[code].trim(), `${name}：欄位「${code}」沒有出處`)
  }
  for (const code of Object.keys(fx.field_sources)) {
    assert.ok(code in fx.field_values, `${name}：出處寫了「${code}」，但 field_values 沒有這個欄位`)
  }
  for (const code of Object.keys(fx.not_given || {})) {
    assert.ok(!(code in fx.field_values), `${name}：「${code}」同時出現在 field_values 和 not_given`)
  }
  // 預期值只放文件寫出的數字（設計 INV-1）：有寫的就要是數字
  const { derived = {}, items = {}, ...totals } = fx.expected
  for (const [k, v] of Object.entries({ ...derived, ...items, ...totals })) {
    assert.ok(isNumber(v), `${name}：預期值「${k}」不是數字`)
  }
}

// 用到的代碼都要在設定檔裡，值的寫法要符合欄位型別（CORE-01；試算說明 §4）
function checkCodes(fx, name) {
  const book = readXlsx(join(configDir, fx.config_file))
  const codes = (sheet) => new Set(book[sheet].filter((r) => r.row > 1).map((r) => r.cells.A).filter(Boolean))
  // 需求欄位：A 欄位代碼、D 型別、F 選項（用「／」分隔）
  const fields = new Map(book['需求欄位'].filter((r) => r.row > 1 && r.cells.A).map((r) => [r.cells.A, r.cells]))
  for (const code of [...Object.keys(fx.field_values), ...Object.keys(fx.not_given || {})]) {
    assert.ok(fields.has(code), `${name}：「${code}」不在 ${fx.config_file} 的需求欄位`)
  }
  for (const [code, value] of Object.entries(fx.field_values)) {
    const { D: type, F: options } = fields.get(code)
    if (type === '選項') {
      const list = String(options || '').split('／')
      assert.ok(list.includes(value), `${name}：「${code}」的值「${value}」不在設定檔選項（${options}）`)
    } else if (type === '是否') {
      assert.ok(value === 0 || value === 1, `${name}：「${code}」是是否型，只能是 1 或 0`)
    } else if (type === '數字') {
      assert.ok(isNumber(value), `${name}：「${code}」是數字型，值不是數字`)
    } else if (type === '日期') {
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)), `${name}：「${code}」是日期型，要寫成 YYYY-MM-DD`)
    }
  }
  const derived = codes('衍生計算')
  for (const code of Object.keys(fx.expected.derived || {})) {
    assert.ok(derived.has(code), `${name}：「${code}」不在 ${fx.config_file} 的衍生計算`)
  }
  const items = codes('計價項目')
  for (const code of Object.keys(fx.expected.items || {})) {
    assert.ok(items.has(code), `${name}：「${code}」不在 ${fx.config_file} 的計價項目`)
  }
}

test('repo 裡有算例 A、B 兩份測試需求單（CALC-05）', () => {
  const files = jsonFiles(repoDir)
  assert.deepEqual(files, ['example-a.json', 'example-b.json'])
})

// 只擋得到信箱與案件編號這兩種固定格式；公司名、人名靠放檔前人工檢查（README）
test('repo 裡的測試需求單沒有信箱與案件編號（TECH-03；設計 INV-2）', () => {
  for (const f of readdirSync(repoDir)) {
    const text = readFileSync(join(repoDir, f), 'utf8')
    assert.ok(!/[\w.+-]+@[\w-]+\.[\w.]+/.test(text), `${f} 出現信箱`)
    assert.ok(!/[A-Z]{2}-\d{4}-\d{3}/.test(text), `${f} 出現案件編號`)
  }
})

for (const [label, dir] of [['repo', repoDir], ['_private AC-02', privateDir]]) {
  const files = jsonFiles(dir)
  const skip = files.length ? false : `沒有 ${label} 的測試需求單（_private/ 只在組員電腦）`
  test(`${label} 的測試需求單：格式完整、每個值都有出處`, { skip }, () => {
    for (const f of files) checkShape(load(dir, f), f)
  })
  test(`${label} 的測試需求單：用到的代碼都在產業設定檔`, { skip: skip || (existsSync(configDir) ? false : '沒有 _private/設定檔/') }, () => {
    for (const f of files) checkCodes(load(dir, f), f)
  })
}
