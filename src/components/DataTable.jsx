// 表格（照 mockup js/app.js 的 table()）。
// columns：[{ label, money }]，money 為 true 的欄位數字靠右對齊；也可以直接寫字串 ['案件', '狀態']。
// rows：每一列是 { key, cells: [...], className }，或直接是一個陣列 [...]。
// rowHeader 為 true 時，每列第一格當列標題（螢幕閱讀器會唸）。
// caption：表格名稱，畫面上看不到，給螢幕閱讀器用。

export default function DataTable({ columns: cols, rows, rowHeader = false, caption, className, ...rest }) {
  const columns = cols.map((c) => (typeof c === 'string' ? { label: c } : c))
  return (
    <div className="cd-table-wrap" {...rest}>
      <table className={className ? `cd-table ${className}` : 'cd-table'}>
        {caption && <caption className="app-visually-hidden">{caption}</caption>}
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th key={i} scope="col" className={c.money ? 'cd-money' : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => {
            const row = Array.isArray(r) ? { cells: r } : r
            return (
              <tr key={row.key ?? ri} className={row.className}>
                {row.cells.map((cell, ci) => {
                  const money = columns[ci] && columns[ci].money ? 'cd-money' : undefined
                  return rowHeader && ci === 0 ? (
                    <th key={ci} scope="row" className={money}>
                      {cell}
                    </th>
                  ) : (
                    <td key={ci} className={money}>
                      {cell}
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
