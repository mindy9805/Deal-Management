// 算例 A、B：程式結果要和試算說明 §6、§7 完全一致（CALC-05、CALC-01～CALC-03）。執行：node --test
// 預期值在 tests/fixtures/calc/example-*.json，不得修改；對不上就是程式錯（CLAUDE.md）。
// 產業設定檔只在 _private/設定檔/（不進 repo，TECH-03、SOP 1-d）：組員電腦沒有就跳過；
// CI 由 GitHub 密鑰還原設定檔（Q-067-2 選 C），所以 CI 上（CI=true）沒有設定檔要算失敗，不能跳過。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { parseConfigBook } from '../config-import/config-book.js'
import { runCalc } from './engine.js'

const fixtureDir = fileURLToPath(new URL('../../../tests/fixtures/calc/', import.meta.url))
const configDir = fileURLToPath(new URL('../../../_private/設定檔/', import.meta.url))
const inCI = Boolean(process.env.CI)

for (const id of ['example-a', 'example-b']) {
  const fx = JSON.parse(readFileSync(join(fixtureDir, `${id}.json`), 'utf8'))
  const configPath = join(configDir, fx.config_file)
  const missing = !existsSync(configPath)

  if (missing && inCI) {
    test(`${fx.title}：CI 上找不到產業設定檔（要從 GitHub 密鑰還原到 _private/設定檔/）`, () => {
      assert.fail(`找不到 _private/設定檔/${fx.config_file}`)
    })
    continue
  }

  test(`${fx.title}：每個中間值與金額都和試算說明一致（CALC-05）`, { skip: missing && '沒有 _private/設定檔/（只在組員電腦）' }, () => {
    const parsed = parseConfigBook(toBook(readXlsx(configPath)))
    assert.deepEqual(parsed.errors, [], '產業設定檔沒通過匯入檢查')
    const r = runCalc({ content: parsed.content, fieldValues: fx.field_values })
    assert.equal(r.ok, true, `試算失敗：${JSON.stringify(r.error)}`)

    const e = fx.expected
    // 衍生值不四捨五入（R-1）；比對數值
    const derived = Object.fromEntries(r.derived.map((d) => [d.code, Number(d.value)]))
    for (const [code, want] of Object.entries(e.derived)) assert.equal(derived[code], want, `衍生值 ${code}`)
    // 各計價項目四捨五入到元（試算說明 §2）
    const items = Object.fromEntries(r.items.map((it) => [it.code, it.amount]))
    for (const [code, want] of Object.entries(e.items)) assert.equal(items[code], want, `計價項目 ${code}`)

    assert.equal(r.cost, e.cost, '成本')
    assert.equal(r.mgmt_fee, e.mgmt_fee, '管理費')
    assert.equal(r.cost_plus_mgmt, e.cost_plus_mgmt, '成本＋管理費')
    assert.equal(r.suggested_price, e.suggested_price, '建議報價')
    assert.equal(r.floor_price, e.floor_price, '公司底價')
    assert.equal(r.price_with_tax, e.price_with_tax, '含稅總價')
    assert.equal(Number(r.margin_pct_1dp), e.margin_pct_1dp, '毛利率（小數一位）')
  })

  if (id === 'example-a') {
    test('算例 A 加入 3,000 元手動項目後重算（QUOTE-02）', { skip: missing }, () => {
      const { content } = parseConfigBook(toBook(readXlsx(configPath)))
      const manual = { key: 'extra-test', name: '加購項目', amount: 3000, author_person_id: 'test-owner' }
      const result = runCalc({ content, fieldValues: fx.field_values, manualItems: [manual] })
      assert.equal(result.ok, true, JSON.stringify(result.error))
      // 管理費 53,550 × 12% = 6,426，成本＋管理費 59,976。
      assert.equal(result.cost, 53550)
      assert.equal(result.mgmt_fee, 6426)
      assert.equal(result.suggested_price, 85680)
      assert.equal(result.floor_price, 73141)
      assert.equal(result.price_with_tax, 89964)
      assert.equal(result.items.at(-1).author_person_id, manual.author_person_id)
      assert.equal(result.items.at(-1).manual, true)
    })
  }
}
