// 設定檔公式的解析器：拆字 → 語法樹 → §4 白名單（CALC-04、CORE-01）。
// 只檢查語法、不計算；步驟 5 的試算用同一份語法樹計算（CALC-01～CALC-03）。
// 純 JavaScript，不依賴 Supabase 或 Node，前端、後端函式、node --test 都能用。
// 用受限制的解析器，不執行任意程式碼（CALC-04）。

// §4 認得的函數與參數個數（CALC-04）。其他函數一律擋下，不擴充（CORE-01，組內決定 2026-12-09）。
export const SUPPORTED_FUNCTIONS = Object.freeze({ if: 3, ceil: 1, round: 1, days_between: 2 })

const COMPARE = new Set(['==', '!=', '<', '<=', '>', '>='])
const MAX_DEPTH = 100 // 括號或函數巢狀的上限，避免太深的公式讓程式當掉
// 一個公式最多幾個字詞（數字、代碼、符號）。現有設定檔最長不到 60 個；
// 上限讓語法樹不會深到讓檢查或步驟 5 的計算當掉（Excel 一格可放 32,767 字）。
const MAX_TOKENS = 1000

class FormulaError extends Error {
  constructor(reason, pos) {
    super(reason)
    this.reason = reason
    this.pos = pos
  }
}

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

// ---- 拆字 ----
// 產出 { type, value, pos }；type：number、string、ident、op、paren、comma、end
function tokenize(text) {
  const tokens = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (/\s/.test(ch)) { i++; continue }
    const rest = text.slice(i)
    let m
    if ((m = rest.match(/^\d+(\.\d+)?/))) {
      // 數字保留原字串（CALC-03：步驟 5 用它做精確計算，避開浮點誤差）
      tokens.push({ type: 'number', value: m[0], pos: i })
      i += m[0].length
    } else if ((m = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/))) {
      tokens.push({ type: 'ident', value: m[0], pos: i })
      i += m[0].length
    } else if (ch === '"') {
      // 文字值用雙引號（§4）；不支援跳脫字元
      const end = text.indexOf('"', i + 1)
      if (end < 0) throw new FormulaError(`文字少了結尾的雙引號（第 ${i + 1} 個字開始）`, i)
      tokens.push({ type: 'string', value: text.slice(i + 1, end), pos: i })
      i = end + 1
    } else if ((m = rest.match(/^(==|!=|<=|>=|<|>|\+|-|\*|\/)/))) {
      tokens.push({ type: 'op', value: m[0], pos: i })
      i += m[0].length
    } else if (ch === '=') {
      throw new FormulaError(`不支援「=」：比較相等要寫「==」（第 ${i + 1} 個字）`, i)
    } else if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch, pos: i })
      i++
    } else if (ch === ',') {
      tokens.push({ type: 'comma', value: ch, pos: i })
      i++
    } else {
      throw new FormulaError(`不認得的符號「${ch}」（第 ${i + 1} 個字）；只能用試算說明 §4 的寫法`, i)
    }
    if (tokens.length > MAX_TOKENS) {
      throw new FormulaError(`公式太長（超過 ${MAX_TOKENS} 個數字、代碼或符號）；請拆成幾個衍生計算`, tokens[tokens.length - 1].pos)
    }
  }
  tokens.push({ type: 'end', value: '', pos: text.length })
  return tokens
}

// ---- 語法樹 ----
// 文法（優先順序由低到高）：
//   公式   = 加減 [比較符號 加減]        比較不能連著寫（a < b < c）
//   加減   = 乘除 { (+|-) 乘除 }
//   乘除   = 負號 { (*|/) 負號 }
//   負號   = [-] 負號 | 基本
//   基本   = 數字 | "文字" | 代碼 | 函數(參數, …) | ( 公式 )
// 節點：number{raw}、string{value}、ref{name}、unary{op,arg}、binary{op,left,right}、call{name,args}；都有 pos
function parseTokens(tokens) {
  let k = 0
  let depth = 0
  const peek = () => tokens[k]
  const next = () => tokens[k++]
  const isOp = (t, ...ops) => t.type === 'op' && ops.includes(t.value)
  const describe = (t) => (t.type === 'end' ? '公式結尾' : `「${t.value}」`)
  const unexpected = (t) =>
    new FormulaError(t.type === 'end' ? '公式不完整：結尾少了東西' : `這裡不該出現${describe(t)}（第 ${t.pos + 1} 個字）`, t.pos)

  const enter = (t) => {
    if (++depth > MAX_DEPTH) throw new FormulaError(`括號或函數包太多層（超過 ${MAX_DEPTH} 層）`, t.pos)
  }
  const leave = () => { depth-- }

  function formula() {
    const left = additive()
    const t = peek()
    if (t.type === 'op' && COMPARE.has(t.value)) {
      next()
      const right = additive()
      const after = peek()
      if (after.type === 'op' && COMPARE.has(after.value)) {
        throw new FormulaError(`比較不能連著寫（第 ${after.pos + 1} 個字）；請用 if 分開判斷`, after.pos)
      }
      return { type: 'binary', op: t.value, left, right, pos: t.pos }
    }
    return left
  }

  function additive() {
    let node = term()
    while (isOp(peek(), '+', '-')) {
      const t = next()
      node = { type: 'binary', op: t.value, left: node, right: term(), pos: t.pos }
    }
    return node
  }

  function term() {
    let node = unary()
    while (isOp(peek(), '*', '/')) {
      const t = next()
      node = { type: 'binary', op: t.value, left: node, right: unary(), pos: t.pos }
    }
    return node
  }

  function unary() {
    const t = peek()
    if (isOp(t, '-')) {
      next()
      enter(t)
      const arg = unary()
      leave()
      return { type: 'unary', op: '-', arg, pos: t.pos }
    }
    return primary()
  }

  function primary() {
    const t = next()
    if (t.type === 'number') return { type: 'number', raw: t.value, pos: t.pos }
    if (t.type === 'string') return { type: 'string', value: t.value, pos: t.pos }
    if (t.type === 'ident') {
      if (peek().type === 'paren' && peek().value === '(') return call(t)
      if (has(SUPPORTED_FUNCTIONS, t.value)) {
        throw new FormulaError(`${t.value} 後面要接括號，例如 ${t.value}(…)（第 ${t.pos + 1} 個字）`, t.pos)
      }
      return { type: 'ref', name: t.value, pos: t.pos }
    }
    if (t.type === 'paren' && t.value === '(') {
      enter(t)
      const inner = formula()
      leave()
      const close = next()
      if (close.type !== 'paren' || close.value !== ')') {
        throw new FormulaError(`少了右括號「)」（左括號在第 ${t.pos + 1} 個字）`, close.pos)
      }
      return inner
    }
    throw unexpected(t)
  }

  function call(nameTok) {
    const name = nameTok.value
    // 只認 §4 的函數（CALC-04）
    if (!has(SUPPORTED_FUNCTIONS, name)) {
      throw new FormulaError(`不支援的函數「${name}」（第 ${nameTok.pos + 1} 個字）；只能用 if、ceil、round、days_between`, nameTok.pos)
    }
    const open = next() // (
    enter(open)
    const args = []
    if (!(peek().type === 'paren' && peek().value === ')')) {
      for (;;) {
        args.push(formula())
        if (peek().type !== 'comma') break
        next()
      }
    }
    const close = next()
    if (close.type !== 'paren' || close.value !== ')') {
      if (close.type === 'end') throw new FormulaError(`${name}( 少了右括號「)」`, close.pos)
      throw unexpected(close)
    }
    leave()
    const want = SUPPORTED_FUNCTIONS[name]
    if (args.length !== want) {
      throw new FormulaError(`${name} 要 ${want} 個參數，這裡有 ${args.length} 個（第 ${nameTok.pos + 1} 個字）`, nameTok.pos)
    }
    return { type: 'call', name, args, pos: nameTok.pos }
  }

  const ast = formula()
  const t = peek()
  if (t.type !== 'end') {
    if (t.type === 'paren' && t.value === ')') throw new FormulaError(`多了一個右括號「)」（第 ${t.pos + 1} 個字）`, t.pos)
    throw unexpected(t)
  }
  checkComparePlacement(ast, true)
  return ast
}

// 比較只能是整個公式（範圍項目的條件），或 if 的第一個參數（條件）；
// 其他位置擋下，不把比較當數字用（Q-033-1 選 A，2026-12-16；CALC-04、CORE-01）。
// 括號不會產生節點，所以外面多包括號的條件也算。語法樹的深度受 MAX_TOKENS 限制。
function checkComparePlacement(node, conditionAllowed) {
  if (node.type === 'binary' && COMPARE.has(node.op)) {
    if (!conditionAllowed) {
      throw new FormulaError(`比較（${node.op}）只能放在 if 的條件，或整個公式就是一個比較（第 ${node.pos + 1} 個字）`, node.pos)
    }
    checkComparePlacement(node.left, false)
    checkComparePlacement(node.right, false)
  } else if (node.type === 'binary') {
    checkComparePlacement(node.left, false)
    checkComparePlacement(node.right, false)
  } else if (node.type === 'unary') {
    checkComparePlacement(node.arg, false)
  } else if (node.type === 'call') {
    node.args.forEach((arg, i) => checkComparePlacement(arg, node.name === 'if' && i === 0))
  }
}

// 解析一個公式（CALC-04）。回傳 { ok: true, ast } 或 { ok: false, error: { reason, pos } }，不丟例外。
// Excel 把只有數字的格子存成數字（例如範圍項目的條件 1），所以數字也接受。
export function parseFormula(text) {
  if (typeof text === 'number' && Number.isFinite(text)) text = String(text)
  if (typeof text !== 'string') return { ok: false, error: { reason: '公式不是文字', pos: 0 } }
  if (text.trim() === '') return { ok: false, error: { reason: '公式是空的', pos: 0 } }
  try {
    return { ok: true, ast: parseTokens(tokenize(text)) }
  } catch (e) {
    if (e instanceof FormulaError) return { ok: false, error: { reason: e.reason, pos: e.pos } }
    if (e instanceof RangeError) return { ok: false, error: { reason: '公式太長或太複雜', pos: 0 } }
    throw e
  }
}

// 列出語法樹用到的代碼（欄位、參數、衍生、項目），依出現順序、不重複（CALC-09：引用的代碼不存在要擋）。
export function collectRefs(ast) {
  const seen = []
  const walk = (n) => {
    if (n.type === 'ref') { if (!seen.includes(n.name)) seen.push(n.name) }
    else if (n.type === 'unary') walk(n.arg)
    else if (n.type === 'binary') { walk(n.left); walk(n.right) }
    else if (n.type === 'call') n.args.forEach(walk)
  }
  walk(ast)
  return seen
}

// 依序檢查多列公式（CALC-04、CALC-09；試算說明 §2「由上而下」）。
// rows：[{ row, code?, formula, sheet? }]，照設定檔的順序；knownCodes：需求欄位與試算參數的代碼。
// 每列通過後，它的代碼才算定義好，後面的列可以引用；沒有代碼的列（範圍項目的條件）只檢查。
// 回傳全部錯誤 [{ sheet?, row, code?, reason, pos? }]，沒錯誤就是空陣列。
export function checkFormulaRows(rows, knownCodes) {
  const known = new Set(knownCodes)
  const errors = []
  for (const r of rows) {
    const where = { ...(r.sheet !== undefined && { sheet: r.sheet }), row: r.row, ...(r.code !== undefined && { code: r.code }) }
    const parsed = parseFormula(r.formula)
    if (!parsed.ok) {
      errors.push({ ...where, reason: parsed.error.reason, pos: parsed.error.pos })
      continue
    }
    const unknown = collectRefs(parsed.ast).filter((name) => !known.has(name))
    if (unknown.length) {
      errors.push({ ...where, reason: `用到還沒定義的代碼${unknown.map((n) => `「${n}」`).join('、')}；代碼要先在需求欄位、試算參數或上面的列定義` })
      continue
    }
    if (r.code !== undefined && r.code !== null && r.code !== '') known.add(String(r.code))
  }
  return errors
}
