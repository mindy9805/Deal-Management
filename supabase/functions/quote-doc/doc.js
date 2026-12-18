// 客戶版報價資料：從一版報價「建立後就不會再變」的資料組出報價單要印的內容（步驟 6 設計 A-098 R-1～R-5）。
// 來源只有四筆：這一版報價、它的試算結果、試算用的產業設定版本、需求單（匯入案件沒有試算時才用）；
// 核准後這四筆都鎖住（APV-08），所以預覽、docx、PDF 讀的是同一份、每次一樣的資料（NFR-01）。
// 只放客戶能看的欄位（白名單，QUOTE-01）：沒有成本、管理費、毛利率、底價、議價提示、核准層級、單項金額。
// 金額只讀這一版存好的值；月費拆分在這裡用分數算，前端與套版程式不做任何運算（CORE-03、SYS-INV-001）。
// 條件只交給既有的公式解譯器（CALC-04、SYS-INV-002）；只看設定檔內容，不看產業名稱（CORE-01）。
// 純 JavaScript：後端函式 quote-doc（Deno）與 node --test 共用。
import { add, cmp, div, fromInt, isZero, mul, round, sub, toSafeInteger } from '../_shared/formula/decimal.js'
import { CalcError, evaluate } from '../_shared/formula/evaluate.js'
import { collectRefs, parseFormula } from '../_shared/formula/parser.js'
import { plainValue, TAX_LABEL, valuesOf } from '../calc/engine.js'

// APV-03：「計價項目」的金額公式引用合約月數，就是月費制（「設定檔的計價項目已乘合約月數」；設計 R-4、Q-098-3）
const MONTHS_CODE = 'contract_months'
// APV-03：類別是「前置」的算前置費，其餘（含手動項目）算月費
const SETUP_CATEGORY = '前置'
const INCLUDE = '包含'
const EXCLUDE = '不包含'

const fail = (reason, where = {}) => ({ ok: false, error: { reason, sheet: null, row: null, ...where } })
const isMoney = (v) => Number.isSafeInteger(v) && v >= 0
const textOrNull = (v) => (typeof v === 'string' && v.trim() !== '' ? v : null)

// QUOTE-03、APV-08：有效天數讀這一版用的產業設定「提醒設定」quote_valid_days（日曆天）；沒有或不是正整數就擋下，不補預設值
export function validDaysOf(content) {
  const entry = (content?.reminders ?? []).find((r) => r?.code === 'quote_valid_days')
  const text = String(entry?.value ?? '').trim()
  if (!/^\d{1,4}$/.test(text) || Number(text) <= 0) {
    return fail('產業設定沒有正確的報價有效天數（提醒設定 quote_valid_days）', { sheet: '提醒設定', row: entry?.row ?? null })
  }
  return { ok: true, days: Number(text) }
}

// QUOTE-02（設計 R-3）：範圍清單＝設定檔「範圍項目」逐列算條件，成立照「條件成立時」、不成立照「條件不成立時」，空白不列；
// 照設定檔的順序。業務手動新增的項目（設定檔沒有的，例如燈條、雨備）列進包含，排在後面；
// 和設定檔已列的同名就不重複列，原本列在「不包含」的改列「包含」（業務特別加了，Q-098-5）。
// 條件用的值和這一版試算相同（fieldValues、manualItems 讀試算存的 inputs）；算不出來就整份回錯誤，指出列號。
// 條件用到「選填」且沒填的欄位（例如需要結案報告）：當作條件不成立，照「條件不成立時」列
// （PRD 沒寫，組內決定 Q-103-1，2026-12-17：選填表示沒填不該卡住流程，列「不包含」也不會讓客戶誤以為有附）；
// 必填欄位沒填仍然擋下。
export function scopeOf({ content, fieldValues = {}, manualItems = [] }) {
  const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')
  const unfilled = new Set((content?.fields ?? [])
    .filter((f) => f.required === false && blank(plainValue(fieldValues?.[f.code]))) // REQ-01
    .map((f) => f.code))
  const rows = []
  for (const row of content?.scope ?? []) {
    const parsed = parseFormula(String(row.condition ?? ''))
    if (!parsed.ok) return fail(`範圍項目「${row.item}」的條件寫法有誤：${parsed.error.reason}`, { sheet: '範圍項目', row: row.row ?? null })
    rows.push({ row, ast: parsed.ast, unfilled: collectRefs(parsed.ast).some((code) => unfilled.has(code)) })
  }
  const values = valuesOf({ content, fieldValues, manualItems, conditions: rows.filter((r) => !r.unfilled).map((r) => r.row) })
  if (!values.ok) return { ok: false, error: values.error }

  const included = []
  const excluded = []
  for (const { row, ast, unfilled: notGiven } of rows) {
    let holds = false
    if (!notGiven) {
      const where = { sheet: '範圍項目', row: row.row ?? null }
      try {
        const v = evaluate(ast, values.lookup)
        if (v.kind === 'bool') holds = v.b
        else if (v.kind === 'num') holds = !isZero(v.r)
        else return fail(`範圍項目「${row.item}」的條件要算出是或否，不能是文字`, where)
      } catch (e) {
        if (e instanceof CalcError) return fail(`範圍項目「${row.item}」的條件算不出來：${e.reason}`, where)
        throw e
      }
    }
    const side = holds ? row.when_true : row.when_false
    if (side === INCLUDE) included.push(row.item)
    else if (side === EXCLUDE) excluded.push(row.item)
  }

  for (const item of manualItems ?? []) {
    const name = textOrNull(item?.name)?.trim()
    if (!name) continue
    if (!included.includes(name)) included.push(name)
    const at = excluded.indexOf(name)
    if (at >= 0) excluded.splice(at, 1)
  }
  return { ok: true, included, excluded }
}

// APV-03（設計 R-4）：月費制才拆。整約未稅 P 依月費類成本 Cm 與前置類成本 Cs 的比例拆開：
//   月費＝四捨五入（P × Cm ÷（Cm＋Cs）÷ 合約月數），用分數算、0.5 進位；前置費＝P − 月費 × 月數（尾差放前置費）。
//   所以「月費 × 月數＋前置費＝整約未稅」一定成立。
// items：這一版試算存的計價項目（含手動項目，手動項目算月費類）。月數讀需求單的 contract_months。
// 擋下：月數不是正整數、成本合計是 0、前置費算出來小於 0。
export function isMonthlyConfig(content) {
  return (content?.items ?? []).some((it) => {
    const parsed = parseFormula(String(it?.formula ?? ''))
    return parsed.ok && collectRefs(parsed.ast).includes(MONTHS_CODE)
  })
}

export function monthlyOf({ content, items = [], fieldValues = {}, priceNet }) {
  if (!isMonthlyConfig(content)) return { ok: true, monthly: null }

  const raw = plainValue(fieldValues?.[MONTHS_CODE]) // REQ-01
  const months = typeof raw === 'number' ? raw : /^\d+$/.test(String(raw ?? '').trim()) ? Number(String(raw).trim()) : NaN
  if (!Number.isSafeInteger(months) || months <= 0) return fail('需求單的合約月數要是正整數，才能拆每月費用與前置費')
  if (!isMoney(priceNet) || priceNet <= 0) return fail('這一版沒有整約未稅報價，無法拆每月費用')

  let setupCost = fromInt(0)
  let monthlyCost = fromInt(0)
  for (const it of items ?? []) {
    if (!isMoney(it?.amount)) return fail(`計價項目「${it?.name ?? ''}」的金額不是整數元，無法拆每月費用`)
    if (!it.manual && it.category === SETUP_CATEGORY) setupCost = add(setupCost, fromInt(it.amount))
    else monthlyCost = add(monthlyCost, fromInt(it.amount))
  }
  const total = add(setupCost, monthlyCost)
  if (isZero(total)) return fail('計價項目的成本合計是 0，無法依成本比例拆每月費用')

  const P = fromInt(priceNet)
  const fee = round(div(div(mul(P, monthlyCost), total), fromInt(months)))
  const setup = sub(P, mul(fee, fromInt(months)))
  if (cmp(setup, fromInt(0)) < 0) return fail('每月費用進位後超過整約未稅報價，前置費會是負的，請調整報價')
  return { ok: true, monthly: { monthly_fee: toSafeInteger(fee), months, setup_fee: toSafeInteger(setup) } }
}

// 組出客戶版報價資料（設計 R-2：欄位照 c-3 提示詞第 3 點）。
// quote：這一版報價（price_net、tax、gross、quote_no、quote_date、valid_until）
// calc：這一版的試算結果（items、inputs）；匯入案件改價沒有試算時是 null，範圍改用 requirement.field_values
// config：這一版用的產業設定（content）；client：試用客戶（公司名稱）；caseRow：案件（客戶與窗口）；owner：負責業務
// lockedAt：核准完成的時間（PDF 的建立時間用它，INV-3）
export function buildCustomerQuote({ quote, calc, config, requirement, client, caseRow, owner, lockedAt = null }) {
  const content = config?.content
  if (!content) return fail('找不到這一版用的產業設定，無法產生報價單')
  // CORE-03：金額只讀這一版存好的整數元
  if (![quote?.price_net, quote?.tax, quote?.gross].every(isMoney)) return fail('這一版報價的金額不完整，無法產生報價單')

  const valid = validDaysOf(content)
  if (!valid.ok) return valid

  const items = calc?.items ?? []
  const fieldValues = calc ? calc.inputs?.field_values ?? {} : requirement?.field_values ?? {}
  const manualItems = items.filter((it) => it?.manual)

  const scope = scopeOf({ content, fieldValues, manualItems })
  if (!scope.ok) return scope

  if (!calc && isMonthlyConfig(content)) return fail('這一版沒有試算結果，無法依成本比例拆每月費用')
  const split = monthlyOf({ content, items, fieldValues, priceNet: quote.price_net })
  if (!split.ok) return split

  return {
    ok: true,
    data: {
      company: { name: client?.name ?? null, address: null, phone: null }, // 系統只有公司名稱（設計 A-2）
      quote_no: quote.quote_no ?? null, // APV-08：寄出時才帶入，還沒寄出是 null
      quote_date: quote.quote_date ?? null,
      valid_until: quote.valid_until ?? null,
      valid_days: valid.days,
      customer: {
        name: caseRow?.customer_name ?? null,
        contact_name: caseRow?.contact_name ?? null,
        contact_email: caseRow?.contact_email ?? null,
      },
      owner: { name: owner?.name ?? null, email: owner?.email ?? null },
      // QUOTE-01：只列名稱，不列單項金額；金額是 0 的計價項目（例如不要舞台）不列，手動項目一律列（設計 A-1）
      items: items.filter((it) => it?.manual || it?.amount > 0).map((it) => ({ name: it.name, detail: null })),
      monthly: split.monthly,
      price_net: quote.price_net,
      tax_label: TAX_LABEL,
      tax: quote.tax,
      gross: quote.gross,
      scope_included: scope.included,
      scope_excluded: scope.excluded,
      note: null,
      locked_at: lockedAt ?? null,
    },
  }
}

// ── 6-c：寄前掃描的文字與報價信內容（設計 R-6、R-9；A-104 的變更）──

const oneLine = (v) => String(v ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()

// QUOTE-01、SEC-04（設計 R-6）：把客戶版報價資料轉成一行一行的文字，每行標出是報價單的哪一欄。
// 這些文字交給寄信出口的 previewMail 掃描（和寄信時同一套規則，A-104）；沒有值的欄位不列。
// 金額照存好的整數原樣列出（掃描比對數字用），不格式化、不計算（CORE-03）。
export function scanLines(data) {
  const lines = []
  const add = (label, value) => {
    const text = oneLine(value)
    if (text) lines.push({ label, text })
  }
  add('公司名稱', data.company?.name)
  add('報價單號', data.quote_no)
  add('報價日', data.quote_date)
  add('有效期限', data.valid_until)
  add('客戶', data.customer?.name)
  add('窗口', data.customer?.contact_name)
  add('窗口信箱', data.customer?.contact_email)
  add('負責業務', data.owner?.name)
  add('業務信箱', data.owner?.email)
  ;(data.items ?? []).forEach((it, i) => {
    add(`項目明細第 ${i + 1} 項`, it?.name)
    add(`項目明細第 ${i + 1} 項的說明`, it?.detail)
  })
  if (data.monthly) {
    add('每月費用', data.monthly.monthly_fee)
    add('合約月數', data.monthly.months)
    add('前置費', data.monthly.setup_fee)
  }
  add('未稅', data.price_net)
  add('稅額', data.tax)
  add('含稅總價', data.gross)
  ;(data.scope_included ?? []).forEach((t, i) => add(`範圍包含第 ${i + 1} 項`, t))
  ;(data.scope_excluded ?? []).forEach((t, i) => add(`範圍不包含第 ${i + 1} 項`, t))
  add('備註', data.note)
  return lines
}

const PENDING = '寄出時帶入'

// FLOW-03、QUOTE-06（設計 R-9）：報價信的主旨與內文。主旨「報價單 單號」；內文是固定的問候、有效期限與聯絡人，不放金額。
// 還沒寄出（沒有單號、有效期限）時用「寄出時帶入」代替，讓 W07 預覽也能先掃描。
export function quoteMailOf(data) {
  const to = [oneLine(data.customer?.name), oneLine(data.customer?.contact_name)].filter(Boolean).join(' ')
  const quoteNo = oneLine(data.quote_no)
  const company = oneLine(data.company?.name)
  return {
    subject: quoteNo ? `報價單 ${quoteNo}` : `報價單（${PENDING}單號）`,
    text: [
      `${to || '您好'} 您好：`,
      '',
      `感謝您的詢價。附件是${company}的報價單${quoteNo ? ` ${quoteNo}` : ''}（PDF），請參閱。`,
      `報價有效期限至 ${oneLine(data.valid_until) || PENDING}。`,
      '如有任何問題，歡迎與我聯絡。',
      '',
      oneLine(data.owner?.name),
      oneLine(data.owner?.email),
    ].join('\n').trimEnd(),
  }
}
