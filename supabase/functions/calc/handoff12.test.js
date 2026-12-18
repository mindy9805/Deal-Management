// 接起來（需求單 → 試算）：12 件新案走「步驟 3 的規則程式產生需求單 → 判定 → 步驟 5 試算」（REQ-11、CALC-01、AC-01～AC-03）。
// 需求單的內容用人工標註（不連 AI）；公司、案件名稱與預期值只在執行時從 _private/ 讀，不寫進 repo（TECH-03）。
// 預期值照 _private/測試需求單/AC-02/，不得修改；對不上就停下來列出中間值（CLAUDE.md）。
// _private/ 只在組員電腦，沒有就跳過（CI 也跳過）。
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { parseConfigBook } from '../config-import/config-book.js'
import { buildRequirement } from '../requirement/rules/build.js'
import { buildSchema } from '../requirement/rules/config.js'
import { judge } from '../requirement/rules/lead.js'
import { applyChanges } from '../requirement/rules/manual.js'
import { levelOf, runCalc } from './engine.js'

const root = fileURLToPath(new URL('../../../_private/', import.meta.url))
const annotation = join(root, '測試需求單/步驟3/cases.mjs')
const fillFile = join(root, '測試需求單/步驟3/handoff-fill.json')
const ac02Dir = join(root, '測試需求單/AC-02')
const skip = process.env.CI === 'true'
  ? 'CI 不執行素材案件'
  : ![annotation, fillFile, ac02Dir, join(root, '設定檔')].every((p) => existsSync(p)) && '沒有 _private/ 的人工標註、補欄位值、AC-02 或設定檔（只在組員電腦）'

test('12 件新案：需求單接到試算（REQ-11、CALC-01、AC-01～AC-03）', { skip }, async (t) => {
  const cases = (await import(pathToFileURL(annotation).href)).default
  const fill = JSON.parse(readFileSync(fillFile, 'utf8'))
  const ac02 = new Map(readdirSync(ac02Dir).filter((n) => n.endsWith('.json'))
    .map((n) => JSON.parse(readFileSync(join(ac02Dir, n), 'utf8'))).map((c) => [c.id, c]))
  const thresholds = { margin_min: '0.15', gross_limit: 2000000 } // APV-02
  const levelFor = (r) => levelOf({ price: r.suggested_price, costPlusMgmt: r.cost_plus_mgmt, floorPrice: r.floor_price, thresholds }).level
  const verdicts = { lead: 0, incomplete: 0 }
  let priced = 0

  assert.equal(cases.length, 12)
  for (const k of cases) {
    await t.test(k.name, () => {
      const book = parseConfigBook(toBook(readXlsx(join(root, '設定檔', k.config))))
      assert.deepEqual(book.errors, [])
      const content = book.content
      const built = buildRequirement({
        content,
        materials: k.materials.map((m) => ({ id: m.path, kind: m.kind, file_name: m.file_name, date: m.date, candidates: m.candidates })),
      })
      const lead = built.verdict === 'lead'
      verdicts[lead ? 'lead' : 'incomplete'] += 1

      let fields = built.fields
      if (fill[k.name]) {
        assert.equal(lead, false, '只有待補案件需要補欄位')
        const changes = Object.entries(fill[k.name]).map(([field_code, value_text]) => ({ field_code, value_text }))
        const changed = applyChanges(buildSchema(content), fields, changes, { baseDate: '2026-10-14' })
        assert.ok(changed.ok, JSON.stringify(changed.errors))
        fields = changed.fields
        const after = judge(buildSchema(content), fields)
        assert.equal(after.verdict, 'lead', `補完仍缺：${after.missing.map((m) => m.field_code)}`)
        assert.deepEqual(after.blockers, [])
      }

      const want = ac02.get(k.name)
      if (!want) {
        assert.equal(lead, false, '沒有 AC-02 預期值的只能是待補案件（試算鎖住）')
        return
      }
      assert.equal(k.config, want.config_file)
      const got = runCalc({ content, fieldValues: fields })
      assert.ok(got.ok, JSON.stringify(got.error))
      assert.equal(got.suggested_price, want.expected.suggested_price, '建議報價')
      assert.equal(got.floor_price, want.expected.floor_price, '公司底價')
      if (want.expected.price_with_tax !== undefined) assert.equal(got.price_with_tax, want.expected.price_with_tax, '含稅總價')
      // AC-03：核准層級要和「照 AC-02 測試需求單」算的一樣（那一份由 private-cases.test.js 對驗收對照表）
      assert.equal(levelFor(got), levelFor(runCalc({ content, fieldValues: want.field_values })), '核准層級')
      priced += 1
    })
  }
  assert.deepEqual(verdicts, { lead: 7, incomplete: 5 }) // AC-01
  assert.equal(priced, 11)
})
