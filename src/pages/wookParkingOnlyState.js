// 주차하기 단독 분석 상태·도메인 계산 유틸리티
import { savedSeatId } from '../data/wookSeatNumbers.js'

export const PARKING_ONLY_BRANCHES = [
  { branchId: 1, name: '강남점' },
  { branchId: 2, name: '판교점' },
  { branchId: 3, name: '부산점' },
]

export const DEFAULT_BRANCH_ID = '1'
export const DEFAULT_PARKING_ENGINE = 'geometry'
export const POLL_INTERVAL_MS = 1000
export const DEFAULT_VEHICLE_RETENTION_SEC = 1.2
export const MIN_VEHICLE_RETENTION_SEC = 1.2
export const MAX_VEHICLE_RETENTION_SEC = 3.0

const DECIMAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/

/**
 * 차량 객체 유지 시간 (초) 입력을 검증·파싱합니다.
 * - 빈 문자열/공백/null/undefined는 omit=true로 반환하여 요청 필드를 생략(서버 기본값 1.2초)합니다.
 * - 0, 음수, NaN, Infinity, 범위 밖(<1.2 또는 >3.0) 값은 valid=false로 차단합니다.
 */
export function parseVehicleRetentionSec(rawValue) {
  if (rawValue === null || rawValue === undefined) {
    return { valid: true, omit: true, value: null, error: '' }
  }

  let num
  if (typeof rawValue === 'number') {
    num = rawValue
  } else {
    const trimmed = String(rawValue).trim()
    if (!trimmed) {
      return { valid: true, omit: true, value: null, error: '' }
    }
    if (!DECIMAL_PATTERN.test(trimmed)) {
      return {
        valid: false,
        omit: false,
        value: null,
        error: '차량 객체 유지 시간은 1.2초 이상 3.0초 이하의 숫자로 입력해 주세요.',
      }
    }
    num = Number(trimmed)
  }

  if (!Number.isFinite(num) || num <= 0 || num < MIN_VEHICLE_RETENTION_SEC || num > MAX_VEHICLE_RETENTION_SEC) {
    return {
      valid: false,
      omit: false,
      value: null,
      error: `차량 객체 유지 시간은 ${MIN_VEHICLE_RETENTION_SEC}초 이상 ${MAX_VEHICLE_RETENTION_SEC}초 이하로 입력해 주세요. (미입력 시 기본값 ${DEFAULT_VEHICLE_RETENTION_SEC}초)`,
    }
  }

  return { valid: true, omit: false, value: num, error: '' }
}

/** 서버가 내려준 analysisOptions에서 실제 적용된 차량 객체 유지 시간을 추출합니다. */
export function normalizeParkingOnlyAnalysisOptions(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const val = raw.vehicleRetentionSec
  if (typeof val === 'number' && Number.isFinite(val)) {
    return { vehicleRetentionSec: val }
  }
  return null
}

/** 세션의 저장 전 분석 로그(analysisLogs)를 안전하게 배열로 반환합니다. */
export function extractParkingOnlyAnalysisLogs(session) {
  if (!session || !Array.isArray(session.analysisLogs)) return []
  return session.analysisLogs
}

const LABEL_COLLATOR = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

export function normalizeId(value) {
  if (value === null || value === undefined || value === '') return null
  return String(value).trim()
}

function floorSortKey(floor) {
  const name = String(floor?.floorName ?? '').trim()
  const basement = /^B\s*(\d+)$/i.exec(name)
  if (basement) return { group: 0, num: Number(basement[1]), name }
  const above = /^(\d+)\s*F?$/i.exec(name)
  if (above) return { group: 1, num: Number(above[1]), name }
  return { group: 2, num: Number.MAX_SAFE_INTEGER, name }
}

/**
 * 층 목록을 B1 → B2 → B3 → ... → B10 순(숫자 기준)으로 정렬합니다.
 * 실제 floorId나 DB 값은 변경하지 않습니다.
 */
export function sortParkingOnlyFloors(floors = []) {
  return [...(floors ?? [])].sort((left, right) => {
    const a = floorSortKey(left)
    const b = floorSortKey(right)
    if (a.group !== b.group) return a.group - b.group
    if (a.num !== b.num) return a.num - b.num
    return LABEL_COLLATOR.compare(a.name, b.name)
  })
}

/**
 * 최초 진입 및 지점 변경 시 기본 선택할 층 ID를 반환합니다.
 * 선택 가능한 B1이 있으면 B1, 없으면 정렬된 목록의 첫 번째 선택 가능한 층을 반환합니다.
 */
export function pickDefaultParkingOnlyFloorId(floors = []) {
  const sorted = sortParkingOnlyFloors(floors)
  const selectable = sorted.filter((floor) => floor?.active !== false)
  if (selectable.length === 0) return ''
  const b1 = selectable.find((floor) => /^B\s*1$/i.test(String(floor.floorName ?? '').trim()))
  return String((b1 ?? selectable[0]).floorId)
}

/**
 * 기존 선택된 층이 새 층 목록에서도 유효하면 유지하고, 아니면 기본 층(B1 우선)을 반환합니다.
 */
export function resolveParkingOnlyFloorId(floors = [], currentFloorId = '') {
  const sorted = sortParkingOnlyFloors(floors)
  if (
    currentFloorId
    && sorted.some((floor) => String(floor.floorId) === String(currentFloorId) && floor.active !== false)
  ) {
    return String(currentFloorId)
  }
  return pickDefaultParkingOnlyFloorId(sorted)
}

function explicitSeatRowKey(seat) {
  const raw = seat?.rowIndex ?? seat?.rowNo ?? seat?.row ?? seat?.gridRow
  if (raw === null || raw === undefined || raw === '') return null
  return raw
}

function seatNumberForRow(seatNo, zoneName = '') {
  const text = String(seatNo ?? '').trim()
  if (!text) return null
  const fromExisting = savedSeatId(text, String(zoneName ?? ''))
  if (fromExisting !== null) return Number(fromExisting)
  const fallback = /(?:^|-)0*(\d+)$/.exec(text)
  return fallback ? Number(fallback[1]) : null
}

/**
 * 주차면을 행 단위로 묶어 반환합니다.
 * - 실제 행 배치 메타데이터(rowIndex/rowNo/row/gridRow)가 있으면 우선 사용합니다.
 * - 없으면 기존 주차면 번호 규칙(savedSeatId 기반 1~10 / 11~20 / 21~30 ...)으로 행을 나눕니다.
 * - DB에 없는 주차면은 추가하지 않습니다.
 */
export function groupParkingOnlySeatsIntoRows(seats = [], zoneName = '') {
  if (!Array.isArray(seats) || seats.length === 0) return []

  const hasExplicitRows = seats.some((seat) => explicitSeatRowKey(seat) !== null)
  const buckets = new Map()

  for (const seat of seats) {
    let bucketKey
    if (hasExplicitRows) {
      const explicit = explicitSeatRowKey(seat)
      bucketKey = explicit !== null ? explicit : Number.MAX_SAFE_INTEGER
    } else {
      const num = seatNumberForRow(seat.seatNo, zoneName)
      bucketKey = num != null && num >= 1 ? Math.floor((num - 1) / 10) : 0
    }
    const list = buckets.get(bucketKey) ?? []
    list.push(seat)
    buckets.set(bucketKey, list)
  }

  const orderedKeys = [...buckets.keys()].sort((a, b) => {
    const aNum = Number(a)
    const bNum = Number(b)
    if (Number.isFinite(aNum) && Number.isFinite(bNum)) return aNum - bNum
    return LABEL_COLLATOR.compare(String(a), String(b))
  })

  return orderedKeys
    .map((key) => [...buckets.get(key)].sort((left, right) => {
      const leftCol = left?.colIndex ?? left?.colNo ?? left?.column
      const rightCol = right?.colIndex ?? right?.colNo ?? right?.column
      if (leftCol != null && rightCol != null && Number(leftCol) !== Number(rightCol)) {
        return Number(leftCol) - Number(rightCol)
      }
      return LABEL_COLLATOR.compare(String(left.seatNo ?? ''), String(right.seatNo ?? ''))
    }))
    .filter((row) => row.length > 0)
}

/**
 * datetime-local 문자열을 시간대 변환 없이 한국 현지 시각 문자열(YYYY-MM-DDTHH:mm:ss)로 정규화합니다.
 */
export function normalizeLocalEntryTime(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/.exec(trimmed)
  if (!match) return null
  const [, datePart, hmPart, secPart] = match
  return `${datePart}T${hmPart}:${secPart ?? '00'}`
}

/** 서버가 내려준 입차/출차 시각 문자열을 시간대 변환 없이 읽기 좋게 표시합니다. */
export function formatDateTimeText(value) {
  if (value === null || value === undefined || value === '') return '-'
  return String(value).replace('T', ' ')
}

/**
 * 실제 DB 기준 점유된 seatId 집합을 만듭니다.
 * seats의 occupancyStatus === 'OCCUPIED' 이거나 occupiedSeatIds에 포함된 seatId를 점유로 간주합니다.
 */
export function buildOccupiedSeatIdSet(seats = [], occupiedSeatIds = []) {
  const set = new Set()
  for (const rawId of occupiedSeatIds ?? []) {
    const id = normalizeId(rawId)
    if (id !== null) set.add(id)
  }
  for (const seat of seats ?? []) {
    if (String(seat?.occupancyStatus ?? '').toUpperCase() === 'OCCUPIED') {
      const id = normalizeId(seat?.seatId)
      if (id !== null) set.add(id)
    }
  }
  return set
}

/**
 * occupiedRecords 배열에서 seatId별 실제 미출차 주차 기록의 차량번호 맵을 만듭니다.
 * 입력 중인 번호판이나 분석 식별자는 포함하지 않습니다.
 */
export function buildOccupiedPlateMap(occupiedRecords = []) {
  const map = new Map()
  for (const record of occupiedRecords ?? []) {
    const seatKey = normalizeId(record?.seatId)
    if (seatKey === null) continue
    const plate = typeof record?.plateNumber === 'string' ? record.plateNumber.trim() : ''
    if (plate) map.set(seatKey, plate)
  }
  return map
}

/**
 * 주차면 표시용 뷰 모델을 생성합니다.
 * - DB 점유(빨간색)와 빈자리(초록색)는 실제 DB 응답으로만 결정합니다.
 * - 점유된 좌석의 차량번호는 occupiedRecords의 실제 plateNumber만 사용하며, 없으면 '차량 정보 없음'으로 표시합니다.
 * - 분석 결과(PARKED)는 실제 seatId 매칭으로만 별도 표시하며, DB 점유 색상으로 덮어쓰지 않습니다.
 */
export function composeParkingOnlySeats({
  seats = [],
  occupiedSeatIds = [],
  occupiedRecords = [],
  session = null,
  rowStates = {},
  selectedBranchId = '',
  selectedFloorId = '',
  selectedZoneId = '',
}) {
  const occupiedSet = buildOccupiedSeatIdSet(seats, occupiedSeatIds)
  const occupiedPlateMap = buildOccupiedPlateMap(occupiedRecords)
  const sameLocation = Boolean(
    session
    && session.status === 'COMPLETED'
    && normalizeId(session.branchId) === normalizeId(selectedBranchId)
    && normalizeId(session.floorId) === normalizeId(selectedFloorId)
    && normalizeId(session.zoneId) === normalizeId(selectedZoneId),
  )

  const analysisBySeatId = new Map()
  if (sameLocation && Array.isArray(session.results)) {
    for (const result of session.results) {
      const seatKey = normalizeId(result.seatId)
      if (seatKey === null) continue
      const rowState = rowStates[result.analysisVehicleId]
      const savedRecord = rowState?.record ?? result.record ?? null
      const status = String(result.parkingStatus ?? '').toUpperCase()
      if (status !== 'PARKED') continue

      const list = analysisBySeatId.get(seatKey) ?? []
      list.push({
        analysisVehicleId: result.analysisVehicleId,
        saved: Boolean(savedRecord),
        plateNumber: savedRecord?.plateNumber ?? null,
      })
      analysisBySeatId.set(seatKey, list)
    }
  }

  return [...(seats ?? [])]
    .sort((a, b) => LABEL_COLLATOR.compare(String(a.seatNo ?? ''), String(b.seatNo ?? '')))
    .map((seat) => {
      const seatKey = normalizeId(seat.seatId)
      const inactive = seat.active === false
      const rawStatus = String(seat.occupancyStatus ?? seat.occupancy_status ?? '').trim().toUpperCase()
      const dbOccupied = seatKey !== null && occupiedSet.has(seatKey)
      const occupiedPlateNumber = dbOccupied && seatKey !== null ? (occupiedPlateMap.get(seatKey) ?? null) : null
      const analysisHits = seatKey !== null ? (analysisBySeatId.get(seatKey) ?? []) : []
      const unsavedHits = analysisHits.filter((hit) => !hit.saved)
      // UNKNOWN이나 미지정 상태를 React에서 임시로 EMPTY로 치환하지 않고 서버 실제 값을 그대로 표시합니다.
      const dbState = inactive
        ? 'INACTIVE'
        : dbOccupied
          ? 'OCCUPIED'
          : rawStatus === 'EMPTY'
            ? 'EMPTY'
            : 'UNKNOWN'

      return {
        ...seat,
        seatKey,
        inactive,
        dbOccupied,
        occupiedPlateNumber,
        dbState,
        cardLabel: dbState === 'OCCUPIED'
          ? (occupiedPlateNumber ?? '차량 정보 없음')
          : dbState === 'INACTIVE'
            ? '사용 금지'
            : dbState === 'EMPTY'
              ? '빈자리'
              : '점유 미확인',
        analysisHits,
        hasUnsavedAnalysisParked: unsavedHits.length > 0,
      }
    })
}

/**
 * 분석 완료 결과에서 각 행의 초기 입력·저장 상태를 병합합니다.
 * 기존에 사용자가 입력한 값이나 저장 상태가 있으면 유지합니다.
 */
export function syncRowStatesWithResults(prevRowStates = {}, results = []) {
  const next = { ...prevRowStates }
  for (const result of results ?? []) {
    const id = result.analysisVehicleId
    if (!id) continue
    const existing = next[id]
    const record = existing?.record ?? result.record ?? null
    if (!existing) {
      next[id] = {
        plateNumber: record?.plateNumber ?? '',
        entryTime: record?.entryTime ? String(record.entryTime).slice(0, 19) : '',
        saving: false,
        error: '',
        errorCode: '',
        record,
      }
    } else if (!existing.record && result.record) {
      next[id] = {
        ...existing,
        record: result.record,
        plateNumber: existing.plateNumber || result.record.plateNumber || '',
        entryTime: existing.entryTime || (result.record.entryTime ? String(result.record.entryTime).slice(0, 19) : ''),
      }
    }
  }
  return next
}

/**
 * 특정 행의 저장 가능 여부와 차단 사유를 판정합니다.
 */
export function evaluateParkingOnlyRowSave({
  result,
  rowState,
  seats = [],
  occupiedSeatIds = [],
  rowStates = {},
}) {
  const savedRecord = rowState?.record ?? result?.record ?? null
  if (savedRecord) {
    return {
      saved: true,
      canSave: false,
      reason: '',
      record: savedRecord,
    }
  }

  if (result?.saveBlocked) {
    return {
      saved: false,
      canSave: false,
      reason: result.saveBlockReason || '저장할 수 없는 분석 결과입니다.',
      record: null,
    }
  }

  const parkingStatus = String(result?.parkingStatus ?? '').toUpperCase()
  if (parkingStatus !== 'PARKED') {
    return {
      saved: false,
      canSave: false,
      reason: `정상 PARKED 판정 결과만 저장할 수 있습니다 (현재: ${result?.parkingStatus ?? '미확인'}).`,
      record: null,
    }
  }

  const seatKey = normalizeId(result?.seatId)
  if (seatKey === null || (Array.isArray(result?.seatIds) && result.seatIds.length !== 1)) {
    return {
      saved: false,
      canSave: false,
      reason: '단일 유효 주차면(seatId)이 확인된 결과만 저장할 수 있습니다.',
      record: null,
    }
  }

  const seatMap = new Map((seats ?? []).map((seat) => [normalizeId(seat.seatId), seat]))
  if (seatMap.size > 0) {
    const matchedSeat = seatMap.get(seatKey)
    if (!matchedSeat) {
      return {
        saved: false,
        canSave: false,
        reason: `선택한 구역에서 주차면(seatId ${seatKey})을 확인할 수 없습니다.`,
        record: null,
      }
    }
    if (matchedSeat.active === false) {
      return {
        saved: false,
        canSave: false,
        reason: '사용 중지된 주차면은 저장할 수 없습니다.',
        record: null,
      }
    }
  }

  const occupiedSet = buildOccupiedSeatIdSet(seats, occupiedSeatIds)
  if (occupiedSet.has(seatKey)) {
    return {
      saved: false,
      canSave: false,
      reason: '이미 점유된 주차면입니다.',
      record: null,
    }
  }

  // 같은 세션 안에서 다른 행이 동일 seatId를 이미 저장 완료한 경우에도 즉시 차단합니다.
  for (const [otherId, state] of Object.entries(rowStates ?? {})) {
    if (otherId === result.analysisVehicleId) continue
    if (state?.record && normalizeId(state.record.seatId) === seatKey) {
      return {
        saved: false,
        canSave: false,
        reason: '같은 주차면이 이미 저장 완료되어 점유 상태입니다.',
        record: null,
      }
    }
  }

  return {
    saved: false,
    canSave: true,
    reason: '',
    record: null,
  }
}

/**
 * 저장 완료된 행들의 로그 항목을 추출합니다.
 */
export function extractSavedParkingLogs(results = [], rowStates = {}) {
  const logs = []
  for (const result of results ?? []) {
    const state = rowStates[result.analysisVehicleId]
    const record = state?.record ?? result.record ?? null
    if (!record) continue
    logs.push({
      key: `${result.analysisVehicleId}-${record.recordId ?? record.seatId ?? ''}`,
      analysisVehicleId: result.analysisVehicleId,
      recordId: record.recordId ?? null,
      branchId: record.branchId ?? '-',
      seatId: record.seatId ?? '-',
      vehicleId: record.vehicleId ?? '-',
      plateNumber: record.plateNumber ?? '-',
      entryTime: formatDateTimeText(record.entryTime),
      exitTime: record.exitTime ? formatDateTimeText(record.exitTime) : '-',
      status: record.status || 'PARKED',
    })
  }
  return logs
}

/**
 * 5단계 처리 흐름(React 업로드 → Spring 접수 → Python 주차 분석 → 분석 완료 → 행별 수동 저장)을 계산합니다.
 * 가짜 진행률을 만들지 않고 실제 업로드/서버 상태만 반영합니다.
 */
export function deriveParkingOnlyPipeline({ phase, uploadProgress, session, results = [], rowStates = {}, sessionError = '' }) {
  const serverStatus = String(session?.status ?? '').toUpperCase()
  const serverStage = String(session?.stage ?? '').toUpperCase()
  const savedCount = extractSavedParkingLogs(results, rowStates).length

  const uploadStage = phase === 'uploading'
    ? { tone: 'run', state: uploadProgress != null ? `업로드 중 (${uploadProgress}%)` : '업로드 중' }
    : phase === 'upload_failed'
      ? { tone: 'bad', state: '업로드 실패' }
      : session?.sessionId
        ? { tone: 'ok', state: '전송 완료' }
        : { tone: 'muted', state: '대기' }

  const receiveStage = session?.sessionId
    ? {
        tone: serverStatus === 'FAILED' && serverStage === 'RECEIVED' ? 'bad' : 'ok',
        state: `접수 완료 (${String(session.sessionId).slice(0, 8)})`,
      }
    : { tone: 'muted', state: '대기' }

  let analyzeStage = { tone: 'muted', state: '대기' }
  if (serverStatus === 'RUNNING') {
    const progressText = typeof session?.progress === 'number' ? ` (${session.progress}%)` : ''
    analyzeStage = {
      tone: serverStage === 'ANALYZING' ? 'run' : 'info',
      state: `${session?.message || (serverStage === 'ANALYZING' ? 'Python 주차 분석 중' : '분석 대기 중')}${progressText}`,
    }
  } else if (serverStatus === 'COMPLETED') {
    analyzeStage = { tone: 'ok', state: '분석 완료' }
  } else if (serverStatus === 'FAILED') {
    analyzeStage = { tone: 'bad', state: session?.error?.message || session?.message || '분석 실패' }
  } else if (sessionError && session?.sessionId) {
    analyzeStage = { tone: 'bad', state: '상태 조회 오류' }
  }

  let completeStage = { tone: 'muted', state: '대기' }
  if (serverStatus === 'COMPLETED') {
    completeStage = { tone: 'ok', state: `완료 (${results.length}건)` }
  } else if (serverStatus === 'FAILED') {
    completeStage = { tone: 'bad', state: '실패' }
  } else if (sessionError && session?.sessionId) {
    completeStage = { tone: 'bad', state: '조회 중단' }
  }

  let saveStage = { tone: 'muted', state: '행별 수동 저장' }
  if (serverStatus === 'COMPLETED') {
    saveStage = savedCount > 0
      ? { tone: 'ok', state: `저장 완료 ${savedCount}건` }
      : { tone: 'info', state: '수동 저장 대기' }
  }

  return [
    { step: '1', title: 'React 업로드', ...uploadStage },
    { step: '2', title: 'Spring 접수', ...receiveStage },
    { step: '3', title: 'Python 주차 분석', ...analyzeStage },
    { step: '4', title: '분석 완료', ...completeStage },
    { step: '5', title: '행별 수동 저장', ...saveStage },
  ]
}
