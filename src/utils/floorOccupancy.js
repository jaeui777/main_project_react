// 상세 화면과 동일하게 운영 가능한 주차면의 OCCUPIED만 집계합니다.
// 분모는 사용 중지 여부와 관계없이 해당 층의 모든 등록 주차면입니다.
export function summarizeFloorOccupancy(floor, zones) {
  let occupied = 0
  let total = 0
  for (const zone of zones) {
    total += zone.seats.length
    if (!floor.active || !zone.active) continue
    occupied += zone.seats.filter((seat) => seat.active && seat.occupancyStatus === 'OCCUPIED').length
  }
  return { occupied, total }
}

export function formatFloorOccupancy(summary) {
  if (!summary) return '조회 중'
  if (summary.error) return '조회 실패'
  return `${summary.occupied} / ${summary.total}`
}
