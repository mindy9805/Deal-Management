// 測試用：讀出 docx 的文字（只給 node --test 用）。docx 是 zip，取 word/document.xml 裡每個 <w:t> 的文字。
// 用 Node 內建的 zlib，不加套件（TECH-03）。報價單的檢查用它比對出現了哪些數字與用詞（QUOTE-01）。
import { inflateRawSync } from 'node:zlib'

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

// bytes：docx 檔的內容（Uint8Array 或 Buffer）→ { xml：word/document.xml 原文, text：每段文字一行 }
export function docxText(bytes) {
  const buf = Buffer.from(bytes)
  if (buf.toString('latin1', 0, 4) !== 'PK\u0003\u0004') throw new Error('不是 docx（zip）檔')
  let eocd = buf.length - 22
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--
  let p = buf.readUInt32LE(eocd + 16)
  for (let i = buf.readUInt16LE(eocd + 10); i > 0; i--) {
    const nameLen = buf.readUInt16LE(p + 28)
    const local = buf.readUInt32LE(p + 42)
    if (buf.toString('utf8', p + 46, p + 46 + nameLen) === 'word/document.xml') {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + buf.readUInt32LE(p + 20))
      const xml = (buf.readUInt16LE(p + 10) === 8 ? inflateRawSync(data) : data).toString('utf8')
      return { xml, text: [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => decode(m[1])).join('\n') }
    }
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32)
  }
  throw new Error('docx 裡沒有 word/document.xml')
}

// 文字裡出現的每一串數字（含千分位），例如 ['80,880', '7']
export const numbersIn = (text) => [...text.matchAll(/\d[\d,]*/g)].map((m) => m[0])
