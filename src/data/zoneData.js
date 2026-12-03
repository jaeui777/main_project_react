// 등급 전용 구역 목업 데이터
// TODO: 백엔드 API 연동 시 교체

// 전용 구역 종류. type 은 parkingData.js 의 주차면 유형과 같습니다.
export const EXCLUSIVE_GROUPS = [
  { key: 'vip', badge: '◇ VIP', badgeTone: 'gold', type: 'VIP 전용', location: 'B1 · B2 A구역 1열', tone: 'vip' },
  { key: 'disabled', badge: '장애인', badgeTone: 'blue', type: '장애인 전용', location: '각 층 A · D구역 13번', tone: 'blue' },
  { key: 'ev', badge: 'EV', badgeTone: 'default', type: 'EV 충전', location: '각 층 D구역 1 · 2번', tone: 'blue' },
]

// 오늘 VIP 구역 시간대별 이용률(%)
export const VIP_USAGE_PATTERN = [
  { hour: 10, rate: 31 },
  { hour: 11, rate: 46 },
  { hour: 12, rate: 68 },
  { hour: 13, rate: 84 },
  { hour: 14, rate: 92, now: true },
  { hour: 15, rate: 97 },
  { hour: 16, rate: 100 },
  { hour: 17, rate: 98 },
  { hour: 18, rate: 79 },
  { hour: 19, rate: 61 },
  { hour: 20, rate: 42 },
  { hour: 21, rate: 24 },
]

export const VIP_FULL_RATE = 95 // 이 이상이면 만차로 봅니다

export const VIP_SUGGESTION =
  '해당 시간에는 B2 A구역 2열(12면)을 VIP로 임시 전환하면 대기 차량을 줄일 수 있습니다.'
