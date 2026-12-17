// 選值與衝突（REQ-01～REQ-04、REQ-14；設計 R-5）：同一欄有好幾個說法時，程式照固定順序選一個，其餘全部列進衝突（INV-4）。
// 順序：先在同一份素材內收成一個（客戶 > 業務、後講的優先，不算衝突）；不同素材之間 來信 > 錄音 > 筆記，同類型日期新的優先；
// 業務推測永遠排最後。結果只看素材內容與日期，和輸入順序無關（NFR-01、INV-6）。
// 純 JavaScript：後端函式（Deno）與 node --test 共用。

const KIND_RANK = { email: 0, recording: 1, note: 2 }
const KIND_LABEL = { recording: '僅錄音來源', note: '僅筆記來源' }
// 連接詞與標點不影響比對（設計 R-5）
const CONNECTORS = /[、，,跟和與及＋+]/g
const TITLES = '小姐|先生|女士|老師|經理|主任|協理|副總|總經理|博士|醫師|律師|同學|董事長|課長|主管'
const TITLE_FORM = new RegExp(`^(.{1,2}?)(${TITLES})$`)

const norm = (s) => String(s).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '').replace(CONNECTORS, '')
const isEmail = (s) => /@/.test(s)
const isPhone = (s) => /^[+\d][\d\-\s()#+]{4,}$/.test(String(s).trim())

function subsequence(short, long) {
  let i = 0
  for (const ch of long) if (ch === short[i]) i++
  return i === short.length
}

// 文字寫法不同不算衝突（設計 R-5）：一個包含另一個、短的字依序都出現在長的裡面、別名表對得上、「姓＋稱謂」同姓。
// 信箱和電話要完全相同。aliases：[[寫法甲, 寫法乙, …], …]
export function sameText(a, b, aliases = []) {
  const x = String(a).trim()
  const y = String(b).trim()
  if (isEmail(x) || isEmail(y)) return x.toLowerCase() === y.toLowerCase()
  if (isPhone(x) || isPhone(y)) return x === y
  const nx = norm(x)
  const ny = norm(y)
  if (nx === '' || ny === '') return nx === ny
  if (nx === ny) return true
  const [short, long] = nx.length <= ny.length ? [nx, ny] : [ny, nx]
  if (short.length >= 2 && (long.includes(short) || subsequence(short, long))) return true
  if (aliases.some((g) => g.some((s) => norm(s) === nx) && g.some((s) => norm(s) === ny))) return true
  for (const [p, q] of [[x, y], [y, x]]) {
    const m = TITLE_FORM.exec(p.normalize('NFKC').replace(/\s+/g, ''))
    const full = q.normalize('NFKC').replace(/\s+/g, '')
    if (m && full.length >= 2 && !TITLE_FORM.test(full) && full.startsWith(m[1])) return true
  }
  return false
}

function sameValue(a, b, type, aliases) {
  if (a.off_option || b.off_option) return a.off_option === b.off_option
  if (type === '文字') return sameText(a.value, b.value, aliases)
  return a.value === b.value
}

const dateKey = (c) => c.source.date || ''
// 字串排序用字元編碼，不用 localeCompare：後者會隨電腦語系不同，結果就不一樣（NFR-01）
const cmpStr = (a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0)
// 排名：推測最後 → 來信、錄音、筆記 → 日期新的 → 檔名排序在後的（保證每次結果一樣）→ 素材編號
function compare(a, b) {
  return (
    Number(a.is_guess) - Number(b.is_guess) ||
    KIND_RANK[a.source.kind] - KIND_RANK[b.source.kind] ||
    cmpStr(dateKey(b), dateKey(a)) ||
    cmpStr(b.source.file_name, a.source.file_name) ||
    cmpStr(a.source.material_id, b.source.material_id)
  )
}

// 同一份素材內收成一個：客戶說的優先於業務說的，再取後面講的；推測只在沒有別的說法時才留（設計 R-5 第 1 點）
function oneFromMaterial(list) {
  let pool = list.some((c) => !c.is_guess) ? list.filter((c) => !c.is_guess) : list
  if (pool.some((c) => c.speaker === 'customer')) pool = pool.filter((c) => c.speaker === 'customer')
  return pool.reduce((best, c) => (c.order >= best.order ? c : best))
}

function mostComplete(list) {
  return list.reduce((best, c) => (norm(c.value).length > norm(best.value).length ? c : best))
}

// cands：同一個欄位（或合計組）的候選；type：欄位型別；opts.aliases：別名表
// 回傳 { adopted, value, raw, approx, off_option, sources, dropped:[{cand, rule}], needs_check, guess_only, note }
export function pickValue(cands, { type = '文字', aliases = [] } = {}) {
  const byMaterial = new Map()
  for (const c of cands) {
    const key = c.source.material_id
    byMaterial.set(key, [...(byMaterial.get(key) || []), c])
  }
  const reps = [...byMaterial.values()].map(oneFromMaterial).sort(compare)
  const empty = { adopted: null, value: null, raw: null, approx: false, off_option: false, sources: [], dropped: [], needs_check: false, guess_only: null, note: '' }
  if (reps.length === 0) return empty
  if (reps[0].is_guess) return { ...empty, guess_only: reps[0] }

  const winner = reps[0]
  const supporting = reps.filter((r) => r === winner || (!r.is_guess && sameValue(r, winner, type, aliases)))
  const dropped = reps
    .filter((r) => !supporting.includes(r))
    .map((r) => ({
      cand: r,
      rule: r.is_guess ? 'guess_last' : r.source.kind !== winner.source.kind ? 'source_priority' : dateKey(r) !== dateKey(winner) ? 'newer_date' : 'tie_file_name',
    }))
  // 較舊的來信贏過較新的錄音或筆記，或分不出新舊 → 待確認（設計 R-5 第 5、6 點）
  const olderEmail = winner.source.kind === 'email' && dropped.some((d) => !d.cand.is_guess && d.cand.source.kind !== 'email' && dateKey(d.cand) > dateKey(winner))
  const needs_check = olderEmail || dropped.some((d) => d.rule === 'tie_file_name')

  const kinds = new Set(reps.map((r) => r.source.kind))
  const note = kinds.size === 1 && KIND_LABEL[[...kinds][0]] ? KIND_LABEL[[...kinds][0]] : ''
  const value = type === '文字' && !winner.off_option ? mostComplete(supporting).value : winner.value
  return {
    adopted: winner,
    value,
    raw: winner.raw,
    approx: winner.approx,
    off_option: winner.off_option,
    sources: supporting.map((r) => r.source),
    dropped,
    needs_check,
    guess_only: null,
    note,
  }
}
