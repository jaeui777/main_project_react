// 분석하기 V2 순수 상태 로직.
// - 관리 API(seatId)와 분석 이벤트(seat_ids)를 경계에서 정규화해 실제 DB 주차면 ID로 연결합니다.
// - 최종 번호판-차량 매칭은 Spring 결과만 사용합니다.
// - 최종 소요시간은 metrics.analysis_elapsed_ms만 사용합니다.

const MAX_SUMMARY_EVENTS = 24
const MAX_DETAIL_EVENTS = 120
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const list = (value) => (Array.isArray(value) ? value : [])
const has = (value) => value !== null && value !== undefined && value !== ''

export const V2_DEFAULT_VEHICLE_RETENTION_SEC = 1.2
export const V2_MIN_VEHICLE_RETENTION_SEC = 1.2
export const V2_MAX_VEHICLE_RETENTION_SEC = 3.0

export const V2_DEFAULT_PLATE_FRAME_STEP = 2
export const V2_MIN_PLATE_FRAME_STEP = 1
export const V2_MAX_PLATE_FRAME_STEP = 30

export const V2_DEFAULT_PLATE_LOST_FRAMES = 15
export const V2_MIN_PLATE_LOST_FRAMES = 1
export const V2_MAX_PLATE_LOST_FRAMES = 120

export const V2_DEFAULT_PLATE_MAX_OCR_RUNS = 12
export const V2_MIN_PLATE_MAX_OCR_RUNS = 1
export const V2_MAX_PLATE_MAX_OCR_RUNS = 60

const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/
const INTEGER_RE = /^[+-]?\d+$/

export function parseV2VehicleRetentionSec(rawValue) {
  if (rawValue === null || rawValue === undefined) {
    return { valid: true, omit: true, value: null, error: '' }
  }
  let num
  if (typeof rawValue === 'number') {
    num = rawValue
  } else {
    const trimmed = String(rawValue).trim()
    if (!trimmed) return { valid: true, omit: true, value: null, error: '' }
    if (!DECIMAL_RE.test(trimmed)) {
      return {
        valid: false,
        omit: false,
        value: null,
        error: '차량 객체 유지 시간은 1.2초 이상 3.0초 이하의 숫자로 입력해 주세요.',
      }
    }
    num = Number(trimmed)
  }
  if (!Number.isFinite(num) || num <= 0 || num < V2_MIN_VEHICLE_RETENTION_SEC || num > V2_MAX_VEHICLE_RETENTION_SEC) {
    return {
      valid: false,
      omit: false,
      value: null,
      error: `차량 객체 유지 시간은 ${V2_MIN_VEHICLE_RETENTION_SEC}초 이상 ${V2_MAX_VEHICLE_RETENTION_SEC}초 이하로 입력해 주세요. (미입력 시 기본값 ${V2_DEFAULT_VEHICLE_RETENTION_SEC}초)`,
    }
  }
  return { valid: true, omit: false, value: num, error: '' }
}

export function parseV2IntOption(rawValue, { fieldLabel, min, max, defaultValue }) {
  if (rawValue === null || rawValue === undefined) {
    return { valid: true, omit: true, value: null, error: '' }
  }
  let num
  if (typeof rawValue === 'number') {
    num = rawValue
  } else {
    const trimmed = String(rawValue).trim()
    if (!trimmed) return { valid: true, omit: true, value: null, error: '' }
    if (!INTEGER_RE.test(trimmed)) {
      return {
        valid: false,
        omit: false,
        value: null,
        error: `${fieldLabel}은(는) ${min}~${max} 사이의 정수로 입력해 주세요. (미입력 시 기본값 ${defaultValue})`,
      }
    }
    num = Number(trimmed)
  }
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    return {
      valid: false,
      omit: false,
      value: null,
      error: `${fieldLabel}은(는) ${min}~${max} 사이의 정수로 입력해 주세요. (미입력 시 기본값 ${defaultValue})`,
    }
  }
  return { valid: true, omit: false, value: num, error: '' }
}

export function validateV2AnalysisOptions({
  vehicleRetentionSec = '',
  plateFrameStep = '',
  plateLostFrames = '',
  plateMaxOcrRuns = '',
} = {}) {
  const retention = parseV2VehicleRetentionSec(vehicleRetentionSec)
  const frameStep = parseV2IntOption(plateFrameStep, {
    fieldLabel: '번호판 분석 프레임 간격',
    min: V2_MIN_PLATE_FRAME_STEP,
    max: V2_MAX_PLATE_FRAME_STEP,
    defaultValue: V2_DEFAULT_PLATE_FRAME_STEP,
  })
  const lostFrames = parseV2IntOption(plateLostFrames, {
    fieldLabel: '번호판 추적 유실 허용 프레임',
    min: V2_MIN_PLATE_LOST_FRAMES,
    max: V2_MAX_PLATE_LOST_FRAMES,
    defaultValue: V2_DEFAULT_PLATE_LOST_FRAMES,
  })
  const maxOcrRuns = parseV2IntOption(plateMaxOcrRuns, {
    fieldLabel: '차량당 최대 OCR 시도 횟수',
    min: V2_MIN_PLATE_MAX_OCR_RUNS,
    max: V2_MAX_PLATE_MAX_OCR_RUNS,
    defaultValue: V2_DEFAULT_PLATE_MAX_OCR_RUNS,
  })

  const fieldErrors = {
    vehicleRetentionSec: retention.error,
    plateFrameStep: frameStep.error,
    plateLostFrames: lostFrames.error,
    plateMaxOcrRuns: maxOcrRuns.error,
  }
  const errors = Object.values(fieldErrors).filter(Boolean)
  const payload = {}
  if (!retention.omit && retention.valid) payload.vehicleRetentionSec = retention.value
  if (!frameStep.omit && frameStep.valid) payload.plateFrameStep = frameStep.value
  if (!lostFrames.omit && lostFrames.valid) payload.plateLostFrames = lostFrames.value
  if (!maxOcrRuns.omit && maxOcrRuns.valid) payload.plateMaxOcrRuns = maxOcrRuns.value

  return {
    valid: errors.length === 0,
    errors,
    fieldErrors,
    payload,
  }
}

export function normalizeV2AnalysisOptions(raw) {
  if (!isObject(raw)) return null
  const out = {}
  if (typeof raw.vehicleRetentionSec === 'number' && Number.isFinite(raw.vehicleRetentionSec)) {
    out.vehicleRetentionSec = raw.vehicleRetentionSec
  }
  if (typeof raw.plateFrameStep === 'number' && Number.isFinite(raw.plateFrameStep)) {
    out.plateFrameStep = raw.plateFrameStep
  }
  if (typeof raw.plateLostFrames === 'number' && Number.isFinite(raw.plateLostFrames)) {
    out.plateLostFrames = raw.plateLostFrames
  }
  if (typeof raw.plateMaxOcrRuns === 'number' && Number.isFinite(raw.plateMaxOcrRuns)) {
    out.plateMaxOcrRuns = raw.plateMaxOcrRuns
  }
  return Object.keys(out).length > 0 ? out : null
}

export function formatVideoTimeSec(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return `${value.toFixed(1)}초`
  }
  return '-'
}

export const MATCH_LABEL = {
  MATCHED: ['매칭 완료', 'ok'],
  OCR_ERROR: ['매칭 완료', 'warn'],
  PENDING: ['매칭 대기', 'wait'],
  UNMATCHED: ['미매칭', 'warn'],
}

export const PARKING_LABEL = {
  NOT_PARKED: ['미주차', 'muted'],
  PARKED: ['주차됨', 'ok'],
  WRONG_PARKING: ['오주차', 'bad'],
}

export const SAVE_LABEL = {
  SAVED: ['저장 완료', 'ok'],
  UPDATED: ['갱신 저장 완료', 'ok'],
  LOG_ONLY: ['분석 이력 저장 완료', 'warn'],
  SKIPPED: ['저장 안 함', 'muted'],
  FAILED: ['저장 실패', 'bad'],
}

export const FINAL_LABEL = {
  COMPLETED: ['분석 완료', 'ok'],
  PARTIAL: ['부분 완료', 'warn'],
  FAILED: ['분석 실패', 'bad'],
}

export const CONFIDENCE_FIELDS = Object.freeze([
  { key: 'vehicle_detection', label: '차량 탐지 신뢰도' },
  { key: 'plate_detection', label: '번호판 탐지 신뢰도' },
  { key: 'ocr_vote_agreement', label: 'OCR 투표 일치율' },
])

function normalizeConfidenceScore(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < 0 || value > 1) return null
  return value
}

/**
 * 선택적 confidence 객체({ vehicle_detection, plate_detection, ocr_vote_agreement })를 정규화합니다.
 * - 0~1 범위의 유한한 number만 유지하고, null·누락·범위 밖·비숫자 값은 null로 처리합니다.
 * - 임의의 기본값이나 100% 값을 만들어 넣지 않습니다.
 */
export function normalizeConfidence(raw) {
  if (!isObject(raw)) return null
  const vehicle_detection = normalizeConfidenceScore(raw.vehicle_detection)
  const plate_detection = normalizeConfidenceScore(raw.plate_detection)
  const ocr_vote_agreement = normalizeConfidenceScore(raw.ocr_vote_agreement)
  if (vehicle_detection === null && plate_detection === null && ocr_vote_agreement === null) {
    return null
  }
  return { vehicle_detection, plate_detection, ocr_vote_agreement }
}

export function mergeConfidence(previous, incomingRaw) {
  const prev = normalizeConfidence(previous)
  const next = normalizeConfidence(incomingRaw)
  if (!next) return prev
  if (!prev) return next
  return {
    vehicle_detection: next.vehicle_detection ?? prev.vehicle_detection ?? null,
    plate_detection: next.plate_detection ?? prev.plate_detection ?? null,
    ocr_vote_agreement: next.ocr_vote_agreement ?? prev.ocr_vote_agreement ?? null,
  }
}

export function formatConfidencePercent(value) {
  const score = normalizeConfidenceScore(value)
  if (score === null) return null
  return `${Math.round(score * 100)}%`
}

export function confidenceDisplayItems(confidence, { includeMissing = false } = {}) {
  const normalized = normalizeConfidence(confidence)
  const items = []
  for (const field of CONFIDENCE_FIELDS) {
    const formatted = formatConfidencePercent(normalized?.[field.key])
    if (formatted !== null) {
      items.push({ key: field.key, label: field.label, value: formatted, present: true })
    } else if (includeMissing) {
      items.push({ key: field.key, label: field.label, value: '측정값 없음', present: false })
    }
  }
  return items
}

export const TERMINAL_STATUSES = new Set(['COMPLETED', 'PARTIAL', 'FAILED'])
export const isTerminalSessionStatus = (status) => TERMINAL_STATUSES.has(String(status ?? '').toUpperCase())
export const label = (table, code, fallback) => table[code] ?? [fallback ?? (code ? String(code) : '정보 없음'), 'muted']

/** DB seatId / 이벤트 seat_ids / 레이아웃 seat_id를 공통 문자열 ID로 정규화합니다. */
export function normalizeSeatId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    if (/^\d+$/.test(trimmed)) return String(Number(trimmed))
    return trimmed
  }
  return null
}

/** zoneId / zone_id를 공통 문자열 ID로 정규화합니다. */
export function normalizeZoneId(value) {
  return normalizeSeatId(value)
}

export function normalizeSeatIds(values) {
  const out = []
  const seen = new Set()
  for (const item of list(values)) {
    const id = normalizeSeatId(item)
    if (id && !seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

function source() {
  return { state: 'waiting', count: 0, error: null }
}

export function initialRun(config = {}) {
  return {
    config: {
      persist: false,
      execution: 'parallel',
      parkingEngine: 'geometry',
      ...config,
    },
    status: 'idle', // idle|uploading|accepted|streaming|reconnecting|completed|partial|failed
    sessionId: null,
    serverInstanceId: null,
    branchId: config.branchId ?? null,
    zoneId: config.zoneId != null ? normalizeZoneId(config.zoneId) : null,
    httpStatus: null,
    upload: { loaded: 0, total: null, done: false },
    lastSeq: 0,
    rejected: { wrongSession: 0, duplicate: 0, stale: 0, invalid: 0 },
    sources: { plate: source(), parking: source() },
    plates: {}, // detection_id (없는 구버전은 번호판 소스의 entry_order) -> plate_result
    vehicles: {}, // row key -> vehicle row
    beforeSeats: null,
    beforeZoneId: null,
    ocrFailures: {}, // 탐지 식별자로 최종 인식 실패 요약을 한 번만 표시합니다.
    layout: null,
    analysisOptions: null,
    metrics: null,
    startedAt: null,
    completedAt: null,
    errors: [],
    finalStatus: null,
    summaryEvents: [], // 번호판 인식, 차량 추적, 주차 여부 변화 등 핵심 요약
    detailEvents: [], // 자세히 보기용 원본 이벤트
    eventCount: 0,
    connection: { state: 'idle', attempt: 0, message: '', after: 0 },
    failure: null, // { stage, message, code }
    notice: '', // 세션 소멸/재시작 등 안내
  }
}

export function vehicleKey(data) {
  if (has(data?.analysis_vehicle_id)) return `v:${String(data.analysis_vehicle_id).trim()}`
  return null
}

/** 번호판 소스 안의 식별자이며 차량 매칭에는 entry_order를 사용하지 않습니다. */
export function plateDetectionKey(data) {
  if (has(data?.detection_id)) return `d:${String(data.detection_id)}`
  if (has(data?.entry_order)) return `e:${String(data.entry_order)}`
  return null
}

function normalizedPlate(data) {
  // 표시 문자열을 실제 plate 값으로 보관하지 않습니다.
  const failed = data.ocr_status === 'OCR_ERROR' || data.match_status === 'OCR_ERROR' || data.plate === '인식실패'
  return { ...data, plate: failed ? null : data.plate ?? null, ocr_status: failed ? 'OCR_ERROR' : data.ocr_status ?? null }
}

function putPlate(plates, data, seq) {
  let key = plateDetectionKey(data)
  if (!key) return plates
  const fallbackKey = has(data.entry_order) ? `e:${String(data.entry_order)}` : null
  // 동일 번호판 소스의 구버전 식별자를 detection_id로 승격합니다. 차량과는 연결하지 않습니다.
  if (!has(data.detection_id) && fallbackKey) {
    const known = Object.values(plates).filter((p) => p.entry_order === data.entry_order && has(p.detection_id))
    if (known.length === 1) key = known[0].key
  }
  const previous = plates[key] ?? (has(data.detection_id) && fallbackKey ? plates[fallbackKey] : null)
  if (Number.isFinite(previous?.seq) && previous.seq > seq) return plates
  const next = { ...plates }
  if (key !== fallbackKey && fallbackKey && next[fallbackKey]) delete next[fallbackKey]
  const confidence = mergeConfidence(previous?.confidence, data.confidence)
  next[key] = { ...previous, ...normalizedPlate(data), confidence, key, seq }
  return next
}

function emptyRow(key) {
  return {
    key,
    analysis_vehicle_id: null,
    entry_order: null,
    initial_track_id: null,
    latestVersion: null,
    parking: null,
    match: null,
    plateResult: null,
    record: null,
    confidence: null,
    saving: false,
    saveError: '',
    member: null,
    updatedSeq: 0,
  }
}

function upsertRow(vehicles, data, seq, update) {
  const key = vehicleKey(data)
  if (!key) return vehicles
  const base = vehicles[key]
  const row = { ...(base ?? emptyRow(key)) }
  if (has(data.analysis_vehicle_id)) row.analysis_vehicle_id = String(data.analysis_vehicle_id).trim()
  if (has(data.entry_order)) row.entry_order = data.entry_order
  if (has(data.initial_track_id)) row.initial_track_id = String(data.initial_track_id)
  if (data.confidence !== undefined) {
    row.confidence = mergeConfidence(row.confidence, data.confidence)
  }
  if (isObject(data.member)) row.member = data.member
  else if (has(data.member_name) || has(data.member_id)) {
    row.member = { member_id: data.member_id ?? null, name: data.member_name ?? null, phone: data.phone ?? data.phone_number ?? null }
  }
  update(row)
  row.updatedSeq = Math.max(row.updatedSeq, seq)
  return { ...vehicles, [key]: row }
}

function applyMatch(row, data, seq) {
  if (Number.isFinite(row.matchSeq) && seq < row.matchSeq) return
  const normalized = normalizedPlate({ ...row.match, ...data })
  row.match = {
    ...row.match,
    plate: normalized.plate,
    ocr_status: normalized.ocr_status,
    match_status: data.match_status ?? row.match?.match_status ?? null,
    // entry_order는 차량 순서일 수 있으므로 참조로 사용하지 않습니다.
    detection_id: data.detection_id ?? row.match?.detection_id ?? null,
  }
  row.matchSeq = seq
  const version = data.latest_version ?? data.version
  if (Number.isSafeInteger(version) && (row.latestVersion == null || version > row.latestVersion)) row.latestVersion = version
}

function applyParking(row, data, videoTime) {
  const incomingVersion = data.latest_version ?? data.version
  const version = Number.isSafeInteger(incomingVersion) ? incomingVersion : null
  if (version != null && row.parking?.version != null && version < row.parking.version) return
  if (version != null && (row.latestVersion == null || version > row.latestVersion)) row.latestVersion = version
  row.parking = {
    ...row.parking,
    version: version ?? row.parking?.version ?? row.latestVersion,
    parking_status: data.parking_status ?? row.parking?.parking_status ?? null,
    seat_ids: Array.isArray(data.seat_ids) ? normalizeSeatIds(data.seat_ids) : row.parking?.seat_ids ?? [],
    seat_nos: Array.isArray(data.seat_nos) ? data.seat_nos.map(String) : row.parking?.seat_nos ?? [],
    video_time_sec: videoTime ?? row.parking?.video_time_sec ?? null,
    processing_status: data.processing_status ?? 'COMPLETED',
  }
}

/**
 * 실시간 이벤트 요약(기본 영역).
 * - 번호판 인식, 차량 추적, 주차 여부 변화, 저장/오류/완료만 간결하게 표시합니다.
 * - 주차 위치 문자열(seat_nos/seat_ids)은 기본 노출하지 않습니다.
 * - metrics, progress, layout_ready 등은 null을 반환해 기본 목록에 쌓지 않습니다.
 */
export function describeSummaryEvent(event) {
  const d = event.data ?? {}
  const car = has(d.analysis_vehicle_id)
    ? `차량 ${d.analysis_vehicle_id}`
    : has(d.entry_order)
      ? `${d.entry_order}번째 차량`
      : '차량'

  switch (event.type) {
    case 'plate_result':
      if (d.ocr_status === 'OCR_ERROR') return ['번호판 · 인식실패', 'bad']
      return has(d.plate) ? [`번호판 인식 · ${d.plate}`, 'ok'] : null
    case 'vehicle_entered':
      return [`차량 추적 시작 · ${car}`, 'info']
    case 'parking_changed': {
      const [text, tone] = label(PARKING_LABEL, d.parking_status, '주차 상태 변경')
      return [`${car} · ${text}`, tone]
    }
    case 'match_result': {
      // OCR 실패 알림은 plate_result에서 탐지별 한 번만 제공합니다.
      if (d.match_status === 'OCR_ERROR' || d.ocr_status === 'OCR_ERROR') return [`${car} · 매칭 완료`, 'warn']
      if (d.match_status === 'MATCHED' && has(d.plate)) return [`${car} · 번호판 ${d.plate}`, 'ok']
      if (d.match_status === 'PENDING') return [`${car} · 매칭 대기`, 'wait']
      if (d.match_status === 'UNMATCHED') return [`${car} · 미매칭`, 'warn']
      return null
    }
    case 'record_saved': {
      const [text, tone] = label(SAVE_LABEL, d.save_status)
      return [`${car} · ${text}`, tone]
    }
    case 'error':
      return [`${d.fatal ? '치명적 오류' : '오류'} · ${d.message ?? '내용 없음'}`, 'bad']
    case 'complete': {
      const [text, tone] = label(FINAL_LABEL, d.status)
      return [text, tone]
    }
    default:
      return null
  }
}

export function layoutSeats(layout) {
  const seats = list(layout?.seats ?? layout?.layout?.seats)
  return seats
    .filter((seat) => isObject(seat) && normalizeSeatId(seat.seat_id) != null)
    .map((seat) => ({ ...seat, seat_id: normalizeSeatId(seat.seat_id) }))
}

/**
 * 레이아웃 polygon 좌표 정규화.
 * - Python/Spring 계약: polygon은 0~1 정규화 좌표이며 reference_width/reference_height 기준입니다.
 * - 레이아웃이 없거나 유효 polygon이 없으면 null을 반환하며 가짜 좌표를 생성하지 않습니다.
 */
export function resolveLayoutGeometry(layout) {
  const seats = layoutSeats(layout)
  if (!seats.length) return null
  const validSeats = seats.filter((seat) => Array.isArray(seat.polygon) && seat.polygon.length >= 3)
  if (!validSeats.length) return null

  const root = isObject(layout?.layout) ? layout.layout : layout
  const refW = Number(root?.reference_width ?? root?.image_size?.width)
  const refH = Number(root?.reference_height ?? root?.image_size?.height)
  const points = validSeats.flatMap((seat) => seat.polygon)
  const xs = points.map((p) => Number(p?.[0])).filter(Number.isFinite)
  const ys = points.map((p) => Number(p?.[1])).filter(Number.isFinite)
  if (!xs.length || !ys.length) return null

  const maxX = Math.max(...xs)
  const maxY = Math.max(...ys)
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  const isNormalized = minX >= -0.001 && minY >= -0.001 && maxX <= 1.001 && maxY <= 1.001

  const width = Number.isFinite(refW) && refW > 0 ? refW : isNormalized ? 1000 : maxX + 10
  const height = Number.isFinite(refH) && refH > 0 ? refH : isNormalized ? 600 : maxY + 10

  const scaledSeats = validSeats.map((seat) => {
    const polygon = seat.polygon.map(([rawX, rawY]) => {
      const x = Number(rawX)
      const y = Number(rawY)
      return isNormalized ? [x * width, y * height] : [x, y]
    })
    const cx = polygon.reduce((sum, [x]) => sum + x, 0) / polygon.length
    const cy = polygon.reduce((sum, [, y]) => sum + y, 0) / polygon.length
    return { ...seat, polygon, cx, cy }
  })

  return { width, height, isNormalized, seats: scaledSeats }
}

function sourceEvent(sources, name, type, data) {
  if (!sources[name]) return sources
  const prev = sources[name]
  const next = { ...prev }
  if (type === 'source_complete') {
    const failed = ['FAILED', 'ERROR'].includes(String(data.status ?? '').toUpperCase())
    next.state = failed || prev.state === 'error' ? 'error' : 'done'
    if (failed) next.error = data.message ?? prev.error ?? '소스 분석 실패'
  } else if (type === 'source_failed') {
    next.state = 'error'
    next.error = data.message ?? '소스 분석 실패'
  } else if (type === 'error') {
    next.error = data.message ?? '오류'
    if (data.fatal) next.state = 'error'
  } else {
    next.count = prev.count + 1
    if (prev.state === 'waiting' || prev.state === 'started') next.state = 'running'
  }
  return { ...sources, [name]: next }
}

function eventSource(event) {
  if (event.source === 'plate' || event.source === 'parking') return event.source
  if (event.data?.stage === 'plate' || event.data?.stage === 'parking') return event.data.stage
  return event.data?.source
}

function finishSources(sources, status) {
  return Object.fromEntries(Object.entries(sources).map(([name, value]) => {
    if (value.state === 'error' || value.state === 'done') return [name, value]
    return [name, {
      ...value,
      state: status === 'COMPLETED' ? 'done' : status === 'FAILED' ? 'error' : 'incomplete',
      error: status === 'FAILED' ? value.error ?? '소스 분석 실패' : value.error,
    }]
  }))
}

function failureIdentity(data, plates) {
  if (!has(data.detection_id) && has(data.entry_order)) {
    const known = Object.values(plates).filter((p) => p.entry_order === data.entry_order)
    if (known.length === 1) return known[0].key
  }
  const explicit = plateDetectionKey(data)
  if (explicit) return explicit
  if (has(data.analysis_vehicle_id)) {
    const linked = Object.values(plates).filter((p) => p.matched_analysis_vehicle_id === data.analysis_vehicle_id)
    if (linked.length === 1) return linked[0].key
  }
  return null
}

function applyEvent(state, event) {
  if (!isObject(event) || !Number.isSafeInteger(event.event_seq)) {
    return { ...state, rejected: { ...state.rejected, invalid: state.rejected.invalid + 1 } }
  }
  if (event.session_id !== state.sessionId) {
    return { ...state, rejected: { ...state.rejected, wrongSession: state.rejected.wrongSession + 1 } }
  }
  if (event.event_seq <= state.lastSeq) {
    return { ...state, rejected: { ...state.rejected, duplicate: state.rejected.duplicate + 1 } }
  }
  const d = event.data ?? {}
  const seq = event.event_seq
  const next = { ...state, lastSeq: seq, eventCount: state.eventCount + 1 }
  if (!state.finalStatus) next.status = 'streaming'

  switch (event.type) {
    case 'session_started':
      if (has(d.zone_id)) next.zoneId = normalizeZoneId(d.zone_id)
      if (has(d.branch_id)) next.branchId = d.branch_id
      if (has(d.server_instance_id)) next.serverInstanceId = String(d.server_instance_id)
      next.sources = {
        plate: state.sources.plate.state === 'waiting' ? { ...state.sources.plate, state: 'started' } : state.sources.plate,
        parking: state.sources.parking.state === 'waiting' ? { ...state.sources.parking, state: 'started' } : state.sources.parking,
      }
      break
    case 'plate_result':
      next.plates = putPlate(state.plates, {
        ...d,
        video_time_sec: d.video_time_sec ?? event.video_time_sec ?? null,
      }, seq)
      break
    case 'vehicle_entered':
      next.vehicles = upsertRow(state.vehicles, d, seq, () => {})
      break
    case 'parking_changed': {
      const key = vehicleKey(d)
      const old = key ? state.vehicles[key]?.parking : null
      const version = Number.isSafeInteger(d.version) ? d.version : null
      if (old && version != null && old.version != null && version <= old.version) {
        next.rejected = { ...state.rejected, stale: state.rejected.stale + 1 }
        next.sources = sourceEvent(state.sources, event.source, event.type, d)
        return next
      }
      next.vehicles = upsertRow(state.vehicles, d, seq, (row) => {
        applyParking(row, d, event.video_time_sec)
      })
      break
    }
    case 'layout_ready':
      next.layout = d
      break
    case 'match_result': {
      if (has(d.detection_id)) {
        const current = state.plates[plateDetectionKey(d)]
        next.plates = putPlate(state.plates, {
          ...current,
          detection_id: d.detection_id,
          // match_result.entry_order는 차량 순서일 수 있습니다.
          entry_order: current?.entry_order,
          plate: Object.hasOwn(d, 'plate') ? d.plate : current?.plate,
          ocr_status: d.ocr_status ?? current?.ocr_status,
          match_status: d.match_status ?? current?.match_status,
          matched: ['MATCHED', 'OCR_ERROR'].includes(d.match_status),
          matched_analysis_vehicle_id: d.analysis_vehicle_id ?? null,
          confidence: mergeConfidence(current?.confidence, d.confidence),
        }, seq)
      }
      next.vehicles = upsertRow(state.vehicles, d, seq, (row) => {
        applyMatch(row, d, seq)
        if (has(d.parking_status) || Array.isArray(d.seat_ids)) applyParking(row, d, event.video_time_sec)
      })
      break
    }
    case 'record_saved':
      next.vehicles = upsertRow(state.vehicles, d, seq, (row) => {
        row.record = {
          analysis_record_id: d.analysis_record_id ?? null,
          record_id: d.record_id ?? null,
          save_status: d.save_status ?? null,
          saved_version: Number.isSafeInteger(d.saved_version) ? d.saved_version : row.latestVersion,
          reason: d.reason ?? null,
        }
        row.saving = false
        row.saveError = d.save_status === 'FAILED' ? (d.reason ?? '저장 실패') : ''
      })
      break
    case 'metrics':
      next.metrics = { ...state.metrics, ...d }
      break
    case 'error':
      next.errors = [...state.errors, { seq, source: eventSource(event) ?? event.source, fatal: Boolean(d.fatal), message: d.message ?? '내용 없음', code: d.code ?? null }]
      if (has(d.analysis_vehicle_id) && eventSource(event) === 'parking') {
        next.vehicles = upsertRow(state.vehicles, d, seq, (row) => {
          row.parking = { ...row.parking, processing_status: 'FAILED', error: d.message ?? '차량 분석 실패' }
        })
      }
      break
    case 'complete':
      next.finalStatus = d.status ?? null
      next.sources = {
        plate: snapshotSource(state.sources.plate, d, 'plate', d.status),
        parking: snapshotSource(state.sources.parking, d, 'parking', d.status),
      }
      if (isObject(d.metrics)) next.metrics = { ...state.metrics, ...d.metrics }
      next.status = d.status === 'COMPLETED' ? 'completed' : d.status === 'PARTIAL' ? 'partial' : 'failed'
      next.connection = { ...state.connection, state: 'closed', message: '' }
      break
    default:
      break
  }

  const sourceName = eventSource(event)
  if (sourceName === 'plate' || sourceName === 'parking') {
    next.sources = sourceEvent(next.sources, sourceName, event.type, d)
  }

  let summary = describeSummaryEvent(event.type === 'plate_result' ? { ...event, data: normalizedPlate(d) } : event)
  if (event.type === 'plate_result' && normalizedPlate(d).ocr_status === 'OCR_ERROR') {
    const identity = failureIdentity(d, next.plates)
    const fallbackIdentity = has(d.entry_order) ? `e:${String(d.entry_order)}` : null
    const promotedFailure = fallbackIdentity && state.plates[fallbackIdentity] && state.ocrFailures[fallbackIdentity]
    if (identity && (state.ocrFailures[identity] || promotedFailure)) summary = null
    if (identity) next.ocrFailures = { ...state.ocrFailures, [identity]: true }
  }
  if (summary) {
    const [text, tone] = summary
    next.summaryEvents = [{ seq, text, tone, type: event.type, source: event.source }, ...state.summaryEvents].slice(0, MAX_SUMMARY_EVENTS)
  }
  next.detailEvents = [{ seq, type: event.type, source: event.source, raw: event }, ...state.detailEvents].slice(0, MAX_DETAIL_EVENTS)
  return next
}

function mapSnapshotStatus(status) {
  const upper = String(status ?? '').toUpperCase()
  if (upper === 'COMPLETED') return { status: 'completed', finalStatus: 'COMPLETED' }
  if (upper === 'PARTIAL') return { status: 'partial', finalStatus: 'PARTIAL' }
  if (upper === 'FAILED') return { status: 'failed', finalStatus: 'FAILED' }
  if (upper === 'RUNNING') return { status: 'streaming', finalStatus: null }
  if (upper === 'ACCEPTED') return { status: 'accepted', finalStatus: null }
  return { status: 'streaming', finalStatus: null }
}

function snapshotSource(previous, snapshot, name, terminalStatus) {
  const value = String(snapshot[`${name}_status`] ?? '').toUpperCase()
  const failure = list(snapshot.errors).find((e) => (e.source === name || e.stage === name) && e.fatal)
  if (previous.state === 'error' || failure || ['FAILED', 'ERROR'].includes(value)) {
    return { ...previous, state: 'error', error: failure?.message ?? previous.error ?? '소스 분석 실패' }
  }
  if (snapshot[`${name}_completed`] || ['COMPLETED', 'DONE', 'SUCCEEDED'].includes(value)) return { ...previous, state: 'done' }
  if (terminalStatus) return finishSources({ [name]: previous }, terminalStatus)[name]
  if (['RUNNING', 'PROCESSING'].includes(value)) return { ...previous, state: 'running' }
  if (['ACCEPTED', 'STARTED'].includes(value)) return { ...previous, state: 'started' }
  return previous
}

/**
 * GET /sessions/latest 또는 GET /sessions/{id} 스냅샷으로 화면 상태를 완전 복원합니다.
 * - server_instance_id가 달라지거나 session_id가 달라지면 이전 임시 상태를 섞지 않고 교체합니다.
 * - 같은 세션 재동기화 시 기존 차량 행과 중복 없이 병합하고, 더 최신 parking version을 유지합니다.
 */
export function applySnapshot(state, snapshot) {
  if (!isObject(snapshot) || !has(snapshot.session_id)) return state

  const incomingSessionId = String(snapshot.session_id)
  const incomingInstanceId = has(snapshot.server_instance_id) ? String(snapshot.server_instance_id) : null
  const instanceChanged = Boolean(incomingInstanceId && state.serverInstanceId && incomingInstanceId !== state.serverInstanceId)
  const sameSession = !instanceChanged && state.sessionId === incomingSessionId

  const base = sameSession
    ? state
    : initialRun({
        branchId: snapshot.branch_id ?? state.branchId,
        zoneId: snapshot.zone_id != null ? normalizeZoneId(snapshot.zone_id) : null,
        parkingEngine: snapshot.parking_engine ?? 'geometry',
        execution: snapshot.execution ?? 'parallel',
        persist: typeof snapshot.persist === 'boolean' ? snapshot.persist : false,
      })

  const { status, finalStatus } = mapSnapshotStatus(snapshot.status)
  const effectiveFinalStatus = sameSession && base.finalStatus ? base.finalStatus : finalStatus
  const snapshotSeq = Number.isSafeInteger(snapshot.last_event_seq) ? snapshot.last_event_seq : 0

  let plates = sameSession ? { ...base.plates } : {}
  for (const p of list(snapshot.plates)) {
    if (!isObject(p)) continue
    // 종료된 세션에서 Spring이 명시한 matched=false는 최종 미매칭 표시입니다.
    const result = effectiveFinalStatus && p.matched === false && !has(p.match_status)
      ? { ...p, match_status: 'UNMATCHED' } : p
    plates = putPlate(plates, result, snapshotSeq)
  }

  let vehicles = sameSession ? { ...base.vehicles } : {}
  for (const v of list(snapshot.vehicles)) {
    if (!isObject(v)) continue
    vehicles = upsertRow(vehicles, v, snapshotSeq, (row) => {
      const snapVersion = Number.isSafeInteger(v.latest_version) ? v.latest_version : Number.isSafeInteger(v.version) ? v.version : null
      const currentVersion = Number.isSafeInteger(row.parking?.version) ? row.parking.version : -1
      const hasSnapParking = has(v.parking_status) || list(v.seat_ids).length > 0

      if (hasSnapParking && (snapVersion == null || snapVersion >= currentVersion)) {
        if (snapVersion != null && (row.latestVersion == null || snapVersion > row.latestVersion)) row.latestVersion = snapVersion
        row.parking = {
          version: snapVersion,
          parking_status: v.parking_status ?? null,
          seat_ids: normalizeSeatIds(v.seat_ids),
          seat_nos: list(v.seat_nos).map(String),
          video_time_sec: v.video_time_sec ?? null,
          processing_status: v.processing_status ?? 'COMPLETED',
        }
      } else if (snapVersion != null && (row.latestVersion == null || snapVersion > row.latestVersion)) {
        row.latestVersion = snapVersion
      }

      if (has(v.match_status) || has(v.plate) || has(v.ocr_status)) {
        applyMatch(row, v, snapshotSeq)
      }

      if (has(v.save_status) || has(v.record_id)) {
        row.record = {
          analysis_record_id: v.analysis_record_id ?? row.record?.analysis_record_id ?? null,
          record_id: v.record_id ?? row.record?.record_id ?? null,
          save_status: v.save_status ?? row.record?.save_status ?? null,
          saved_version: Number.isSafeInteger(v.saved_version)
            ? v.saved_version
            : (v.save_status === 'SAVED' || v.save_status === 'UPDATED')
              ? (snapVersion ?? row.latestVersion)
              : row.record?.saved_version ?? null,
          reason: v.save_reason ?? v.reason ?? row.record?.reason ?? null,
        }
        row.saving = false
      }
    })
  }

  const errors = list(snapshot.errors).length
    ? list(snapshot.errors).map((e, idx) => ({
        seq: idx + 1,
        source: e.stage === 'plate' || e.stage === 'parking' ? e.stage : e.source ?? 'spring',
        fatal: Boolean(e.fatal),
        message: e.message ?? '내용 없음',
        code: e.code ?? null,
      }))
    : base.errors

  const ocrFailures = { ...base.ocrFailures }
  for (const p of Object.values(plates)) {
    if (p.ocr_status === 'OCR_ERROR') ocrFailures[p.key] = true
  }

  return {
    ...base,
    config: {
      ...base.config,
      branchId: snapshot.branch_id ?? base.config.branchId ?? null,
      zoneId: snapshot.zone_id != null ? normalizeZoneId(snapshot.zone_id) : base.config.zoneId ?? null,
      parkingEngine: snapshot.parking_engine ?? base.config.parkingEngine ?? 'geometry',
      execution: snapshot.execution ?? base.config.execution ?? 'parallel',
      persist: typeof snapshot.persist === 'boolean' ? snapshot.persist : base.config.persist,
    },
    status: sameSession && base.finalStatus ? base.status : status,
    finalStatus: effectiveFinalStatus,
    sessionId: incomingSessionId,
    serverInstanceId: incomingInstanceId ?? base.serverInstanceId,
    branchId: snapshot.branch_id ?? base.branchId,
    zoneId: snapshot.zone_id != null ? normalizeZoneId(snapshot.zone_id) : base.zoneId,
    upload: { ...base.upload, done: true },
    lastSeq: sameSession ? Math.max(base.lastSeq, snapshotSeq) : snapshotSeq,
    plates,
    vehicles,
    layout: snapshot.layout ?? (sameSession ? base.layout : null),
    analysisOptions: normalizeV2AnalysisOptions(snapshot.analysisOptions) ?? (sameSession ? base.analysisOptions : null),
    metrics: isObject(snapshot.metrics) ? { ...base.metrics, ...snapshot.metrics } : base.metrics,
    startedAt: snapshot.started_at ?? base.startedAt,
    completedAt: snapshot.completed_at ?? base.completedAt,
    sources: {
      plate: snapshotSource(base.sources.plate, snapshot, 'plate', effectiveFinalStatus),
      parking: snapshotSource(base.sources.parking, snapshot, 'parking', effectiveFinalStatus),
    },
    ocrFailures,
    errors,
    connection: effectiveFinalStatus
      ? { state: 'closed', attempt: 0, message: '', after: Math.max(base.lastSeq, snapshotSeq) }
      : base.connection,
    failure: null,
    notice: '',
  }
}

function applyVehicleSaveState(state, analysisVehicleId, patch) {
  const key = `v:${String(analysisVehicleId).trim()}`
  const existing = state.vehicles[key]
  if (!existing) return state
  const updated = { ...existing, ...patch }
  return { ...state, vehicles: { ...state.vehicles, [key]: updated } }
}

function immutableCopy(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(immutableCopy))
  if (isObject(value)) return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, immutableCopy(item)])))
  return value
}

export function runReducer(state, action) {
  switch (action.type) {
    case 'reset':
      return { ...initialRun(action.config), notice: action.notice ?? '' }
    case 'start':
      return {
        ...initialRun(action.config),
        status: 'uploading',
        branchId: action.config?.branchId ?? null,
        zoneId: action.config?.zoneId != null ? normalizeZoneId(action.config.zoneId) : null,
        beforeSeats: Array.isArray(action.beforeSeats) ? immutableCopy(action.beforeSeats) : null,
        beforeZoneId: normalizeZoneId(action.beforeZoneId ?? action.config?.zoneId),
      }
    case 'upload':
      return { ...state, upload: { loaded: action.loaded, total: action.total, done: false } }
    case 'uploaded':
      return { ...state, upload: { ...state.upload, done: true } }
    case 'accepted':
      return {
        ...state,
        status: 'accepted',
        sessionId: action.sessionId,
        serverInstanceId: action.serverInstanceId ?? state.serverInstanceId,
        analysisOptions: normalizeV2AnalysisOptions(action.analysisOptions) ?? state.analysisOptions,
        httpStatus: action.httpStatus ?? 202,
        upload: { ...state.upload, done: true },
        failure: null,
        notice: '',
      }
    case 'connection':
      if (state.finalStatus) return state
      return {
        ...state,
        status: action.state === 'reconnecting' || action.state === 'disconnected' ? 'reconnecting' : state.status,
        connection: {
          state: action.state,
          attempt: action.attempt ?? 0,
          message: action.message ?? '',
          after: action.after ?? state.lastSeq,
        },
      }
    case 'event':
      return applyEvent(state, action.event)
    case 'invalid':
      return { ...state, rejected: { ...state.rejected, invalid: state.rejected.invalid + 1 } }
    case 'snapshot':
      return applySnapshot(state, action.data)
    case 'vehicle_saving':
      return applyVehicleSaveState(state, action.analysisVehicleId, { saving: true, saveError: '' })
    case 'vehicle_saved': {
      const p = action.payload ?? {}
      const id = String(p.analysis_vehicle_id ?? action.analysisVehicleId)
      const next = applyVehicleSaveState(state, id, {
        saving: false,
        saveError: '',
        record: {
          analysis_record_id: p.analysis_record_id ?? null,
          record_id: p.record_id ?? null,
          save_status: p.save_status ?? null,
          saved_version: Number.isSafeInteger(p.saved_version) ? p.saved_version : action.expectedVersion ?? null,
          reason: p.reason ?? null,
        },
      })
      const text = `차량 ${id} · ${label(SAVE_LABEL, p.save_status, '저장 응답 확인 필요')[0]}`
      return {
        ...next,
        summaryEvents: [{ seq: `save-${id}-${p.record_id ?? Date.now()}`, text, tone: 'ok', type: 'record_saved', source: 'spring' }, ...next.summaryEvents].slice(0, MAX_SUMMARY_EVENTS),
      }
    }
    case 'vehicle_save_error':
      return applyVehicleSaveState(state, action.analysisVehicleId, { saving: false, saveError: action.message })
    case 'failure':
      return {
        ...state,
        status: state.finalStatus ? state.status : 'failed',
        failure: { stage: action.stage, message: action.message, code: action.code ?? null },
        connection: { ...state.connection, state: 'failed', message: action.message },
      }
    case 'notice':
      return { ...state, notice: action.message ?? '' }
    default:
      return state
  }
}

/* ───────────── 파생 셀렉터 ───────────── */

export function sortedRows(vehicles) {
  return Object.values(vehicles).sort(
    (a, b) => (Number(a.entry_order ?? Infinity) - Number(b.entry_order ?? Infinity)) || (a.updatedSeq - b.updatedSeq),
  )
}

/** 두 소스의 결과를 독립 표시합니다. Spring이 명시한 참조만 같은 화면 행으로 묶습니다. */
export function analysisRows(run) {
  const plates = Object.values(run.plates ?? {})
  const used = new Set()
  const rows = sortedRows(run.vehicles ?? {}).map((row) => {
    let linked = null
    if (has(row.match?.detection_id)) {
      linked = plates.find((p) => String(p.detection_id) === String(row.match.detection_id)) ?? null
    } else {
      const assigned = plates.filter((p) => has(p.matched_analysis_vehicle_id) && String(p.matched_analysis_vehicle_id) === row.analysis_vehicle_id)
      if (assigned.length === 1) linked = assigned[0]
    }
    if (linked) used.add(linked.key)
    const confidence = mergeConfidence(linked?.confidence, row.confidence)
    return { ...row, kind: 'vehicle', confidence, plateResult: linked ?? (row.match ? { ...row.match } : null) }
  })
  for (const p of plates) {
    if (used.has(p.key)) continue
    rows.push({
      ...emptyRow(`p:${p.key}`),
      kind: 'plate',
      entry_order: p.entry_order ?? null,
      confidence: normalizeConfidence(p.confidence),
      plateResult: p,
      updatedSeq: p.seq ?? 0,
      match: has(p.match_status)
        ? { ...normalizedPlate(p), match_status: p.match_status }
        : p.matched && has(p.matched_analysis_vehicle_id)
          ? { ...normalizedPlate(p), match_status: p.ocr_status === 'OCR_ERROR' ? 'OCR_ERROR' : 'MATCHED' }
          : null,
    })
  }
  return rows
}

export function plateCell(row) {
  const plate = row.plateResult ?? row.match
  if (!plate) return ['매칭 대기', 'wait']
  if (plate.ocr_status === 'OCR_ERROR' || plate.match_status === 'OCR_ERROR') return ['인식실패', 'bad']
  if (has(plate.plate)) return [plate.plate, 'ok']
  if (plate.match_status === 'PENDING') return ['매칭 대기', 'wait']
  if (plate.match_status === 'UNMATCHED') return ['미매칭', 'warn']
  return ['번호판 없음', 'muted']
}

export function parkingCell(row) {
  if (row.parking?.processing_status === 'FAILED') return ['분석 실패', 'bad']
  if (!row.parking?.parking_status) return ['확인 중', 'wait']
  return label(PARKING_LABEL, row.parking.parking_status)
}

export function vehicleIdCell(row) {
  return has(row.analysis_vehicle_id) ? [row.analysis_vehicle_id, 'ok'] : ['차량 미확정', 'wait']
}

export function memberText(member) {
  if (!isObject(member)) return ''
  const name = member.name ?? member.member_name ?? member.memberName
  const id = member.member_id ?? member.memberId
  const phone = member.phone ?? member.phone_number
  return [name, has(id) ? `#${id}` : null, phone].filter(has).join(' · ')
}

/**
 * 최종 분석 소요시간 (ms).
 * 오직 metrics.analysis_elapsed_ms만 사용하며 업로드 시간이나 Python 소스 합산을 사용하지 않습니다.
 */
export function finalAnalysisElapsedMs(run) {
  const value = run?.metrics?.analysis_elapsed_ms
  return Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * 차량별 수동 저장 가능 여부를 공통 정책에 따라 판정합니다.
 * 운영 저장과 OCR 실패 분석 이력 저장은 같은 Spring 저장 API에 요청하고 응답으로 구별합니다.
 */
export function evaluateSaveEligibility(row, run, { zoneSeats = null, floorActive = true, zoneActive = true } = {}) {
  if (!run?.sessionId) return { allowed: false, reason: '활성 세션 없음', expectedVersion: null, seatId: null }
  if (!['COMPLETED', 'PARTIAL'].includes(run.finalStatus)) {
    return { allowed: false, reason: '분석 종료 후 저장 가능', expectedVersion: null, seatId: null }
  }
  if (!has(row.analysis_vehicle_id)) {
    return { allowed: false, reason: '차량 ID 미확정', expectedVersion: null, seatId: null }
  }
  if (row.saving) {
    return { allowed: false, reason: '저장 중…', expectedVersion: null, seatId: null }
  }
  const plate = row.plateResult ?? row.match
  const ocrFailed = plate?.ocr_status === 'OCR_ERROR' || row.match?.match_status === 'OCR_ERROR'
  if (!row.match || (!ocrFailed && !has(plate?.plate))) {
    return { allowed: false, reason: '번호판 결과 필요', expectedVersion: null, seatId: null }
  }
  if (!['MATCHED', 'OCR_ERROR'].includes(row.match.match_status)) {
    return { allowed: false, reason: '매칭 완료 필요', expectedVersion: null, seatId: null }
  }

  const version = Number.isSafeInteger(row.latestVersion)
    ? row.latestVersion
    : Number.isSafeInteger(row.parking?.version) ? row.parking.version : null
  if (version == null || version < 0) {
    return { allowed: false, reason: '차량 버전 정보 없음', expectedVersion: null, seatId: null }
  }

  const savedStatus = row.record?.save_status
  const hasCommittedRecord = savedStatus === 'LOG_ONLY'
    ? has(row.record?.analysis_record_id) || has(row.record?.record_id)
    : has(row.record?.record_id)
  const alreadySaved = ['SAVED', 'UPDATED', 'LOG_ONLY'].includes(savedStatus) && hasCommittedRecord && row.record?.saved_version === version
  if (alreadySaved) {
    return { allowed: false, saved: true, logOnly: savedStatus === 'LOG_ONLY', reason: label(SAVE_LABEL, savedStatus)[0], expectedVersion: version, seatId: null }
  }
  // 지원하지 않는 Spring은 422를 반환합니다. 프런트에서 저장 성공을 만들지 않습니다.
  if (ocrFailed) return { allowed: true, saved: false, logOnly: true, reason: '', expectedVersion: version, seatId: null }
  if (row.parking?.parking_status !== 'PARKED') {
    return { allowed: false, reason: '주차됨(PARKED)만 저장 가능', expectedVersion: version, seatId: null }
  }

  const seatIds = normalizeSeatIds(row.parking?.seat_ids)
  if (seatIds.length !== 1) {
    return {
      allowed: false,
      reason: seatIds.length === 0 ? '주차면 ID 없음' : '주차면 1개 확정 필요',
      expectedVersion: version,
      seatId: null,
    }
  }

  const seatId = seatIds[0]
  if (Array.isArray(zoneSeats)) {
    const target = zoneSeats.find((seat) => normalizeSeatId(seat.seatId) === seatId)
    if (!target) return { allowed: false, reason: '선택 구역에 없는 주차면', expectedVersion: version, seatId }
    if (!floorActive || !zoneActive || !target.active) {
      return { allowed: false, reason: '비활성 주차면', expectedVersion: version, seatId }
    }
  } else {
    return { allowed: false, reason: '주차면 정보 확인 중', expectedVersion: version, seatId }
  }

  return { allowed: true, saved: false, reason: '', expectedVersion: version, seatId }
}

/**
 * 선택한 구역의 서버 주차면(/get_seats)에 현재 분석의 PARKED 판정을 seat_id 기준으로 합성합니다.
 * - 다른 구역의 분석 이벤트는 절대 현재 구역에 적용하지 않습니다.
 * - 이번 분석에 등장하지 않아도 기존 서버 OCCUPIED 칸은 비우지 않습니다.
 */
export function composeZoneSeats(rawSeats, { floorActive = true, zoneActive = true, selectedZoneId = null, run = null } = {}) {
  const sameZone = Boolean(
    run?.sessionId &&
    selectedZoneId != null &&
    normalizeZoneId(run.zoneId) != null &&
    normalizeZoneId(run.zoneId) === normalizeZoneId(selectedZoneId),
  )

  const parkedBySeatId = new Map()
  if (sameZone) {
    for (const row of analysisRows(run).filter((item) => item.kind === 'vehicle')) {
      if (row.parking?.parking_status !== 'PARKED') continue
      for (const sid of normalizeSeatIds(row.parking.seat_ids)) {
        parkedBySeatId.set(sid, [...(parkedBySeatId.get(sid) ?? []), row])
      }
    }
  }

  return list(rawSeats).map((seat) => {
    const id = normalizeSeatId(seat.seatId)
    const serverStatus = floorActive && zoneActive && seat.active
      ? (seat.occupancyStatus ?? 'UNKNOWN')
      : 'INACTIVE'
    const analysisVehicles = id ? (parkedBySeatId.get(id) ?? []) : []
    const analysisParked = analysisVehicles.length > 0
    const analysisLabels = analysisVehicles.map((row) => {
      if (!row.match || !['MATCHED', 'OCR_ERROR'].includes(row.match.match_status)) return '매칭 대기'
      return plateCell(row)[0]
    })
    return {
      ...seat,
      normalizedSeatId: id,
      serverStatus,
      analysisParked,
      analysisVehicles,
      analysisLabel: analysisLabels.join(' / '),
    }
  })
}

export function saveSummary(run) {
  const rows = Object.values(run.vehicles ?? {})
  const saved = rows.filter((row) => ['SAVED', 'UPDATED'].includes(row.record?.save_status)).length
  const failed = rows.filter((row) => row.record?.save_status === 'FAILED' || row.saveError).length
  const logOnly = rows.filter((row) => row.record?.save_status === 'LOG_ONLY').length
  return { total: rows.length, saved, failed, logOnly }
}

/**
 * 저장 전 분석 로그(차량/번호판별 전체 결과)를 생성합니다.
 * OCR 실패, 매칭 대기, 미매칭, 주차면 미확정도 숨기지 않고 표시하며,
 * 실제 DB 저장 상태와 명확히 구분합니다.
 */
export function buildPreSaveAnalysisLogs(run) {
  return analysisRows(run).map((row) => {
    const [plateText, plateTone] = plateCell(row)
    const [parkingText, parkingTone] = parkingCell(row)
    const [matchText, matchTone] = row.match ? label(MATCH_LABEL, row.match.match_status) : ['매칭 대기', 'wait']
    const plate = row.plateResult ?? row.match
    const ocrStatus = plate?.ocr_status

    let ocrStatusText = '결과 대기'
    let ocrStatusTone = 'muted'
    if (ocrStatus === 'OCR_ERROR' || row.match?.match_status === 'OCR_ERROR') {
      ocrStatusText = '인식실패'
      ocrStatusTone = 'bad'
    } else if (ocrStatus === 'OK') {
      ocrStatusText = '인식 정상'
      ocrStatusTone = 'ok'
    } else if (has(ocrStatus)) {
      ocrStatusText = String(ocrStatus)
      ocrStatusTone = 'info'
    }

    const seatText = row.parking?.seat_nos?.length
      ? `${row.parking.seat_nos.join(', ')} (seat_id: ${row.parking.seat_ids?.join(', ') ?? '-'})`
      : row.parking?.seat_ids?.length
        ? `seat_id: ${row.parking.seat_ids.join(', ')}`
        : '주차면 미확정'

    const videoTimeSec = row.parking?.video_time_sec ?? row.plateResult?.video_time_sec ?? null
    const videoTimeText = formatVideoTimeSec(videoTimeSec)

    let saveStateText = '저장 전 (미저장)'
    let saveStateTone = 'muted'
    if (row.saving) {
      saveStateText = '저장 중…'
      saveStateTone = 'run'
    } else if (row.saveError) {
      saveStateText = `저장 실패 (${row.saveError})`
      saveStateTone = 'bad'
    } else if (row.record?.save_status) {
      const [lbl, tone] = label(SAVE_LABEL, row.record.save_status)
      saveStateText = lbl
      saveStateTone = tone
    }

    return {
      key: row.key,
      kind: row.kind,
      plateText,
      plateTone,
      ocrStatusText,
      ocrStatusTone,
      analysisVehicleId: has(row.analysis_vehicle_id) ? row.analysis_vehicle_id : '미확정',
      seatText,
      parkingText,
      parkingTone,
      matchText,
      matchTone,
      videoTimeSec,
      videoTimeText,
      saveStateText,
      saveStateTone,
      row,
    }
  })
}
