// W10 各頁籤共用：讀資料、資料庫錯誤訊息（1-c）。
import { useEffect, useRef, useState } from 'react'

// 讀資料：load() 回傳 Supabase 的 { data, error }；回傳 { rows, error, loading, reload }
// key：讀的條件（例如公司代碼），key 變了或呼叫 reload() 就重讀
export function useRows(load, key) {
  const [state, setState] = useState({ rows: null, error: null })
  const [version, setVersion] = useState(0)
  const loadRef = useRef(load)
  useEffect(() => {
    loadRef.current = load // 永遠用最新的 load，但只在 key、version 變時重讀
  })
  useEffect(() => {
    let active = true
    loadRef.current().then(({ data, error }) => {
      if (active) setState({ rows: data ?? null, error: error ? readableError(error) : null })
    })
    return () => {
      active = false
    }
  }, [key, version])
  return { ...state, loading: state.rows === null && state.error === null, reload: () => setVersion((v) => v + 1) }
}

// 資料庫錯誤 → 白話訊息。duplicate：違反「不能重複」時要說的話。
// 資料庫觸發器的訊息本身就是白話（例：總經理的資料只有同公司的總經理能新增或修改、這個信箱和展示帳號重複），照原文顯示。
const chinese = (error) => (error.message && /[一-鿿]/.test(error.message) ? error.message : null)

export function readableError(error, duplicate = '這筆資料已經有了，不能重複') {
  if (!error) return null
  if (error.code === '23505') return chinese(error) ?? duplicate
  if (error.code === '42501') return chinese(error) ?? '沒有權限做這件事（PERM-04）'
  if (error.code === '23514') return '值不在允許的範圍內'
  return `存檔失敗：${error.message || '請稍後再試'}`
}

// 修改、刪除時資料庫用列級權限擋下，不會回錯誤、只會「沒有改到任何一列」。
// 所以寫入都加 .select()，沒拿回資料就當成被拒絕（AC-7：資料庫拒絕，不只是按鈕反灰）。
export function noRowsError(data) {
  return Array.isArray(data) && data.length === 0 ? '沒有權限修改這筆資料，或資料已經不在了（PERM-04）' : null
}
