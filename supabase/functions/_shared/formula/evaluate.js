// 設定檔公式的解譯器：照 parser.js 的語法樹一個節點一個節點算（CALC-04）。
// 不把公式轉成程式碼執行，只認試算說明 §4 的寫法：數字、"文字"、代碼、+ - * /、比較、if、ceil、round、days_between。
// 數字一律用分數精確計算（decimal.js，CALC-03）。算不出來就丟 CalcError，由呼叫的人決定整案不出金額（CALC-09）。
// 純 JavaScript：後端函式（Deno）與 node --test 共用。
import { add, CalcError, ceil, cmp, div, fromText, make, mul, neg, round, sub } from './decimal.js'

export { CalcError }

// 值的三種樣子：數字 { kind: 'num', r: 分數 }、文字 { kind: 'str', s }、比較的結果 { kind: 'bool', b }
export const num = (r) => ({ kind: 'num', r })
export const str = (s) => ({ kind: 'str', s })
const bool = (b) => ({ kind: 'bool', b })

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 86400000

// 'YYYY-MM-DD' → 從 1970-01-01 起算的第幾天（UTC 日曆日，不受時區影響）；不是真的日期就回 null
export function dayNumber(text) {
  const m = typeof text === 'string' ? text.match(DATE) : null
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const ms = Date.UTC(y, mo - 1, d)
  const back = new Date(ms)
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null
  return ms / DAY_MS
}

const where = (node) => (node && Number.isInteger(node.pos) ? `（第 ${node.pos + 1} 個字）` : '')

function needNum(v, node, what) {
  if (v.kind !== 'num') throw new CalcError(`${what}要是數字${where(node)}`, node.pos)
  return v.r
}

// scope：(代碼) => 值，或 { 代碼: 值 }；值是上面三種樣子之一
export function evaluate(ast, scope) {
  const lookup = typeof scope === 'function' ? scope : (name) => (Object.prototype.hasOwnProperty.call(scope, name) ? scope[name] : undefined)

  const ev = (node) => {
    switch (node.type) {
      case 'number':
        return num(fromText(node.raw))
      case 'string':
        return str(node.value)
      case 'ref': {
        const v = lookup(node.name)
        if (v === undefined || v === null) throw new CalcError(`找不到代碼「${node.name}」的值${where(node)}`, node.pos)
        return v
      }
      case 'unary':
        return num(neg(needNum(ev(node.arg), node, '負號後面')))
      case 'binary':
        return binary(node)
      case 'call':
        return call(node)
      default:
        throw new CalcError(`不認得的公式內容${where(node)}`, node.pos)
    }
  }

  function binary(node) {
    const a = ev(node.left)
    const b = ev(node.right)
    const op = node.op
    if (op === '+' || op === '-' || op === '*' || op === '/') {
      const x = needNum(a, node, `「${op}」兩邊`)
      const y = needNum(b, node, `「${op}」兩邊`)
      if (op === '+') return num(add(x, y))
      if (op === '-') return num(sub(x, y))
      if (op === '*') return num(mul(x, y))
      try {
        return num(div(x, y))
      } catch (e) {
        if (e instanceof CalcError) throw new CalcError(`除以 0${where(node)}`, node.pos)
        throw e
      }
    }
    // 比較：數字和數字比大小；文字只能用 == 或 != 和文字比（§4 例：material_grade == "中"）
    if (a.kind === 'num' && b.kind === 'num') {
      const c = cmp(a.r, b.r)
      return bool({ '==': c === 0, '!=': c !== 0, '<': c < 0, '<=': c <= 0, '>': c > 0, '>=': c >= 0 }[op])
    }
    if (a.kind === 'str' && b.kind === 'str' && (op === '==' || op === '!=')) {
      return bool(op === '==' ? a.s === b.s : a.s !== b.s)
    }
    throw new CalcError(`「${op}」兩邊要都是數字，或兩邊都是文字（文字只能用 == 或 !=）${where(node)}`, node.pos)
  }

  function call(node) {
    const [a, b, c] = node.args
    switch (node.name) {
      case 'if': {
        // 只算成立或不成立的那一邊（§4「條件判斷，可巢狀」）。
        // 條件是比較，或數字（是否型欄位 1／0；不是 0 就算成立）
        const cond = ev(a)
        let yes
        if (cond.kind === 'bool') yes = cond.b
        else if (cond.kind === 'num') yes = cond.r.n !== 0n
        else throw new CalcError(`if 的條件要是比較或數字${where(node)}`, node.pos)
        return ev(yes ? b : c)
      }
      case 'ceil':
        return num(ceil(needNum(ev(a), node, 'ceil 的參數')))
      case 'round':
        return num(round(needNum(ev(a), node, 'round 的參數')))
      case 'days_between': {
        // 日期 b 減日期 a 的天數（§4）
        const x = ev(a)
        const y = ev(b)
        const da = x.kind === 'str' ? dayNumber(x.s) : null
        const db = y.kind === 'str' ? dayNumber(y.s) : null
        if (da === null || db === null) throw new CalcError(`days_between 的兩個參數要是日期（YYYY-MM-DD）${where(node)}`, node.pos)
        return num(make(BigInt(db - da)))
      }
      default:
        throw new CalcError(`不支援的函數「${node.name}」${where(node)}`, node.pos)
    }
  }

  return ev(ast)
}
