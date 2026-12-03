import { useEffect, useState } from 'react'

function formatNow(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// 헤더 오른쪽 "● 실시간 · 2026.12.03 14:32" 표시 (10초마다 갱신)
function LiveClock() {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 10_000)
    return () => clearInterval(timer)
  }, [])

  return <span className="live">실시간 · {formatNow(now)}</span>
}

export default LiveClock
