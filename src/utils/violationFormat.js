export function locationLabel(record) {
  const parts = [record.floorName, record.zoneName ? `${record.zoneName} 구역` : null, record.seatNo]
  return parts.filter(Boolean).join(' · ') || '위치 미확인'
}

export function formatDetectedAt(value) {
  if (!value) return '시각 미확인'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '시각 미확인'
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]))
  return `${fields.year}.${fields.month}.${fields.day} ${fields.hour}:${fields.minute}:${fields.second}`
}

export function formatElapsed(value, now) {
  if (!value) return '–'
  const detected = new Date(value).getTime()
  if (!Number.isFinite(detected)) return '–'
  const minutes = Math.max(0, Math.floor((now - detected) / 60000))
  if (minutes === 0) return '1분 미만'
  if (minutes < 60) return `${minutes}분`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}시간 ${minutes % 60}분`
  return `${Math.floor(hours / 24)}일 ${hours % 24}시간 ${minutes % 60}분`
}
