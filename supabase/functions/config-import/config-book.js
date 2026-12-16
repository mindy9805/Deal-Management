// 產業設定檔的檢查：結構（分頁、標題列、代碼、值）→ 公式語法（試算說明 §4）（CORE-01、CALC-04、CALC-09；設計 R-10）。
// 只檢查、不計算（CORE-03）；算例驗算在步驟 5 接上（CALC-05）。程式不用產業名稱判斷，欄位一律照分頁的標題列（CORE-01）。
// 純 JavaScript：後端函式 config-import 用，node --test 也能測。
// 輸入 book：{ 分頁名稱: [{ row: 檔案列號, values: [A 欄, B 欄, …] }] }（SheetJS 讀出的格子）。
import { checkFormulaRows } from '../_shared/formula/parser.js'

export const CONFIG_SHEETS = ['說明', '需求欄位', '試算參數', '衍生計算', '計價項目', '範圍項目', '提醒設定']

// 各分頁的標題列（和現有三份產業設定檔一樣；設計「產業設定檔匯入」第 1 步）。key：存進 content 的名稱
const HEADERS = {
  需求欄位: [['欄位代碼', 'code'], ['欄位名稱', 'name'], ['共通維度', 'dimension'], ['型別', 'type'], ['單位', 'unit'], ['選項', 'options'], ['必填', 'required'], ['線索三要素', 'lead_key'], ['說明', 'note']],
  試算參數: [['參數代碼', 'code'], ['參數名稱', 'name'], ['數值', 'value'], ['單位', 'unit'], ['說明', 'note']],
  衍生計算: [['代碼', 'code'], ['名稱', 'name'], ['公式', 'formula']],
  計價項目: [['項目代碼', 'code'], ['項目名稱', 'name'], ['類別', 'category'], ['金額公式（四捨五入到元）', 'formula']],
  範圍項目: [['項目', 'item'], ['條件', 'condition'], ['條件成立時', 'when_true'], ['條件不成立時', 'when_false']],
  提醒設定: [['代碼', 'code'], ['名稱', 'name'], ['數值', 'value'], ['單位', 'unit']],
}
// 分頁名稱 → content 裡的名稱
const CONTENT_KEY = { 需求欄位: 'fields', 試算參數: 'params', 衍生計算: 'derived', 計價項目: 'items', 範圍項目: 'scope', 提醒設定: 'reminders' }

// 值只能是這幾種（設計第 1 步：型別、必填、線索三要素的值合法）
const FIELD_TYPES = ['文字', '日期', '數字', '選項', '是否']
const YES_NO = ['是', '否']
const LEAD_KEYS = ['', '窗口', '啟動時間', '預算']
const SCOPE_VALUES = ['包含', '不包含', '']

// 公式認得的代碼寫法（和解析器一樣：英文字母或底線開頭，後面是英文、數字、底線）
const CODE = /^[A-Za-z_][A-Za-z0-9_]*$/
// 數字：整數或小數，可以是負的（不接受 1e3、千分位）
const NUMBER = /^-?\d+(\.\d+)?$/

const SUGGEST_FORMULA = '改成試算說明 §4 支援的寫法：代碼、數字、"文字"、+ - * / ( )、比較符號、if、ceil、round、days_between'

// 設定名稱（CORE-01）：檔名或試用客戶設定「產業設定檔」欄的值，去掉前後空白與結尾的 .xlsx。
// 「產業設定檔」欄的值帶 .xlsx（例：設定甲.xlsx），版本表存的名稱不帶；比對一律先經過這裡。
// 之後讀生效版（例如步驟 5 試算）也要用它，才對得到同一份設定。
export function configNameOf(name) {
  if (name === null || name === undefined) return ''
  return String(name).trim().replace(/\.xlsx$/i, '').trim()
}

// 格子 → 去掉前後空白的文字；空格子是空字串。Excel 的數字格轉成文字（例如 0.25 → "0.25"）
export function cellText(v) {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return numberText(v)
  return String(v).trim()
}

// CALC-03：參數存成文字給程式算。Excel 存的數字常帶浮點尾數（0.07 存成 0.07000000000000001），
// 取 15 位有效數字（Excel 本身的精度）去掉尾數；很小的數字不用科學記號（1e-7 → "0.0000001"）
function numberText(v) {
  const n = Number(v.toPrecision(15))
  const s = String(n)
  if (!/e/i.test(s)) return s
  return Math.abs(n) < 1 ? n.toFixed(20).replace(/\.?0+$/, '') : s
}

const isBlankRow = (values) => values.every((v) => cellText(v) === '')

// 找標題列：前 5 列裡，開頭幾格剛好是這個分頁的欄名
function findHeader(rows, names) {
  return rows.slice(0, 5).findIndex((r) => names.every((n, i) => cellText(r.values[i]) === n))
}

export function parseConfigBook(book) {
  const errors = []
  // step：structure 結構檢查／formula 公式語法檢查（W10 依步驟顯示）
  const add = (sheet, row, field, reason, suggestion, step = 'structure') => errors.push({ step, sheet, row, field, reason, suggestion })
  const content = { notes: [], fields: [], params: [], derived: [], items: [], scope: [], reminders: [] }

  // 1. 七個分頁都在
  for (const name of CONFIG_SHEETS) {
    if (!Array.isArray(book[name])) add(name, null, '分頁', `缺少分頁「${name}」`, '產業設定檔要有七個分頁：' + CONFIG_SHEETS.join('、'))
  }

  // 說明：照列存文字（第一欄）
  if (Array.isArray(book.說明)) {
    content.notes = book.說明.map((r) => cellText(r.values[0])).filter(Boolean)
  }

  // 2. 各分頁的標題列與每一列的值
  for (const [sheet, cols] of Object.entries(HEADERS)) {
    const rows = book[sheet]
    if (!Array.isArray(rows)) continue
    const names = cols.map(([n]) => n)
    const h = findHeader(rows, names)
    if (h < 0) {
      add(sheet, null, '標題列', `找不到標題列「${names.join('、')}」`, '照範本的標題列，不要改欄名或順序')
      continue
    }
    for (const r of rows.slice(h + 1)) {
      if (isBlankRow(r.values)) continue
      const item = { row: r.row }
      cols.forEach(([, key], i) => {
        item[key] = cellText(r.values[i])
      })
      content[CONTENT_KEY[sheet]].push(item)
    }
  }

  // 3. 值的檢查（每一列、每一格都檢查，一次列出全部錯誤）
  const required = (sheet, item, key, label) => {
    if (item[key] === '') add(sheet, item.row, label, `「${label}」是空的`, `填上${label}`)
  }
  for (const f of content.fields) {
    required('需求欄位', f, 'name', '欄位名稱')
    if (!FIELD_TYPES.includes(f.type)) add('需求欄位', f.row, '型別', `型別「${f.type}」不是 ${FIELD_TYPES.join('、')} 之一`, `改成 ${FIELD_TYPES.join('、')} 其中一個`)
    if (!YES_NO.includes(f.required)) add('需求欄位', f.row, '必填', `必填「${f.required}」要寫是或否`, '改成「是」或「否」')
    if (!LEAD_KEYS.includes(f.lead_key)) add('需求欄位', f.row, '線索三要素', `線索三要素「${f.lead_key}」不是窗口、啟動時間、預算之一`, '改成窗口、啟動時間、預算，或留空')
  }
  for (const p of content.params) {
    required('試算參數', p, 'name', '參數名稱')
    if (!NUMBER.test(p.value)) add('試算參數', p.row, '數值', `數值「${p.value}」不是數字`, '填數字，例如 0.15 或 1200（不要加單位或千分位）')
  }
  for (const d of content.derived) {
    required('衍生計算', d, 'name', '名稱')
    required('衍生計算', d, 'formula', '公式')
  }
  for (const it of content.items) {
    required('計價項目', it, 'name', '項目名稱')
    required('計價項目', it, 'category', '類別')
    required('計價項目', it, 'formula', '金額公式')
  }
  for (const s of content.scope) {
    required('範圍項目', s, 'item', '項目')
    required('範圍項目', s, 'condition', '條件')
    if (!SCOPE_VALUES.includes(s.when_true)) add('範圍項目', s.row, '條件成立時', `「${s.when_true}」要寫包含、不包含或留空`, '改成「包含」「不包含」或留空')
    if (!SCOPE_VALUES.includes(s.when_false)) add('範圍項目', s.row, '條件不成立時', `「${s.when_false}」要寫包含、不包含或留空`, '改成「包含」「不包含」或留空')
  }
  for (const m of content.reminders) {
    required('提醒設定', m, 'name', '名稱')
    if (!NUMBER.test(m.value)) add('提醒設定', m.row, '數值', `數值「${m.value}」不是數字`, '填數字，例如 3')
  }

  // 代碼：公式認得的寫法；需求欄位、試算參數、衍生、項目共用一組代碼，不能重複；提醒設定自己一組
  const checkCodes = (groups) => {
    const seen = new Map()
    for (const [sheet, list] of groups) {
      for (const it of list) {
        if (it.code === '') add(sheet, it.row, '代碼', '代碼是空的', '填英文代碼，例如 unit_cost')
        else if (!CODE.test(it.code)) add(sheet, it.row, '代碼', `代碼「${it.code}」只能用英文字母、數字、底線，而且不能數字開頭`, '改成英文代碼，例如 unit_cost')
        else if (seen.has(it.code)) add(sheet, it.row, '代碼', `代碼「${it.code}」重複（${seen.get(it.code)}已經用過）`, '換一個不重複的代碼')
        else seen.set(it.code, `${sheet}第 ${it.row} 列`)
      }
    }
  }
  checkCodes([['需求欄位', content.fields], ['試算參數', content.params], ['衍生計算', content.derived], ['計價項目', content.items]])
  checkCodes([['提醒設定', content.reminders]])

  // 4. 公式語法（CALC-04）：衍生計算 → 計價項目（由上而下，CALC-09）→ 範圍項目的條件
  const known = [...content.fields, ...content.params].map((x) => x.code).filter((c) => CODE.test(c))
  const FIELD = { 衍生計算: '公式', 計價項目: '金額公式', 範圍項目: '條件' }
  const formulaRows = [
    ...content.derived.filter((d) => d.formula !== '').map((d) => ({ sheet: '衍生計算', row: d.row, code: d.code, formula: d.formula })),
    ...content.items.filter((i) => i.formula !== '').map((i) => ({ sheet: '計價項目', row: i.row, code: i.code, formula: i.formula })),
    ...content.scope.filter((s) => s.condition !== '').map((s) => ({ sheet: '範圍項目', row: s.row, formula: s.condition })),
  ]
  for (const e of checkFormulaRows(formulaRows, known)) {
    add(e.sheet, e.row, FIELD[e.sheet], e.reason, SUGGEST_FORMULA, 'formula')
  }

  errors.sort((a, b) => CONFIG_SHEETS.indexOf(a.sheet) - CONFIG_SHEETS.indexOf(b.sheet) || (a.row ?? 0) - (b.row ?? 0))
  const ok = errors.length === 0
  return { ok, errors, content: ok ? finalize(content) : null }
}

// 必填與否轉成 true／false，其他照文字存
function finalize(content) {
  return { ...content, fields: content.fields.map((f) => ({ ...f, required: f.required === '是' })) }
}
