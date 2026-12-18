// 去掉回信裡引用的舊內容（步驟 9 R-3；EXT-01、CORE-03）。純程式。
// 不去掉的話，AI 會把我們追問信裡問的話和暫定值當成客戶講的。

const QUOTE = /^\s*>/
// 「…於 2026年12月21日 寫道：」「On … wrote:」
const WROTE = [/(寫道|写道)\s*[:：]\s*$/, /^\s*On\s.{0,300}\bwrote:\s*$/i]
const WROTE_LEAD = /(於|于|<[^<>\s]+@[^<>\s]+>)/
// 後面整段都是舊信的分隔線
const CUT = [/^\s*-{2,}\s*(Original Message|原始郵件|原始邮件)\s*-{2,}\s*$/i, /^\s*_{10,}\s*$/]
const FROM = /^\s*(寄件者|寄件人|From)\s*[:：]/i
const SENT = /^\s*(寄件日期|傳送時間|日期|Sent|Date)\s*[:：]/i

// 第 i 行起是不是引用的開頭：回傳 { end, inline }，end 是標頭的最後一行；inline 代表下面可能夾著逐題回答
function quoteStart(lines, i) {
  const line = lines[i]
  if (CUT.some((p) => p.test(line))) return { end: i, inline: false }
  if (FROM.test(line) && lines.slice(i + 1, i + 5).some((l) => SENT.test(l))) return { end: i, inline: false }
  // 「寫道」可能被折到下一兩行
  for (let end = i; end < Math.min(i + 3, lines.length); end++) {
    const joined = lines.slice(i, end + 1).join(' ')
    if (!lines[end].trim()) break
    if (WROTE[1].test(joined) || (WROTE[0].test(joined) && WROTE_LEAD.test(joined))) return { end, inline: true }
  }
  return null
}

export function stripQuoted(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const kept = []
  for (let i = 0; i < lines.length; i++) {
    const start = QUOTE.test(lines[i]) ? null : quoteStart(lines, i)
    if (!start) {
      if (!QUOTE.test(lines[i])) kept.push(lines[i])
      continue
    }
    // 下面有用「>」標的引用，沒標的行就是客戶逐題回答；沒有「>」就整段都是舊信
    if (start.inline && lines.slice(start.end + 1).some((l) => QUOTE.test(l))) {
      i = start.end
      continue
    }
    break
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

// 有些信箱引用舊信時沒有加「>」：和我們寄出的追問信一字不差的行也拿掉（CORE-03）。太短的行不比，避免誤刪客戶的簡短回答
export function dropEcho(text, letter) {
  const squash = (v) => String(v ?? '').replace(/\s+/g, '')
  const sent = squash(letter)
  return text.split('\n').filter((line) => squash(line).length < 12 || !sent.includes(squash(line))).join('\n').trim()
}
