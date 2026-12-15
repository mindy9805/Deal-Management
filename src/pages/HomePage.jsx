import { Link } from 'react-router-dom'

export default function HomePage() {
  return (
    <main>
      <h1>Hello 千早</h1>
      <p>
        <Link to="/test">前往測試頁</Link>
      </p>
    </main>
  )
}
