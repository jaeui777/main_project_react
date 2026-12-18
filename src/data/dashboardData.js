// 대시보드 목업 데이터
// TODO: 백엔드 API 연동 시 교체

export const PERIOD_OPTIONS = [
  { value: 'today', label: '오늘' },
  { value: '7d', label: '7일' },
  { value: '30d', label: '30일' },
  { value: 'custom', label: '사용자 기간' },
]

// 기간별 입차 · 위반 지표
export const KPI_BY_PERIOD = {
  today: {
    entryLabel: '오늘 입차',
    entries: 1284,
    entryDelta: 12,
    entryCompare: '지난주 같은 요일 대비',
    violationLabel: '미처리 위반',
    violationSub: '오늘 접수 14건 · 처리 11건',
  },
  '7d': {
    entryLabel: '7일 입차',
    entries: 8406,
    entryDelta: 4,
    entryCompare: '직전 7일 대비',
    violationLabel: '미처리 위반',
    violationSub: '7일 접수 81건 · 처리 78건',
  },
  '30d': {
    entryLabel: '30일 입차',
    entries: 35912,
    entryDelta: -2,
    entryCompare: '직전 30일 대비',
    violationLabel: '미처리 위반',
    violationSub: '30일 접수 342건 · 처리 339건',
  },
  custom: {
    entryLabel: '기간 입차 (11.01 ~ 11.28)',
    entries: 33870,
    entryDelta: 3,
    entryCompare: '전년 같은 기간 대비',
    violationLabel: '미처리 위반',
    violationSub: '기간 접수 318건 · 처리 315건',
  },
}

// 시간대별 점유율. actual = 실측, forecast = 예측(ML), lastWeek = 지난주 같은 시간 평균
export const HOURLY_OCCUPANCY = [
  { hour: 10, actual: 22, lastWeek: 20 },
  { hour: 11, actual: 35, lastWeek: 31 },
  { hour: 12, actual: 49, lastWeek: 46 },
  { hour: 13, actual: 57, lastWeek: 55 },
  { hour: 14, actual: 61, lastWeek: 58, now: true },
  { hour: 15, forecast: 76, lastWeek: 70 },
  { hour: 16, forecast: 87, lastWeek: 80 },
  { hour: 17, forecast: 94, lastWeek: 86 },
  { hour: 18, forecast: 91, lastWeek: 84 },
  { hour: 19, forecast: 74, lastWeek: 69 },
  { hour: 20, forecast: 56, lastWeek: 52 },
  { hour: 21, forecast: 31, lastWeek: 30 },
]

export const CONGESTION_THRESHOLD = 90 // 이 값 이상이면 혼잡 주의

// 등급별 방문 비율 (%)
export const GRADE_SHARE = [
  { grade: 'VVIP', share: 8, color: 'var(--ink)' },
  { grade: 'VIP', share: 21, color: 'var(--accent)' },
  { grade: '골드', share: 24, color: '#64748b' },
  { grade: '일반', share: 47, color: 'var(--beige)' },
]

// 오늘 위반 유형별 건수
export const VIOLATION_TYPES_TODAY = [
  { type: '통로 주차', count: 6 },
  { type: '전용 구역 무단', count: 4 },
  { type: '장애인 구역', count: 2 },
  { type: '소화전 앞', count: 1 },
  { type: '2면 점유', count: 1 },
]
