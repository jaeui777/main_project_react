// ==========================================================
// 주차장 구조 · 주차면 · 실시간 점유 목업 데이터
// 화면 여러 곳(대시보드, 실시간 점유, CCTV, 전용 구역, 주차면 관리)이
// 같은 데이터를 쓰기 때문에 숫자가 서로 맞게 나옵니다.
// TODO: 백엔드 API 가 준비되면 이 파일의 값을 API 응답으로 바꿉니다.
// ==========================================================

export const ZONES = ['A', 'B', 'C', 'D']
export const SPACES_PER_ROW = 12 // 한 줄에 12면
export const SPACES_PER_ZONE = SPACES_PER_ROW * 2 // 구역마다 2줄 = 24면
export const CAMERA_FRAME = { width: 800, height: 500 } // ROI 좌표 기준 해상도

export const SPACE_TYPES = ['일반', 'VIP 전용', '장애인 전용', 'EV 충전']
export const ALLOWED_GRADES = ['전체 등급', '골드 이상', 'VIP 이상', '장애인 등록 차량', '전기차']

// 층 정보. occupiedTarget = 현재 주차 중인 면 수
const FLOOR_INFO = [
  { id: 'B1', name: '지하 1층', occupiedTarget: 84, note: '본관 엘리베이터 직결' },
  { id: 'B2', name: '지하 2층', occupiedTarget: 67, note: '본관 엘리베이터 직결' },
  { id: 'B3', name: '지하 3층', occupiedTarget: 58, note: '신관 연결 통로' },
  { id: 'B4', name: '지하 4층', occupiedTarget: 24, note: '정기권 우선 층' },
]

export const FLOOR_IDS = FLOOR_INFO.map((floor) => floor.id)

// 전용 구역 무단 이용 차량 (실시간 점유 화면에서 빨간 칸으로 표시)
// elapsedMin 이 10분 이상이면 이동 요청 알림이 자동 발송된 상태입니다.
export const EXCLUSIVE_MISUSE = [
  { spaceId: 'B1-A03', plate: '38머 2291', grade: '일반', enteredAt: '13:51', elapsedMin: 41 },
  { spaceId: 'B1-A10', plate: '64거 7718', grade: '일반', enteredAt: '14:24', elapsedMin: 8 },
  { spaceId: 'B1-D13', plate: '22조 0915', grade: '일반', enteredAt: '14:03', elapsedMin: 29 },
  { spaceId: 'B2-A11', plate: '157도 4419', grade: '골드', enteredAt: '13:59', elapsedMin: 33 },
  { spaceId: 'B3-D02', plate: '45허 3307', grade: '일반', enteredAt: '13:40', elapsedMin: 52, note: '내연기관 차량' },
].map((item) => ({
  ...item,
  status: item.elapsedMin >= 10 ? '이동 요청 발송됨' : '확인 중',
}))

// CCTV 최근 상태 변화와 맞추기 위해 고정해 둔 주차면 상태
const FIXED_STATUS = {
  'B2-C02': { status: 'occupied', confidence: 0.61 },
  'B2-C03': { status: 'free' },
  'B2-C05': { status: 'occupied' },
  'B2-C07': { status: 'free' },
  'B2-C09': { status: 'free' },
}

// 실시간 점유 화면의 "자동 분산 안내"
export const AUTO_GUIDE = {
  active: true,
  sourceFloor: 'B1',
  priorities: ['B2 · C', 'B3 · B', 'B4 · A'],
}

// 지점 · 주차장 트리 (주차면 관리 화면 왼쪽)
export const BRANCHES = [
  {
    id: 'main',
    name: '본점',
    lots: [
      { id: 'main-1', name: '본관 주차장', floors: FLOOR_IDS },
      { id: 'main-2', name: '신관 주차장', floors: [] },
    ],
  },
  { id: 'gangnam', name: '강남점', lots: [{ id: 'gangnam-1', name: '강남 공영 주차장', floors: [] }] },
  { id: 'jongno', name: '종로점', lots: [{ id: 'jongno-1', name: '종로 공영 주차장', floors: [] }] },
  { id: 'busan', name: '부산점', lots: [{ id: 'busan-1', name: '부산 공영 주차장', floors: [] }] },
]

// ---------- 아래는 목업 주차면을 만드는 코드 ----------

// 항상 같은 결과가 나오는 난수 (새로고침해도 화면이 바뀌지 않도록)
function createRandom(seed) {
  let a = seed
  return function random() {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pad2 = (n) => String(n).padStart(2, '0')
const NOW_MINUTES = 14 * 60 + 32 // 목업 기준 시각 14:32

function spaceTypeOf(floorId, zone, num) {
  if (zone === 'A' && num <= SPACES_PER_ROW && (floorId === 'B1' || floorId === 'B2')) return 'VIP 전용'
  if ((zone === 'A' || zone === 'D') && num === SPACES_PER_ROW + 1) return '장애인 전용'
  if (zone === 'D' && num <= 2) return 'EV 충전'
  return '일반'
}

function allowedGradeOf(type) {
  if (type === 'VIP 전용') return 'VIP 이상'
  if (type === '장애인 전용') return '장애인 등록 차량'
  if (type === 'EV 충전') return '전기차'
  return '전체 등급'
}

// 카메라 1대가 한 구역의 절반(앞줄 6면 + 뒷줄 6면)을 비춥니다.
function cameraOf(floorId, zone, num) {
  const position = (num - 1) % SPACES_PER_ROW
  const cameraNo = ZONES.indexOf(zone) * 2 + (position < 6 ? 1 : 2)
  return `CAM-${floorId}-${pad2(cameraNo)}`
}

function roiOf(num) {
  const position = ((num - 1) % SPACES_PER_ROW) % 6
  if (num <= SPACES_PER_ROW) {
    return { x: 96 + position * 104, y: 76, w: 88, h: 110 } // 먼 줄
  }
  return { x: 40 + position * 124, y: 300, w: 112, h: 150 } // 가까운 줄
}

const PLATE_CHARS = '가나다라마거너더러머버서어저고노도로모보소오조구누두루무부수우주하허호'

function makeVehicle(random, type) {
  const front = 10 + Math.floor(random() * 290)
  const letter = PLATE_CHARS[Math.floor(random() * PLATE_CHARS.length)]
  const back = 1000 + Math.floor(random() * 9000)
  const roll = random()
  let grade = roll < 0.55 ? '일반' : roll < 0.8 ? '골드' : roll < 0.94 ? 'VIP' : 'VVIP'
  if (type === 'VIP 전용') grade = roll < 0.7 ? 'VIP' : 'VVIP'
  const elapsedMin = 5 + Math.floor(random() * 280)
  const entered = NOW_MINUTES - elapsedMin
  return {
    plate: `${front}${letter} ${back}`,
    grade,
    enteredAt: `${pad2(Math.floor(entered / 60))}:${pad2(entered % 60)}`,
    elapsedMin,
  }
}

function misuseLabel(misuse, type) {
  const target = type === 'VIP 전용' ? 'VIP 구역' : type === '장애인 전용' ? '장애인 구역' : 'EV 구역'
  return `${misuse.grade} 차량 → ${target}`
}

function buildFloor(info, floorIndex) {
  const random = createRandom(20251128 + floorIndex * 97)
  const spaces = []

  ZONES.forEach((zone) => {
    for (let num = 1; num <= SPACES_PER_ZONE; num += 1) {
      const type = spaceTypeOf(info.id, zone, num)
      spaces.push({
        id: `${info.id}-${zone}${pad2(num)}`,
        floorId: info.id,
        zone,
        num,
        row: num <= SPACES_PER_ROW ? 1 : 2,
        type,
        allowedGrade: allowedGradeOf(type),
        camera: cameraOf(info.id, zone, num),
        roi: roiOf(num),
        threshold: 0.7,
        status: 'free',
        confidence: Math.round((0.86 + random() * 0.13) * 100) / 100,
        vehicle: null,
        misuse: null,
      })
    }
  })

  // 1) 고정 상태 · 무단 이용 먼저 반영
  const misuseHere = EXCLUSIVE_MISUSE.filter((item) => item.spaceId.startsWith(`${info.id}-`))
  let fixedOccupied = 0
  spaces.forEach((space) => {
    const misuse = misuseHere.find((item) => item.spaceId === space.id)
    const fixed = FIXED_STATUS[space.id]
    if (misuse) {
      space.status = 'violation'
      space.vehicle = { plate: misuse.plate, grade: misuse.grade, enteredAt: misuse.enteredAt, elapsedMin: misuse.elapsedMin }
      space.misuse = { label: misuseLabel(misuse, space.type), status: misuse.status }
      fixedOccupied += 1
    } else if (fixed) {
      space.status = fixed.status
      if (fixed.confidence) space.confidence = fixed.confidence
      if (fixed.status === 'occupied') fixedOccupied += 1
    }
  })

  // 2) 나머지 면 중에서 목표 대수만큼 무작위로 주차 중 처리
  const candidates = spaces.filter((space) => space.status === 'free' && !FIXED_STATUS[space.id])
  for (let i = candidates.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[candidates[i], candidates[j]] = [candidates[j], candidates[i]]
  }
  candidates.slice(0, info.occupiedTarget - fixedOccupied).forEach((space) => {
    space.status = 'occupied'
  })

  spaces.forEach((space) => {
    if (space.status === 'occupied') space.vehicle = makeVehicle(random, space.type)
  })

  return { ...info, spaces }
}

export const PARKING_FLOORS = FLOOR_INFO.map(buildFloor)

// ---------- 화면에서 쓰는 도우미 함수 ----------

export function getFloor(floorId) {
  return PARKING_FLOORS.find((floor) => floor.id === floorId) ?? PARKING_FLOORS[0]
}

export function getSpace(spaceId) {
  return getFloor(spaceId.slice(0, 2)).spaces.find((space) => space.id === spaceId) ?? null
}

export function isOccupied(space) {
  return space.status !== 'free'
}

export function summarize(spaces) {
  const total = spaces.length
  const occupied = spaces.filter(isOccupied).length
  return {
    total,
    occupied,
    free: total - occupied,
    violations: spaces.filter((space) => space.status === 'violation').length,
    rate: total === 0 ? 0 : Math.round((occupied / total) * 100),
  }
}

export const ALL_SPACES = PARKING_FLOORS.flatMap((floor) => floor.spaces)
export const TOTAL_SUMMARY = summarize(ALL_SPACES)

// 층의 카메라 목록 (카메라마다 앞줄 6면 + 뒷줄 6면)
export function getCameras(floorId) {
  const floor = getFloor(floorId)
  const ids = [...new Set(floor.spaces.map((space) => space.camera))].sort()
  return ids.map((id, index) => {
    const spaces = floor.spaces.filter((space) => space.camera === id)
    return {
      id,
      zone: spaces[0].zone,
      capturedAt: `14:32:${pad2(index * 3 + 2)}`,
      far: spaces.filter((space) => space.row === 1),
      near: spaces.filter((space) => space.row === 2),
      spaces,
    }
  })
}
