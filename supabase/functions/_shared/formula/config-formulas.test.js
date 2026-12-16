// 用三份真的產業設定檔檢查解析器（CALC-04、CORE-01；設計 AC-10 的解析器部分）。執行：node --test
// 設定檔在 _private/設定檔/，只在組員電腦、不進 repo（TECH-03）；找不到就跳過。
// 這裡只讀檔、不印出內容。讀 xlsx 用 Node 內建的 zlib，不加套件。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkFormulaRows } from './parser.js'

const dir = fileURLToPath(new URL('../../../../_private/設定檔/', import.meta.url))
const FILES = ['產業設定_客服委外.xlsx', '產業設定_活動製作.xlsx', '產業設定_裝潢.xlsx']
const missing = FILES.filter((f) => !existsSync(join(dir, f)))
const skip = missing.length ? '沒有 _private/設定檔/（只在組員電腦）' : false

// ---- 最小的 xlsx 讀取：zip 目錄 → 共用字串 → 各分頁的格子 ----
function unzip(buf) {
  let eocd = buf.length - 22
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const files = {}
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(start, start + size)
    files[name] = (method === 8 ? inflateRawSync(data) : data).toString('utf8')
    p += 46 + nameLen + extraLen + commentLen
  }
  return files
}

// Excel 把中文存成 &#20195; 這種數字代碼，要先還原，解析器才看到和匯入時一樣的文字
const unescape = (s) => s
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const texts = (xml) => [...xml.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => unescape(m[1])).join('')

// 回傳 { 分頁名稱: [{ row, cells: { A: 值, B: 值 } }] }
function readXlsx(path) {
  const z = unzip(readFileSync(path))
  const shared = [...(z['xl/sharedStrings.xml'] || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]))
  // 屬性順序不固定，逐一取出
  const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1]
  const rels = Object.fromEntries([...z['xl/_rels/workbook.xml.rels'].matchAll(/<Relationship [^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]))
  const out = {}
  for (const [tag] of z['xl/workbook.xml'].matchAll(/<sheet [^>]*>/g)) {
    const m = [tag, attr(tag, 'name'), attr(tag, 'r:id')]
    const target = rels[m[2]].replace(/^\/?(xl\/)?/, 'xl/')
    const rows = []
    for (const r of z[target].matchAll(/<row [^>]*?r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = {}
      for (const c of r[2].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const type = (c[2].match(/t="([^"]+)"/) || [])[1]
        const body = c[3] || ''
        const v = (body.match(/<v>([^<]*)<\/v>/) || [])[1]
        if (type === 's') cells[c[1]] = shared[Number(v)]
        else if (type === 'inlineStr') cells[c[1]] = texts(body)
        else if (v !== undefined) cells[c[1]] = unescape(v)
      }
      rows.push({ row: Number(r[1]), cells })
    }
    out[unescape(m[1])] = rows
  }
  return out
}

// 依試算說明 §2 的順序：需求欄位、試算參數 → 衍生計算（由上而下）→ 計價項目（由上而下）；範圍項目的條件最後檢查
function formulaRows(book) {
  const body = (name) => book[name].filter((r) => r.row > 1)
  const known = [...body('需求欄位'), ...body('試算參數')].map((r) => r.cells.A).filter(Boolean)
  const rows = [
    ...body('衍生計算').map((r) => ({ sheet: '衍生計算', row: r.row, code: r.cells.A, formula: r.cells.C })),
    ...body('計價項目').map((r) => ({ sheet: '計價項目', row: r.row, code: r.cells.D === undefined ? undefined : r.cells.A, formula: r.cells.D })),
    // 範圍項目：第 1 列是說明、第 2 列是標題
    ...book['範圍項目'].filter((r) => r.row > 2).map((r) => ({ sheet: '範圍項目', row: r.row, formula: r.cells.B })),
  ].filter((r) => r.formula !== undefined)
  return { known, rows }
}

for (const file of FILES) {
  test(`${file}：全部公式都只用 §4 的寫法，用到的代碼都已定義`, { skip }, () => {
    const { known, rows } = formulaRows(readXlsx(join(dir, file)))
    for (const sheet of ['衍生計算', '計價項目', '範圍項目']) {
      const n = rows.filter((r) => r.sheet === sheet).length
      assert.ok(n >= 3, `${sheet} 只讀到 ${n} 個公式，讀檔可能有問題`)
    }
    assert.ok(known.length >= 10, `需求欄位與試算參數只讀到 ${known.length} 個代碼，讀檔可能有問題`)
    // 還原後應該看得到中文（例如文字值），確認沒有留下 &# 代碼
    assert.ok(rows.every((r) => !String(r.formula).includes('&#')), '公式裡還有沒還原的 &# 代碼')
    assert.deepEqual(checkFormulaRows(rows, known), [])
  })
}

test('把活動製作的一個公式改成用 max( → 被擋下，指出分頁與列號（設計 AC-10）', { skip }, () => {
  const { known, rows } = formulaRows(readXlsx(join(dir, '產業設定_活動製作.xlsx')))
  const i = rows.findIndex((r) => r.sheet === '計價項目')
  const target = rows[i]
  const changed = rows.map((r, j) => (j === i ? { ...r, formula: `max(${r.formula}, 0)` } : r))
  const errors = checkFormulaRows(changed, known)
  const hit = errors.find((e) => e.sheet === '計價項目' && e.row === target.row)
  assert.ok(hit, '改過的那一列沒有被擋下')
  assert.match(hit.reason, /不支援的函數「max」/)
})
