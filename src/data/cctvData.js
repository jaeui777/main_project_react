// CCTV 인식 목업 데이터
// TODO: 백엔드 API 연동 시 교체
import { VIOLATIONS } from './violationData.js'

export const MODEL_NAME = 'PKLot 학습 모델 v1.3'
export const LOW_CONFIDENCE = 0.7 // 이 값 미만이면 관리자 확인 대기

// 주차면 상태 + 신뢰도 → 카메라 박스 상태 (free | occupied | violation | check)
export function boxState(space) {
  if (space.status === 'violation') return 'violation'
  if (space.confidence < LOW_CONFIDENCE) return 'check'
  return space.status === 'free' ? 'free' : 'occupied'
}

// 주차면 밖(통로, 소화전 앞 등)에서 진행 중인 위반 → 카메라 화면에 빨간 박스로 표시
export function aisleAlertOf(cameraId) {
  const found = VIOLATIONS.find(
    (item) => item.camera === cameraId && item.stage !== '완료' && item.type !== '장애인 구역 무자격',
  )
  return found ? { label: found.type, confidence: found.confidence } : undefined
}

export const MODEL_STATUS = [
  { label: '판별 정확도', value: '97.8%', sub: '시험 구역 검증' },
  { label: '평균 판정 지연', value: '1.8s', sub: '프레임 수신 → 판정' },
  { label: '평균 신뢰도', value: '0.94', sub: '최근 1시간' },
  { label: '카메라', value: '32/32', sub: '전체 정상' },
]

// 층별 최근 상태 변화. tone: red = 위반, amber = 확인 필요
export const RECENT_CHANGES = {
  B1: [
    { time: '14:31:52', target: 'B1-B04', text: '빈자리 → 주차 중', confidence: 0.96 },
    { time: '14:30:37', target: 'B1-A10', text: 'VIP 구역 무단 주차 감지', confidence: 0.94, tone: 'red' },
    { time: '14:29:05', target: 'B1-C21', text: '주차 중 → 빈자리', confidence: 0.98 },
  ],
  B2: [
    { time: '14:32:04', target: 'B2-C07', text: '주차 중 → 빈자리', confidence: 0.97 },
    { time: '14:31:48', target: 'B2-C05', text: '빈자리 → 주차 중', confidence: 0.95 },
    { time: '14:31:20', target: 'B2-C 통로', text: '통로 차량 감지', confidence: 0.93, tone: 'red' },
    { time: '14:30:43', target: 'B2-C09', text: '주차 중 → 빈자리', confidence: 0.91 },
    { time: '14:30:12', target: 'B2-C03', text: '주차 중 → 빈자리', confidence: 0.96 },
    { time: '14:29:40', target: 'B2-C02', text: '저신뢰 판별 · 확인 대기', confidence: 0.61, tone: 'amber' },
  ],
  B3: [
    { time: '14:31:10', target: 'B3-A05', text: '소화전 앞 정차 지속', confidence: 0.95, tone: 'red' },
    { time: '14:28:44', target: 'B3-B16', text: '빈자리 → 주차 중', confidence: 0.97 },
  ],
  B4: [{ time: '14:25:19', target: 'B4-A02', text: '빈자리 → 주차 중', confidence: 0.98 }],
}
