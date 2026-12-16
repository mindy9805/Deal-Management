// W10「核准門檻」頁籤（mockup wf10gx1；APV-02、APV-03、PERM-04；1-c）。
// 只有總經理能改（業務主管的頁籤反灰；資料庫列級權限也只放行同公司總經理）。
// 這裡只把輸入換成資料庫格式，不做金額計算（CORE-03）。
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import { money } from '../../lib/format.js'
import { supabase } from '../../lib/supabase.js'
import { useSession } from '../../lib/session.js'
import { decimalToPercent, parseAmount, percentToDecimal } from './w10-core.js'
import { noRowsError, readableError, useRows } from './data.js'
import { Field, Loading, Notice } from './ui.jsx'

export default function ThresholdsTab() {
  const { client } = useSession()
  const current = useRows(
    // margin_min 用文字讀回，不經過浮點（極小或很多位小數也照原樣顯示）
    () => supabase.from('approval_thresholds').select('margin_min::text, gross_limit').eq('client_code', client.code),
    client.code,
  )
  const row = current.rows?.[0]
  const [form, setForm] = useState(null) // null＝還沒動過，用資料庫的值
  const [errors, setErrors] = useState({})
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)

  const values = form ?? (row ? { margin: decimalToPercent(row.margin_min), gross: money(row.gross_limit) } : null)

  async function save() {
    const margin = percentToDecimal(values.margin)
    const gross = parseAmount(values.gross)
    const e = {}
    if (margin === null) e.margin = '請填 0 到 100 之間的數字（例：15 代表 15%）'
    if (gross === null) e.gross = '請填大於 0 的整數金額（例：2,000,000）'
    setErrors(e)
    if (Object.keys(e).length) return
    setBusy(true)
    // margin 用字串送出，資料庫存成 numeric，不經過浮點（APV-02 用未四捨五入的毛利率比較）
    const { data, error } = await supabase
      .from('approval_thresholds')
      .update({ margin_min: margin, gross_limit: gross })
      .eq('client_code', client.code)
      .select('margin_min, gross_limit')
    setBusy(false)
    const fail = error ? readableError(error) : noRowsError(data)
    if (fail) {
      setMessage({ kind: 'danger', label: '沒有存檔', text: fail })
      return
    }
    setMessage({ kind: 'success', label: '已存檔', text: `毛利率門檻 ${decimalToPercent(margin)}%、金額門檻 ${money(gross)} 元，馬上生效` })
    setForm(null)
    current.reload()
  }

  if (current.loading) return <Loading />
  if (current.error) return <Notice kind="danger" label="讀取失敗">{current.error}</Notice>
  if (!values) return <Notice kind="warning" label="沒有資料">找不到本公司的核准門檻，請洽組內。</Notice>

  return (
    <section className="app-stack-sm" data-rule="APV-02、APV-03、PERM-04">
      {message && <Notice kind={message.kind} label={message.label}>{message.text}</Notice>}
      <div className="app-row">
        <Field id="th-margin" label="毛利率門檻（%，低於就加總經理）" error={errors.margin}>
          <input
            id="th-margin"
            className="cd-input app-num"
            inputMode="decimal"
            value={values.margin}
            onChange={(ev) => setForm({ ...values, margin: ev.target.value })}
            aria-invalid={!!errors.margin}
          />
        </Field>
        <Field id="th-gross" label="金額門檻（含稅，達到就加總經理）" error={errors.gross}>
          <input
            id="th-gross"
            className="cd-input app-num"
            inputMode="numeric"
            value={values.gross}
            onChange={(ev) => setForm({ ...values, gross: ev.target.value })}
            aria-invalid={!!errors.gross}
          />
        </Field>
      </div>
      <div className="app-row">
        <Button kind="primary" onClick={save} disabled={busy} data-rule="APV-02">
          存檔
        </Button>
      </div>
      <ul className="app-list app-muted">
        <li data-rule="APV-02、PERM-04">總經理維護；千早只提供預設值</li>
        <li data-rule="APV-02、APV-03">判定時毛利率用未四捨五入的值比較（例：14.96% 算低於 15%）</li>
      </ul>
    </section>
  )
}
