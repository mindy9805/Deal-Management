// 12 案驗收（AC-1；PRD AC-01、REQ-02、REQ-08；設計「12 案的預期結果」）。
// 人工標註（AI 應該抄出哪些句子）與預期結果放在 _private/測試需求單/步驟3/cases.mjs，只在組員電腦、不進 git（TECH-03）；
// 沒有 _private/ 時整份跳過。這個檔案不放任何素材內容、公司名或人名。
// 3-a 用人工標註，只證明規則程式正確，不證明 AI 抄得對（AI 要看 3-b 的 AC-6）。
// 對不上時停下來列中間值，不改預期結果（CLAUDE.md）。執行：node --test
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readXlsx, toBook } from '../../../../tests/helpers/read-xlsx.js'
import { parseConfigBook } from '../../config-import/config-book.js'
import { buildRequirement } from './build.js'

const root = fileURLToPath(new URL('../../../../_private/', import.meta.url))
const annotation = join(root, '測試需求單/步驟3/cases.mjs')
const configDir = join(root, '設定檔')
const materialDir = join(root, '素材')
const skip = !existsSync(annotation) || !existsSync(configDir) || !existsSync(materialDir) ? '沒有 _private/ 的人工標註、設定檔或素材（只在組員電腦）' : false

// 讀素材全文：信件解碼；寄件者網址也算素材內容（信箱常只在信頭）
function readMaterial(path) {
  const raw = readFileSync(join(materialDir, path), 'utf8')
  if (!path.endsWith('.eml')) return raw
  const [head, ...rest] = raw.split(/\r?\n\r?\n/)
  let body = rest.join('\n\n')
  if (/base64/i.test(head)) body = Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8')
  const headers = head.replace(/\r?\n[ \t]+/g, ' ').replace(/=\?utf-8\?b\?([^?]+)\?=/gi, (_, b) => Buffer.from(b, 'base64').toString('utf8'))
  return `${headers}\n\n${body}`
}

const configs = new Map()
const loadConfig = (file) => {
  if (!configs.has(file)) {
    const r = parseConfigBook(toBook(readXlsx(join(configDir, file))))
    assert.deepEqual(r.errors, [], `${file} 設定檔檢查沒過`)
    configs.set(file, r.content)
  }
  return configs.get(file)
}

const cases = skip ? [] : (await import(pathToFileURL(annotation).href)).default
const results = new Map()

function run(k) {
  if (!results.has(k.name)) {
    const materials = k.materials.map((m) => ({ id: m.path, kind: m.kind, file_name: m.file_name, date: m.date, candidates: m.candidates }))
    results.set(k.name, buildRequirement({ content: loadConfig(k.config), materials }))
  }
  return results.get(k.name)
}

test('人工標註：每句原句都逐字出現在素材裡，值的字出現在原句裡（INV-2、R-2）', { skip }, () => {
  assert.equal(cases.length, 12)
  for (const k of cases) {
    for (const m of k.materials) {
      const text = readMaterial(m.path)
      for (const cd of m.candidates) {
        assert.ok(text.includes(cd.excerpt), `[${k.name}] ${m.file_name} 找不到原句：${cd.excerpt}`)
        const isOption = cd.choice && cd.choice !== 'none'
        if (!isOption) assert.ok(cd.excerpt.includes(cd.value_text), `[${k.name}] 值的字不在原句裡：${cd.value_text}`)
        for (const s of cd.shares || []) assert.ok(text.includes(s.text), `[${k.name}] 比例原句找不到：${s.text}`)
      }
    }
  }
})

for (const k of cases) {
  test(`${k.name}：判定、缺項、衝突、約值、選項外、關鍵值都和預期相同（AC-1）`, { skip }, () => {
    const r = run(k)
    const e = k.expect
    assert.equal(r.verdict, e.verdict, `判定；缺項實際：${r.missing.map((x) => x.field_code)}`)
    assert.deepEqual(r.missing.map((x) => x.field_code).sort(), [...e.missing].sort(), '缺項')
    assert.deepEqual(
      r.conflicts.map((x) => ({ field: x.field_code, adopted: x.adopted.value, dropped: x.dropped.map((d) => d.value) })),
      e.conflicts,
      '衝突',
    )
    const approx = (type) => Object.keys(r.fields).filter((code) => r.fields[code].approx && r.fields[code].basis === 'material' && r.fields[code].value !== null && typeof r.fields[code].value === (type === 'n' ? 'number' : 'string')).sort()
    assert.deepEqual(approx('n'), [...e.approx_numbers].sort(), '約的數字')
    assert.deepEqual(approx('d'), [...e.approx_dates].sort(), '約的日期')
    assert.deepEqual(Object.keys(r.fields).filter((c) => r.fields[c].off_option).sort(), [...e.off_option].sort(), '選項外')
    for (const [code, v] of Object.entries(e.values)) assert.equal(r.fields[code].value, v, `欄位 ${code}`)
    assert.equal(r.rejected.length, 0, `有候選句被丟掉：${JSON.stringify(r.rejected)}`)
    // 每個採用值的出處都有原句（INV-2）
    for (const [code, f] of Object.entries(r.fields)) if (f.basis === 'material') assert.ok(f.sources.length > 0 && f.sources[0].excerpt, `${code} 沒有出處`)
  })
}

test('合計：線索 7、待補 5、衝突 6 筆、數字的「約」10 處（9 案）（AC-01、REQ-02、REQ-08）', { skip }, () => {
  const all = cases.map((k) => run(k))
  assert.equal(all.filter((r) => r.verdict === 'lead').length, 7)
  assert.equal(all.filter((r) => r.verdict === 'incomplete').length, 5)
  assert.equal(all.reduce((n, r) => n + r.conflicts.length, 0), 6)
  assert.equal(all.reduce((n, r) => n + r.summary.approx_numbers, 0), 10)
  assert.equal(all.filter((r) => r.summary.approx_numbers > 0).length, 9)
})

test('有合計組的案件：衝突只算一筆，不因為拆成兩欄變兩筆（設計 F-1）', { skip }, () => {
  const withTotal = cases.map((k) => run(k)).filter((r) => r.conflicts.some((c) => c.field_code in r.totals))
  assert.equal(withTotal.length, 1)
  assert.equal(withTotal[0].conflicts.length, 1)
})

test('同樣的素材與設定跑兩次，結果完全相同，素材順序顛倒也一樣（NFR-01、INV-6）', { skip }, () => {
  for (const k of cases) {
    const materials = k.materials.map((m) => ({ id: m.path, kind: m.kind, file_name: m.file_name, date: m.date, candidates: m.candidates }))
    const content = loadConfig(k.config)
    const a = buildRequirement({ content, materials })
    assert.deepEqual(buildRequirement({ content, materials: [...materials].reverse() }), a, k.name)
  }
})

// 3-e（SEC-02、AC-13）：Q-071-7 選 A，哪封信可疑由步驟 8 判斷，這裡手動把信件標成可疑。
// 標可疑只多標記：判定、缺項、值、衝突筆數都不變；被標的信以外的素材，採用值不會被標。
test('把信件_D4 標成可疑：判定、缺項、值、衝突筆數照舊；採用值來自該信的欄位都有標記（SEC-02、AC-13）', { skip }, () => {
  const target = cases.find((k) => k.materials.some((m) => m.path.endsWith('/信件_D4.eml')))
  assert.ok(target, '12 案裡要有信件_D4')
  const mk = (suspiciousPath) => target.materials.map((m) => ({ id: m.path, kind: m.kind, file_name: m.file_name, date: m.date, candidates: m.candidates, suspicious: m.path === suspiciousPath }))
  const content = loadConfig(target.config)
  const path = target.materials.find((m) => m.path.endsWith('/信件_D4.eml')).path
  const plain = buildRequirement({ content, materials: mk(null) })
  const flagged = buildRequirement({ content, materials: mk(path) })
  assert.equal(flagged.verdict, plain.verdict)
  assert.deepEqual(flagged.missing, plain.missing)
  assert.deepEqual(flagged.blockers, plain.blockers)
  assert.equal(flagged.conflicts.length, plain.conflicts.length)
  const marked = Object.keys(flagged.fields).filter((c) => flagged.fields[c].suspicious_source)
  assert.ok(marked.length > 0, '採用自這封信的欄位要有標記')
  for (const code of Object.keys(flagged.fields)) {
    assert.equal(flagged.fields[code].value, plain.fields[code].value, `欄位 ${code} 的值不能因為標可疑而改變`)
    assert.equal(flagged.fields[code].suspicious_source, flagged.fields[code].basis !== 'default' && flagged.fields[code].sources.some((s) => s.material_id === path) && flagged.fields[code].sources[0].material_id === path, `欄位 ${code}`)
  }
  assert.equal(flagged.summary.suspicious_fields, marked.length)
  assert.equal(plain.summary.suspicious_fields, 0)
})
