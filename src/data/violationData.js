// 위반 주차 목업 데이터
// TODO: 백엔드 API 연동 시 교체

// 처리 단계: 접수 → 이동 요청 → 단속 요청 → 완료
export const STAGES = ['접수', '이동 요청', '단속 요청', '완료']

export const AUTO_REQUEST_MINUTES = 10 // 감지 후 이 시간이 지나면 이동 요청

export const VIOLATIONS = [
  {
    id: 'V-0412',
    type: '통로 주차',
    floorId: 'B2',
    zone: 'C',
    camera: 'CAM-B2-05',
    plate: '12가 3456',
    detectedAt: '14:21',
    elapsedMin: 11,
    confidence: 0.93,
    stage: '접수',
    events: [
      { time: '14:21:07', text: '통로 주차 감지 (0.93)' },
      { time: '14:21:09', text: '번호판 인식 12가 3456 · 회원 확인' },
    ],
  },
  {
    id: 'V-0411',
    type: '소화전 앞',
    floorId: 'B3',
    zone: 'A',
    camera: 'CAM-B3-01',
    plate: '361보 5528',
    repeat: '이번 달 3회 · 재위반',
    detectedAt: '14:02',
    elapsedMin: 30,
    confidence: 0.95,
    stage: '단속 요청',
    events: [
      { time: '14:02:41', text: '소화전 앞 정차 감지 (0.95)' },
      { time: '14:02:44', text: '번호판 인식 361보 5528 · 비회원' },
      { time: '14:12:44', text: '이동 요청 알림 발송 (문자)' },
      { time: '14:22:50', text: '미이동 · 단속 요청 접수' },
    ],
  },
  {
    id: 'V-0410',
    type: '장애인 구역 무자격',
    floorId: 'B1',
    zone: 'D',
    camera: 'CAM-B1-07',
    plate: '22조 0915',
    detectedAt: '14:03',
    elapsedMin: 29,
    confidence: 0.97,
    stage: '이동 요청',
    events: [
      { time: '14:03:12', text: '장애인 구역 주차 감지 (0.97)' },
      { time: '14:03:15', text: '번호판 인식 22조 0915 · 장애인 등록 없음' },
      { time: '14:13:15', text: '이동 요청 알림 발송 (앱)' },
    ],
  },
  {
    id: 'V-0409',
    type: '통로 주차',
    floorId: 'B4',
    zone: 'B',
    camera: 'CAM-B4-03',
    plate: '77사 1849',
    detectedAt: '13:40',
    elapsedMin: 52,
    confidence: 0.91,
    stage: '완료',
    events: [
      { time: '13:40:22', text: '통로 주차 감지 (0.91)' },
      { time: '13:40:25', text: '번호판 인식 77사 1849 · 회원 확인' },
      { time: '13:50:25', text: '이동 요청 알림 발송 (앱)' },
      { time: '13:56:03', text: '자진 이동 확인 · 처리 완료' },
    ],
  },
  {
    id: 'V-0408',
    type: '2면 점유',
    floorId: 'B2',
    zone: 'D',
    camera: 'CAM-B2-08',
    plate: '45누 8882',
    detectedAt: '13:12',
    elapsedMin: 80,
    confidence: 0.89,
    stage: '완료',
    events: [
      { time: '13:12:50', text: '2면 점유 감지 (0.89)' },
      { time: '13:12:53', text: '번호판 인식 45누 8882 · 회원 확인' },
      { time: '13:22:53', text: '이동 요청 알림 발송 (앱)' },
      { time: '13:31:10', text: '자진 이동 확인 · 처리 완료' },
    ],
  },
]

export const OPEN_VIOLATION_COUNT = VIOLATIONS.filter((item) => item.stage !== '완료').length

// 오늘 요약
export const TODAY_SUMMARY = [
  { label: '접수', value: '14건' },
  { label: '알림 후 자진 이동', value: '11건' },
  { label: '단속 요청', value: '2건' },
  { label: '현장 출동 경고', value: '1건' },
]
export const SELF_MOVE_RATE = 79 // 알림 후 자진 이동률(%)
