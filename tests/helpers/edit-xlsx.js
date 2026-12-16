// 測試用：把一份 xlsx 改掉一格，回傳新檔案的內容（原檔不動）。
// 驗收「不支援的函數被擋」「改一個試算參數要覆核」要用改過的設定檔（CALC-04、PERM-04；設計 AC-10、AC-11）。
// 只用 Node 內建的 zlib，不加套件（TECH-03）。其他格子、分頁、格式都原封不動。
import { readFileSync } from 'node:fs'
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

function entries(buf) {
  let end = buf.length - 22
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error('這不是 xlsx 檔')
  const list = []
  let p = buf.readUInt32LE(end + 16)
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const [nameLen, extraLen, commentLen] = [28, 30, 32].map((o) => buf.readUInt16LE(p + o))
    const local = buf.readUInt32LE(p + 42)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    list.push({
      name: buf.toString('utf8', p + 46, p + 46 + nameLen),
      method: buf.readUInt16LE(p + 10),
      crc: buf.readUInt32LE(p + 16),
      size: buf.readUInt32LE(p + 24),
      data: buf.subarray(start, start + buf.readUInt32LE(p + 20)),
    })
    p += 46 + nameLen + extraLen + commentLen
  }
  return list
}

const text = (e) => (e.method === 8 ? inflateRawSync(e.data) : e.data).toString('utf8')

function zip(list) {
  const locals = []
  const central = []
  let offset = 0
  for (const e of list) {
    const name = Buffer.from(e.name, 'utf8')
    // 兩種檔頭共用的欄位：版本、旗標（檔名 UTF-8）、壓縮法、時間（固定，重做一次檔案內容也一樣）、檢查碼、大小
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0)
    common.writeUInt16LE(0x0800, 2)
    common.writeUInt16LE(e.method, 4)
    common.writeUInt16LE(0, 6)
    common.writeUInt16LE(0x21, 8)
    common.writeUInt32LE(e.crc, 10)
    common.writeUInt32LE(e.data.length, 14)
    common.writeUInt32LE(e.size, 18)
    common.writeUInt16LE(name.length, 22)
    locals.push(Buffer.from('PK\x03\x04', 'latin1'), common, name, e.data)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    central.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail.subarray(0, 14), name)
    offset += 30 + name.length + e.data.length
  }
  const dir = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(list.length, 8)
  end.writeUInt16LE(list.length, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, dir, end])
}

const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// sheet：分頁名稱；ref：格子（例如 D2）；value：新的文字
export function editCell(path, sheet, ref, value) {
  const list = entries(readFileSync(path))
  const find = (name) => list.find((e) => e.name === name)
  const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) ?? [])[1]
  const tag = [...text(find('xl/workbook.xml')).matchAll(/<sheet [^>]*>/g)].map((m) => m[0]).find((t) => attr(t, 'name') === sheet)
  const rel = [...text(find('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship [^>]*>/g)].map((m) => m[0]).find((t) => attr(t, 'Id') === attr(tag, 'r:id'))
  const target = find(attr(rel, 'Target').replace(/^\/?(xl\/)?/, 'xl/'))
  const before = text(target)
  const cell = new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>[\\s\\S]*?</c>)`)
  if (!cell.test(before)) throw new Error(`「${sheet}」分頁找不到 ${ref}`)
  const after = Buffer.from(before.replace(cell, (_, attrs) => `<c r="${ref}"${attrs.replace(/\s+t="[^"]*"/, '')} t="inlineStr"><is><t>${escape(value)}</t></is></c>`), 'utf8')
  Object.assign(target, { method: 8, crc: crc32(after), size: after.length, data: deflateRawSync(after) })
  return zip(list)
}
