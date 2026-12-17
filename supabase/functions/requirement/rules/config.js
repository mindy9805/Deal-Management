// 讀設定檔的需求欄位與衍生計算，整理成需求單要用的欄位資訊（CORE-01、REQ-12、REQ-13；設計 R-1、R-6、R-7）。
// 程式不出現產業名稱，也不出現產業專屬的欄位代碼：欄位、分組、補值、換算、合計組一律從設定檔讀出來（CORE-01）。
// 輸入 content：config-import 解析出來的 { fields, derived, items, scope }（欄位 required 已經是 true／false）。
// 純 JavaScript：後端函式（Deno）與 node --test 共用。
import { collectRefs, parseFormula } from '../../_shared/formula/parser.js'

// 說明欄的固定寫法（設計 R-1）；看不懂的寫法不套用任何補值，也不報錯
const UNMENTIONED = /未提及填\s*([^\s，,。；;]+)/
const WHEN_FILL = /^(.+?)\s*時填\s*([^\s，,。；;]+)\s*$/
const CONVERSION = /1\s*([^\s≈=]+?)\s*[≈=]\s*([0-9]+(?:\.[0-9]+)?)\s*([^\s，,。；;]+?)\s*(?:[，,。；;]|$)/

// 條件只支援 ==、!=，左邊是代碼、右邊是文字或數字（設計 R-1）
function parseCondition(text) {
  const p = parseFormula(text)
  if (!p.ok) return null
  const a = p.ast
  const simple = a.type === 'binary' && (a.op === '==' || a.op === '!=') && a.left.type === 'ref' && (a.right.type === 'string' || a.right.type === 'number')
  return simple ? a : null
}

function readNote(note) {
  const out = { defaultWhenUnmentioned: null, defaultWhen: [], conv: null }
  const text = String(note || '')
  const un = UNMENTIONED.exec(text)
  if (un) out.defaultWhenUnmentioned = { value: un[1] }
  for (const seg of text.split(/[；;。]/)) {
    const m = WHEN_FILL.exec(seg.trim())
    if (!m) continue
    const ast = parseCondition(m[1].trim())
    if (ast) out.defaultWhen.push({ text: m[1].trim(), ast, value: m[2] })
  }
  if (/四捨五入到整數/.test(text)) {
    const c = CONVERSION.exec(text)
    if (c) out.conv = { from: c[1], to: c[3], factor: c[2] }
  }
  return out
}

// 公式剛好是幾個數字欄位相加 → 這些欄位的代碼；否則 null（設計 R-6）
function sumMembers(ast, numberFields) {
  const leaves = []
  const walk = (n) => {
    if (n.type === 'binary' && n.op === '+') return walk(n.left) && walk(n.right)
    if (n.type === 'ref') { leaves.push(n.name); return true }
    return false
  }
  if (!walk(ast) || leaves.length < 2) return null
  if (new Set(leaves).size !== leaves.length) return null
  return leaves.every((c) => numberFields.has(c)) ? leaves : null
}

export function buildSchema(content) {
  const fields = (content.fields || []).map((f) => ({
    ...f,
    optionList: f.type === '是否' ? ['是', '否'] : String(f.options || '').split(/[／/、]/).map((x) => x.trim()).filter(Boolean),
    ...readNote(f.note),
  }))
  const byCode = new Map(fields.map((f) => [f.code, f]))

  const groups = []
  for (const f of fields) {
    let g = groups.find((x) => x.dimension === f.dimension)
    if (!g) groups.push((g = { dimension: f.dimension, fields: [] }))
    g.fields.push(f)
  }

  const numberFields = new Set(fields.filter((f) => f.type === '數字').map((f) => f.code))
  const sumGroups = []
  const referenced = new Set()
  const formulas = [
    ...(content.derived || []).map((d) => ({ ...d, kind: 'derived' })),
    ...(content.items || []).map((d) => ({ ...d, kind: 'item' })),
    ...(content.scope || []).map((d) => ({ formula: d.condition, kind: 'scope' })),
  ]
  for (const d of formulas) {
    const p = parseFormula(d.formula)
    if (!p.ok) continue // 公式寫錯的列由匯入時擋下；這裡忽略，不讓整份設定壞掉
    for (const ref of collectRefs(p.ast)) if (byCode.has(ref)) referenced.add(ref)
    if (d.kind !== 'derived') continue
    const members = sumMembers(p.ast, numberFields)
    if (!members) continue
    const paren = /[（(]([^）)]+)[）)]/.exec(d.name || '')
    const parts = paren ? paren[1].split(/[＋+]/).map((x) => x.trim()).filter(Boolean) : []
    const labels = parts.length === members.length ? parts : members.map((c) => byCode.get(c).name)
    sumGroups.push({ code: d.code, name: d.name, members, labels, unit: byCode.get(members[0]).unit })
  }

  return { fields, byCode, groups, sumGroups, referenced }
}
