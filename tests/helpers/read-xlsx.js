// 測試用的 xlsx 讀取（只給 node --test 用，不給後端函式用；後端函式用 SheetJS）。
// 讀 _private/設定檔/ 的真檔案做測試；用 Node 內建的 zlib，不加套件（TECH-03）。
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'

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
export function readXlsx(path) {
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

// 欄位字母 → 第幾欄（A＝0）
const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1

// 轉成後端函式用的格式：{ 分頁: [{ row, values: [A 欄, B 欄, …] }] }（和 SheetJS 讀出來的一樣）
export function toBook(sheets) {
  const book = {}
  for (const [name, rows] of Object.entries(sheets)) {
    book[name] = rows.map(({ row, cells }) => {
      const values = []
      for (const [col, v] of Object.entries(cells)) values[colIndex(col)] = v
      return { row, values: Array.from(values, (v) => (v === undefined ? null : v)) }
    })
  }
  return book
}
