// W10「系統設定」頁籤（mockup wf10x5；FLOW-03、RPT-01、EXT-01、CORE-05、DEMO-01、PERM-04；1-c）。
// 業務主管改追問信寄出方式、週報產出日（client_settings，存檔馬上生效）。
// 基準日、收信間隔、測試信箱模式在 system_settings，前端不能改（INV-9），只顯示（組內在 Supabase 後台改）。
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import { dateFull } from '../../lib/format.js'
import { supabase } from '../../lib/supabase.js'
import { useSession } from '../../lib/session.js'
import { useSettings } from '../../lib/settings.js'
import { SEND_MODE_OPTIONS, testModeLabel, WEEKDAY_OPTIONS } from './w10-core.js'
import { noRowsError, readableError } from './data.js'
import { Loading, Notice } from './ui.jsx'

export default function SystemTab() {
  const { client } = useSession()
  const { systemSettings, clientSettings, loading } = useSettings()
  const [form, setForm] = useState(null) // null＝還沒動過，用資料庫的值
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)

  if (loading) return <Loading />
  if (!systemSettings || !clientSettings) return <Notice kind="danger" label="讀取失敗">讀不到設定，請重新整理。</Notice>

  const values = form ?? { followup_send_mode: clientSettings.followup_send_mode, weekly_report_weekday: clientSettings.weekly_report_weekday }

  async function save() {
    setBusy(true)
    const { data, error } = await supabase
      .from('client_settings')
      .update({ followup_send_mode: values.followup_send_mode, weekly_report_weekday: Number(values.weekly_report_weekday) })
      .eq('client_code', client.code)
      .select('followup_send_mode, weekly_report_weekday')
    setBusy(false)
    const fail = error ? readableError(error) : noRowsError(data)
    if (fail) {
      setMessage({ kind: 'danger', label: '沒有存檔', text: fail })
      return
    }
    // 存好後畫面照資料庫回傳的值顯示（重新整理時 useSettings 會重讀）
    setForm({ followup_send_mode: data[0].followup_send_mode, weekly_report_weekday: data[0].weekly_report_weekday })
    setMessage({ kind: 'success', label: '已存檔', text: '追問信寄出方式與週報產出日已更新，馬上生效' })
  }

  const minutes = systemSettings.reply_fetch_interval_minutes
  const select = (id, label, key, options) => (
    <div className="cd-field">
      <label className="app-visually-hidden" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="cd-select" value={values[key]} onChange={(ev) => setForm({ ...values, [key]: ev.target.value })}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  )

  return (
    <section className="app-stack-sm" data-rule="FLOW-03、EXT-01、RPT-01、CORE-05、DEMO-01">
      {message && <Notice kind={message.kind} label={message.label}>{message.text}</Notice>}
      <DataTable
        caption="系統設定"
        rowHeader
        columns={['設定', '目前值', '誰可以改']}
        rows={[
          { key: 'send', cells: ['追問信寄出方式', select('sys-send', '追問信寄出方式', 'followup_send_mode', SEND_MODE_OPTIONS), '業務主管'] },
          { key: 'weekday', cells: ['週報產出日', select('sys-weekday', '週報產出日', 'weekly_report_weekday', WEEKDAY_OPTIONS), '業務主管'] },
          { key: 'reply', cells: ['收取回信間隔', `${minutes === 60 ? '每小時' : `每 ${minutes} 分鐘`}（唯讀）`, '展示期由組內設定'] },
          { key: 'base', cells: ['基準日', `${dateFull(systemSettings.base_date)}（唯讀）`, '展示期由組內設定'] },
          {
            key: 'test',
            cells: ['測試信箱模式', `${testModeLabel(systemSettings.test_mode)}／${systemSettings.test_mailbox || '測試信箱還沒設定'}（唯讀）`, '展示期由組內設定'],
          },
        ]}
      />
      <div className="app-row">
        <Button kind="primary" onClick={save} disabled={busy}>
          存檔
        </Button>
      </div>
    </section>
  )
}
