/* 報價單檔案產出：把「已經算好的報價資料」排成報價單（docx 與 PDF）
   - 這個模組只負責排版，所有內容都從 data 來（CORE-03：不估、不算、不改金額與日期）。
   - 不連資料庫、不呼叫網路、不讀網址、不下載檔案、不操作畫面。
   - docx 與 PDF 用同一份資料各自排版，內容一樣（QUOTE-06）。
   - 做法：先用 buildContent() 把 data 整理成「要印的文字」，兩種檔案都只讀這份整理結果，
     確保兩邊內容一致，而且 data 裡多出來的欄位一律碰不到（QUOTE-01）。 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from 'docx'
import pdfMake from 'pdfmake/build/pdfmake.js' // 加 .js：node --test 也讀得到（Vite 兩種都可以）
import { money } from '../../lib/format.js'

/* ---------- 版面設定（只有排版用的尺寸與顏色，沒有任何資料） ---------- */

const PAGE_WIDTH_CM = 21 // A4 直式
const PAGE_HEIGHT_CM = 29.7
const MARGIN_CM = 2 // 上下左右留白

const SIZE = { title: 20, heading: 13, body: 11, small: 9 } // 字級（pt）

const DOCX_FONT = 'Microsoft JhengHei' // 微軟正黑體
const PDF_FONT = 'NotoSansTC'
const PDF_FONT_FILE = 'NotoSansTC.ttf'

const GRAY_TEXT = '808080' // 「寄出時產生」用的灰字
const HEADER_FILL = 'EEEEEE' // 表頭淺灰底
const LINE_COLOR = '999999' // 表格細框線

/* 固定用語（版面文字，不是資料） */
const TITLE_TEXT = '報\u3000價\u3000單' // 字中間是全形空格
const SEND_PENDING = '寄出時產生' // APV-08
const NONE_TEXT = '無'
const BULLET = '・'
const PREVIEW_TITLE = '報價單預覽'

/* ---------- 共用小工具（只做顯示，不做計算） ---------- */

const isBlank = (v) => v === null || v === undefined || v === ''
const text = (v) => (isBlank(v) ? '' : String(v))
const showMoney = (v) => (isBlank(v) ? '' : money(v))

/* 「姓名／信箱」：缺哪一個就只印另一個 */
function nameAndEmail(name, email) {
  return [name, email].filter((v) => !isBlank(v)).join('／')
}

/* ---------- 第一步：把 data 整理成要印的內容（兩種檔案共用） ---------- */

function buildContent(data) {
  const d = data || {}
  const company = d.company || {}
  const customer = d.customer || {}
  const owner = d.owner || {}
  const monthly = d.monthly || null

  // APV-08 單號、報價日、有效期限在按寄出時才帶入；還沒寄出（null）時顯示「寄出時產生」（灰字）
  // QUOTE-03 報價日＝寄出日、有效期限＝報價日＋有效天數，都由後端算好，這裡只顯示
  // QUOTE-05 單號格式與改版的 -R1、-R2 由後端產生，這裡照樣顯示
  const sendField = (label, value) =>
    isBlank(value) ? { label, value: SEND_PENDING, pending: true } : { label, value: text(value), pending: false }

  const basicRows = [
    sendField('報價單號', d.quote_no),
    sendField('報價日', d.quote_date),
    sendField('有效期限', d.valid_until),
    { label: '客戶名稱', value: text(customer.name), pending: false },
    { label: '窗口', value: nameAndEmail(customer.contact_name, customer.contact_email), pending: false },
    { label: '負責業務', value: nameAndEmail(owner.name, owner.email), pending: false },
  ]

  // QUOTE-01 項目明細只列名稱與數量說明，不列單項金額（只讀 name、detail）
  const items = (Array.isArray(d.items) ? d.items : []).map((it) => ({
    name: text(it && it.name),
    detail: text(it && it.detail), // detail 是 null 時留空白
  }))

  // QUOTE-01 金額只列未稅、稅額、含稅；全部照 data 顯示，不相乘、不相加、不算稅、不檢查
  // APV-03 月費制先列每月費用、合約月數、前置費，再列整約未稅、稅額、含稅總價
  const amountRows = monthly
    ? [
        { label: '每月費用', value: showMoney(monthly.monthly_fee) },
        { label: '合約月數', value: isBlank(monthly.months) ? '' : `${monthly.months} 個月` }, // 不加千分位
        { label: '前置費', value: showMoney(monthly.setup_fee) },
        { label: '整約未稅', value: showMoney(d.price_net) },
        { label: text(d.tax_label), value: showMoney(d.tax) },
        { label: '含稅總價', value: showMoney(d.gross) },
      ]
    : [
        { label: '未稅合計', value: showMoney(d.price_net) },
        { label: text(d.tax_label), value: showMoney(d.tax) },
        { label: '含稅總價', value: showMoney(d.gross) },
      ]

  // QUOTE-02 範圍分「包含」與「不包含」兩段；空陣列時寫「無」
  const toLines = (list) => {
    const lines = (Array.isArray(list) ? list : []).filter((v) => !isBlank(v)).map((v) => `${BULLET}${v}`)
    return lines.length > 0 ? lines : [NONE_TEXT]
  }

  // 備註：有效天數照 data.valid_days 顯示；data.note 有值時再加一段
  const notes = []
  if (!isBlank(d.valid_days)) notes.push(`本報價單自報價日起 ${d.valid_days} 日內有效。`)
  if (!isBlank(d.note)) notes.push(text(d.note))

  const lockedAt = isBlank(d.locked_at) ? null : new Date(d.locked_at)

  return {
    docTitle: isBlank(d.quote_no) ? PREVIEW_TITLE : text(d.quote_no),
    lockedAt: lockedAt && !Number.isNaN(lockedAt.getTime()) ? lockedAt : null,
    companyLine: [company.name, company.address, company.phone].filter((v) => !isBlank(v)).join('｜'),
    basicRows,
    items,
    amountRows,
    included: toLines(d.scope_included),
    excluded: toLines(d.scope_excluded),
    notes,
  }
}

/* ---------- 第二步 A：排成 docx ---------- */

const cmToTwip = (cm) => Math.round((cm / 2.54) * 1440) // Word 的長度單位
const ptToHalfPt = (pt) => pt * 2 // Word 的字級單位是半點

const CONTENT_WIDTH = cmToTwip(PAGE_WIDTH_CM - MARGIN_CM * 2)
const DOCX_LINE = { style: BorderStyle.SINGLE, size: 4, color: LINE_COLOR } // size 4 = 0.5pt 細線
const DOCX_BORDERS = {
  top: DOCX_LINE,
  bottom: DOCX_LINE,
  left: DOCX_LINE,
  right: DOCX_LINE,
  insideHorizontal: DOCX_LINE,
  insideVertical: DOCX_LINE,
}

/* 文字裡有換行時，拆成多段 TextRun 並插入換行 */
function docxRuns(value, { size = SIZE.body, color } = {}) {
  return text(value)
    .split('\n')
    .map(
      (line, i) =>
        new TextRun({
          text: line,
          break: i > 0 ? 1 : undefined,
          size: ptToHalfPt(size),
          color,
          font: { ascii: DOCX_FONT, eastAsia: DOCX_FONT, hAnsi: DOCX_FONT, cs: DOCX_FONT },
        }),
    )
}

function docxParagraph(value, { size = SIZE.body, align = AlignmentType.LEFT, before = 0, after = 80, color } = {}) {
  return new Paragraph({
    alignment: align,
    spacing: { before, after },
    children: docxRuns(value, { size, color }),
  })
}

function docxHeading(value) {
  return docxParagraph(value, { size: SIZE.heading, before: 280, after: 120 })
}

/* rows：[{ header: true/false, cells: [{ text, right, gray }] }] */
function docxTable(widthRatios, rows) {
  const total = widthRatios.reduce((a, b) => a + b, 0)
  const widths = widthRatios.map((r) => Math.round((CONTENT_WIDTH * r) / total))
  return new Table({
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    borders: DOCX_BORDERS,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    rows: rows.map(
      (row) =>
        new TableRow({
          tableHeader: Boolean(row.header), // 跨頁時表頭重複
          children: row.cells.map(
            (cell, i) =>
              new TableCell({
                width: { size: widths[i], type: WidthType.DXA },
                shading: row.header ? { type: ShadingType.CLEAR, color: 'auto', fill: HEADER_FILL } : undefined,
                children: [
                  new Paragraph({
                    alignment: cell.right ? AlignmentType.RIGHT : AlignmentType.LEFT,
                    children: docxRuns(cell.text, { color: cell.gray ? GRAY_TEXT : undefined }),
                  }),
                ],
              }),
          ),
        }),
    ),
  })
}

export async function buildQuoteDocx(data) {
  const c = buildContent(data)
  const margin = cmToTwip(MARGIN_CM)

  const children = [
    docxParagraph(TITLE_TEXT, { size: SIZE.title, align: AlignmentType.CENTER, after: 80 }),
    docxParagraph(c.companyLine, { size: SIZE.small, align: AlignmentType.CENTER, after: 240 }),

    // 基本資料
    docxTable(
      [1, 3],
      [
        { header: true, cells: [{ text: '欄位' }, { text: '內容' }] },
        ...c.basicRows.map((r) => ({ cells: [{ text: r.label }, { text: r.value, gray: r.pending }] })),
      ],
    ),

    // 項目明細（QUOTE-01 這張表沒有金額欄）
    docxHeading('項目明細'),
    docxTable(
      [2, 3],
      [
        { header: true, cells: [{ text: '項目' }, { text: '數量與說明' }] },
        ...c.items.map((it) => ({ cells: [{ text: it.name }, { text: it.detail }] })),
      ],
    ),

    // 金額
    docxHeading('金額（元）'),
    docxTable(
      [3, 2],
      c.amountRows.map((r) => ({ cells: [{ text: r.label }, { text: r.value, right: true }] })),
    ),

    // 範圍（QUOTE-02）
    docxHeading('範圍包含'),
    ...c.included.map((line) => docxParagraph(line, { after: 60 })),
    docxHeading('範圍不包含'),
    ...c.excluded.map((line) => docxParagraph(line, { after: 60 })),

    // 備註
    docxHeading('備註'),
    ...c.notes.map((line) => docxParagraph(line, { after: 80 })),
  ]

  const doc = new Document({
    title: c.docTitle,
    styles: {
      default: {
        document: {
          run: {
            font: { ascii: DOCX_FONT, eastAsia: DOCX_FONT, hAnsi: DOCX_FONT, cs: DOCX_FONT },
            size: ptToHalfPt(SIZE.body),
          },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: cmToTwip(PAGE_WIDTH_CM),
              height: cmToTwip(PAGE_HEIGHT_CM),
              orientation: PageOrientation.PORTRAIT,
            },
            margin: { top: margin, right: margin, bottom: margin, left: margin },
          },
        },
        children,
      },
    ],
  })

  return Packer.toBlob(doc)
}

/* ---------- 第二步 B：排成 PDF ---------- */

const cmToPt = (cm) => (cm / 2.54) * 72
const hex = (h) => `#${h}`

/* 細框線、表頭淺灰底 */
const PDF_TABLE_LAYOUT = {
  hLineWidth: () => 0.5,
  vLineWidth: () => 0.5,
  hLineColor: () => hex(LINE_COLOR),
  vLineColor: () => hex(LINE_COLOR),
  paddingLeft: () => 5,
  paddingRight: () => 5,
  paddingTop: () => 3,
  paddingBottom: () => 3,
}

function pdfHeaderCell(value) {
  return { text: value, fillColor: hex(HEADER_FILL) }
}

function pdfTable(widths, headerCells, bodyRows) {
  const body = headerCells ? [headerCells.map(pdfHeaderCell), ...bodyRows] : bodyRows
  return {
    table: { headerRows: headerCells ? 1 : 0, widths, body },
    layout: PDF_TABLE_LAYOUT,
  }
}

function pdfHeading(value) {
  return { text: value, fontSize: SIZE.heading, margin: [0, 14, 0, 6] }
}

export async function buildQuotePdf(data, fontBase64) {
  const c = buildContent(data)

  // 只有一個中文字型檔，所以粗體、斜體都指向同一個檔；標題用字級大小區分
  pdfMake.vfs = { [PDF_FONT_FILE]: fontBase64 }
  pdfMake.fonts = {
    [PDF_FONT]: {
      normal: PDF_FONT_FILE,
      bold: PDF_FONT_FILE,
      italics: PDF_FONT_FILE,
      bolditalics: PDF_FONT_FILE,
    },
  }

  const margin = cmToPt(MARGIN_CM)

  const info = { title: c.docTitle }
  // 建立時間用鎖定時間，讓同一份資料每次產出一樣的檔案
  if (c.lockedAt) info.creationDate = c.lockedAt

  const docDefinition = {
    pageSize: 'A4',
    pageOrientation: 'portrait',
    pageMargins: [margin, margin, margin, margin],
    info,
    // Noto Sans TC 本身的行高已經偏高，不再額外放大，否則一頁容易放不下
    defaultStyle: { font: PDF_FONT, fontSize: SIZE.body, lineHeight: 1 },
    content: [
      { text: TITLE_TEXT, fontSize: SIZE.title, alignment: 'center', margin: [0, 0, 0, 4] },
      { text: c.companyLine, fontSize: SIZE.small, alignment: 'center', margin: [0, 0, 0, 12] },

      // 基本資料
      pdfTable(
        ['25%', '*'],
        ['欄位', '內容'],
        c.basicRows.map((r) => [r.label, r.pending ? { text: r.value, color: hex(GRAY_TEXT) } : r.value]),
      ),

      // 項目明細（QUOTE-01 這張表沒有金額欄）
      pdfHeading('項目明細'),
      pdfTable(
        ['40%', '*'],
        ['項目', '數量與說明'],
        c.items.map((it) => [it.name, it.detail]),
      ),

      // 金額
      pdfHeading('金額（元）'),
      pdfTable(
        ['60%', '*'],
        null,
        c.amountRows.map((r) => [r.label, { text: r.value, alignment: 'right' }]),
      ),

      // 範圍（QUOTE-02）
      pdfHeading('範圍包含'),
      ...c.included.map((line) => ({ text: line, margin: [0, 0, 0, 2] })),
      pdfHeading('範圍不包含'),
      ...c.excluded.map((line) => ({ text: line, margin: [0, 0, 0, 2] })),

      // 備註
      pdfHeading('備註'),
      ...c.notes.map((line) => ({ text: line, margin: [0, 0, 0, 4] })),
    ],
  }

  return new Promise((resolve, reject) => {
    try {
      pdfMake.createPdf(docDefinition).getBlob((blob) => resolve(blob))
    } catch (err) {
      reject(err)
    }
  })
}
