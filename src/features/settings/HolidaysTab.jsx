// W10「假日表與自訂放假日」頁籤（mockup wf10x4；FUP-05、FUP-09、PERM-04；1-c）。
// 官方假日表三家共用、唯讀（只有後端能寫；每年自動匯入不在步驟 1）。業務主管確認假日表、新增刪除自訂放假日，存檔馬上生效。
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import Modal from '../../components/Modal.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { dateFull, dateTime } from '../../lib/format.js'
import { supabase } from '../../lib/supabase.js'
import { useSession } from '../../lib/session.js'
import { coverageEnd, officialHolidays, validateCustomHoliday } from './w10-core.js'
import { noRowsError, readableError, useRows } from './data.js'
import { Field, Loading, Notice } from './ui.jsx'

export default function HolidaysTab() {
  const { client } = useSession()
  // 只讀放假的日子（一年約一百多天）；整張日曆一天一列，全讀會超過 Supabase 一次最多 1000 列
  const official = useRows(
    () => supabase.from('holidays').select('date, weekday, is_holiday, note').eq('is_holiday', 2).order('date'),
    'all',
  )
  // FUP-09：假日表涵蓋到哪一天＝日曆最後一天，另外只讀一列
  const last = useRows(() => supabase.from('holidays').select('date').order('date', { ascending: false }).limit(1), 'all')
  const confirmations = useRows(
    () => supabase.from('holiday_confirmations').select('year, confirmed_at').eq('client_code', client.code),
    client.code,
  )
  const custom = useRows(
    () => supabase.from('client_holidays').select('id, date, note').eq('client_code', client.code).order('date'),
    client.code,
  )
  const [adding, setAdding] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [errors, setErrors] = useState({})
  const [saveError, setSaveError] = useState(null)
  const [saved, setSaved] = useState(null)
  const [busy, setBusy] = useState(false)

  const allDays = official.rows ?? []
  const end = coverageEnd(last.rows ?? [])
  const year = end ? Number(end.slice(0, 4)) : null
  const confirmed = (confirmations.rows ?? []).find((c) => c.year === year)

  // FUP-05：業務主管確認官方假日表（記下是誰、什麼時候；確認者由資料庫觸發器填）
  async function confirm() {
    setBusy(true)
    const { error } = await supabase.from('holiday_confirmations').insert({ client_code: client.code, year }).select('year')
    setBusy(false)
    if (error) {
      setSaved(null)
      setSaveError(readableError(error, `${year} 年的假日表已經確認過了`))
      return
    }
    setSaveError(null)
    setSaved(`已確認 ${year} 年的假日表`)
    confirmations.reload()
  }

  async function add() {
    const e = validateCustomHoliday(adding)
    setErrors(e)
    if (Object.keys(e).length) return
    setBusy(true)
    const { error } = await supabase
      .from('client_holidays')
      .insert({ client_code: client.code, date: adding.date, note: adding.note.trim() || null })
      .select('id')
    setBusy(false)
    if (error) {
      setSaveError(readableError(error, '這一天已經是自訂放假日了'))
      return
    }
    setSaved(`已新增自訂放假日：${dateFull(adding.date)}（馬上生效）`)
    setAdding(null)
    custom.reload()
  }

  async function remove() {
    setBusy(true)
    const { data, error } = await supabase.from('client_holidays').delete().eq('id', removing.id).select('id')
    setBusy(false)
    const message = error ? readableError(error) : noRowsError(data)
    if (message) {
      setSaveError(message)
      return
    }
    setSaved(`已刪除自訂放假日：${dateFull(removing.date)}`)
    setRemoving(null)
    custom.reload()
  }

  return (
    <div className="app-stack" data-rule="FUP-05、FUP-09、PERM-04">
      {saved && <Notice kind="success" label="已存檔">{saved}</Notice>}
      {saveError && adding === null && removing === null && <Notice kind="danger" label="沒有存檔">{saveError}</Notice>}

      <section className="app-stack-sm" aria-labelledby="w10-hol">
        <h2 id="w10-hol" className="app-h2">
          假日表（官方辦公日曆）
        </h2>
        {(official.error || last.error) && <Notice kind="danger" label="讀取失敗">{official.error || last.error}</Notice>}
        {official.loading || last.loading ? (
          <Loading />
        ) : allDays.length === 0 ? (
          <div className="cd-empty">還沒有匯入官方假日表。每年自動匯入在步驟 4 製作；在那之前由組內在後台匯入。</div>
        ) : (
          <>
            <DataTable
              caption="假日表"
              columns={['西元日期', '星期', '是否放假', '備註']}
              rows={officialHolidays(allDays).map((h) => ({ key: h.date, cells: [h.date, h.weekday ?? '', String(h.is_holiday), h.note ?? ''] }))}
            />
            {end && (
              <div className="app-row" data-rule="FUP-05、FUP-09">
                <span className="app-sm">涵蓋到 {dateFull(end)}；之後的日子只跳過週末並標註</span>
                {confirmed ? (
                  <StatusTag kind="success">已確認（{dateTime(confirmed.confirmed_at)}）</StatusTag>
                ) : (
                  <Button kind="primary" onClick={confirm} disabled={busy || confirmations.loading}>
                    確認 {year} 年假日表
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </section>

      <section className="app-stack-sm" aria-labelledby="w10-custom">
        <h2 id="w10-custom" className="app-h2">
          自訂放假日（存檔後馬上生效）
        </h2>
        {custom.error && <Notice kind="danger" label="讀取失敗">{custom.error}</Notice>}
        {custom.loading ? (
          <Loading />
        ) : (custom.rows ?? []).length ? (
          <DataTable
            caption="自訂放假日"
            columns={['日期', '說明', '動作']}
            rows={custom.rows.map((c) => ({
              key: c.id,
              cells: [
                dateFull(c.date),
                c.note ?? '',
                <Button
                  key="del"
                  kind="danger"
                  onClick={() => {
                    setSaveError(null)
                    setRemoving(c)
                  }}
                >
                  刪除
                </Button>,
              ],
            }))}
          />
        ) : (
          <div className="cd-empty">還沒有自訂放假日。</div>
        )}
        <div className="app-row">
          <Button
            kind="primary"
            onClick={() => {
              setAdding({ date: '', note: '' })
              setErrors({})
              setSaveError(null)
            }}
          >
            ＋ 新增放假日
          </Button>
        </div>
      </section>

      <Modal
        open={adding !== null}
        title="新增自訂放假日"
        onClose={() => setAdding(null)}
        footer={
          <Button kind="primary" onClick={add} disabled={busy}>
            存檔（馬上生效）
          </Button>
        }
      >
        {adding && (
          <div className="app-stack-sm">
            <Field id="h-date" label="日期" error={errors.date}>
              <input
                id="h-date"
                className="cd-input"
                type="date"
                value={adding.date}
                onChange={(ev) => setAdding({ ...adding, date: ev.target.value })}
                aria-invalid={!!errors.date}
              />
            </Field>
            <Field id="h-note" label="說明">
              <input id="h-note" className="cd-input" value={adding.note} onChange={(ev) => setAdding({ ...adding, note: ev.target.value })} />
            </Field>
            {saveError && <Notice kind="danger" label="沒有存檔">{saveError}</Notice>}
          </div>
        )}
      </Modal>

      <Modal
        open={removing !== null}
        title="刪除自訂放假日"
        onClose={() => setRemoving(null)}
        footer={
          <Button kind="danger" onClick={remove} disabled={busy}>
            確定刪除
          </Button>
        }
      >
        {removing && (
          <div className="app-stack-sm">
            <p>要刪除 {dateFull(removing.date)}（{removing.note ?? '沒有說明'}）嗎？刪除後馬上生效，這一天不再算自訂放假日。</p>
            {saveError && <Notice kind="danger" label="沒有刪除">{saveError}</Notice>}
          </div>
        )}
      </Modal>
    </div>
  )
}
