// 圖示：Design System ui-kit 的 8 個圓端線條圖示，加上鎖頭（照 mockup js/app.js 的 icon()）。
// 有 label 時唸給螢幕閱讀器聽；沒有 label 時只是裝飾。

const PATHS = {
  success: <path d="m5 12 4 4 10-10" />,
  warning: <path d="M12 3 2 20h20L12 3Zm0 6v4m0 3v1" />,
  danger: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m9 9 6 6m0-6-6 6" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5m0-8v1" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M7 3v4m10-4v4M3 10h18m-13 5 2 2 4-4" />
    </>
  ),
  sort: <path d="m7 9 5-5 5 5m-10 6 5 5 5-5" />,
  empty: <path d="M4 5h16v14H4zM7 12h10" />,
  loading: <path d="M12 3a9 9 0 1 1-9 9" />,
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
}

// name：success｜warning｜danger｜info｜calendar｜sort｜empty｜loading｜lock
export default function Icon({ name, label }) {
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }
  return (
    <svg
      className="cd-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...a11y}
    >
      {PATHS[name]}
    </svg>
  )
}
