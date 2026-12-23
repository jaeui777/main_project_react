import { useEffect, useState } from 'react'
import { useNotifications } from '../notification/notificationContext.js'

function formatNow(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// 종 아이콘 옆 "● 실시간 · 2026.12.03 14:32" 표시 (10초마다 갱신)
// 실시간 알림 연결이 끊긴 동안에는 주황색 "● 연결 끊김 · 시각"으로 바뀜
function LiveClock() {
  const [now, setNow] = useState(() => new Date())
  const lost = useNotifications()?.connected === false // 처음 연결하는 중(null)은 끊긴 것이 아님

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 10_000)
    return () => clearInterval(timer)
  }, [])

  return (
    <span className={`live ${lost ? 'is-lost' : ''}`}>
      {lost ? '연결 끊김' : '실시간'} · {formatNow(now)}
    </span>
  )
}

export default LiveClock
