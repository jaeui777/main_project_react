// 출차하기 분석 API (Spring /api/admin/wook-exit/v1).
// 브라우저는 Spring 엔드포인트만 호출하며 HttpOnly 인증 쿠키(credentials: 'include')를 사용합니다.
// Node 단위 테스트에서도 그대로 import할 수 있도록 fetch 기반으로 작성합니다.

export const WOOK_EXIT_API_BASE_PATH = '/api/admin/wook-exit/v1'
export const WOOK_EXIT_INITIAL_MISMATCH_MESSAGE = '출차영상을 확인해주세요'
export const WOOK_EXIT_POLL_INTERVAL_MS = 1500
const NDJSON_CONTENT_TYPE = 'application/x-ndjson'

export const WOOK_EXIT_METRIC_FIELDS = Object.freeze([
  { key: 'vehicle_detection', label: '차량 탐지 신뢰도' },
  { key: 'initial_seat_overlap', label: '초기 차량·면 연결 겹침률' },
  { key: 'current_seat_overlap', label: '현재 원래 면과의 겹침률' },
])

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function apiOrigin() {
  return (import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')
}

export function wookExitApiUrl(path = '') {
  return `${apiOrigin()}${WOOK_EXIT_API_BASE_PATH}${path}`
}

export function resolveWookExitUrl(rawUrl, originOverride = null) {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (trimmed.startsWith('/')) {
    const base = originOverride !== null ? String(originOverride).replace(/\/+$/, '') : apiOrigin()
    return `${base}${trimmed}`
  }
  return null
}

export class WookExitApiError extends Error {
  constructor(message, { status = null, code = 'ERROR', data = null, expired = false, mismatch = false, validationDetails = null } = {}) {
    super(message)
    this.name = 'WookExitApiError'
    this.status = status
    this.code = code
    this.data = data
    this.expired = expired
    this.mismatch = mismatch
    this.validationDetails = validationDetails
  }
}

function redirectToLoginIfBrowser() {
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.replace('/login')
  }
}

function normalizeId(value) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text.length > 0 ? text : null
}

function normalizeNumber(value, { min = 0 } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return value >= min ? value : null
}

function normalizeRatio(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < 0 || value > 1) return null
  return value
}

function extractServerMessage(data) {
  if (typeof data === 'string' && data.trim()) return data.trim().slice(0, 300)
  if (!isObject(data)) return ''
  if (typeof data.message === 'string' && data.message.trim()) return data.message.trim()
  if (typeof data.detail === 'string' && data.detail.trim()) return data.detail.trim()
  if (isObject(data.error) && typeof data.error.message === 'string' && data.error.message.trim()) {
    return data.error.message.trim()
  }
  return ''
}

function extractServerCode(data) {
  if (!isObject(data)) return ''
  if (typeof data.code === 'string' && data.code.trim()) return data.code.trim().toUpperCase()
  if (isObject(data.error) && typeof data.error.code === 'string' && data.error.code.trim()) {
    return data.error.code.trim().toUpperCase()
  }
  if (typeof data.error === 'string' && data.error.trim()) return data.error.trim().toUpperCase()
  return ''
}

function normalizeMismatchEntry(raw) {
  if (typeof raw === 'string' && raw.trim()) {
    return {
      seatId: null,
      seatNo: null,
      dbStatus: null,
      videoStatus: null,
      expectedPlate: null,
      vehicleId: null,
      recordId: null,
      reason: raw.trim(),
    }
  }
  if (!isObject(raw)) return null
  const seatId = normalizeId(raw.seat_id ?? raw.seatId)
  const seatNo = normalizeId(raw.seat_no ?? raw.seatNo ?? raw.seat)
  const dbStatus = normalizeSeatOccupancy(
    raw.db_status ?? raw.dbStatus ?? raw.expected_status ?? raw.expectedStatus ?? raw.db_occupancy_status ?? raw.dbOccupancyStatus ?? raw.db_occupied ?? raw.dbOccupied,
  ) ?? normalizeId(raw.db_status ?? raw.dbStatus ?? raw.expected_status ?? raw.expectedStatus)
  const videoStatus = normalizeSeatOccupancy(
    raw.video_status ?? raw.videoStatus ?? raw.detected_status ?? raw.detectedStatus ?? raw.frame_status ?? raw.frameStatus ?? raw.video_occupied ?? raw.videoOccupied,
  ) ?? normalizeId(raw.video_status ?? raw.videoStatus ?? raw.detected_status ?? raw.detectedStatus ?? raw.frame_status ?? raw.frameStatus)
  const expectedPlate = normalizeId(raw.expected_plate ?? raw.expectedPlate ?? raw.plate_number ?? raw.plateNumber ?? raw.plate)
  const vehicleId = normalizeId(raw.vehicle_id ?? raw.vehicleId)
  const recordId = normalizeId(raw.record_id ?? raw.recordId)
  const reason = normalizeId(raw.reason ?? raw.message ?? raw.detail ?? raw.description ?? raw.mismatch_type ?? raw.mismatchType)

  if (!seatId && !seatNo && !dbStatus && !videoStatus && !expectedPlate && !reason) return null
  return {
    seatId,
    seatNo,
    dbStatus,
    videoStatus,
    expectedPlate,
    vehicleId,
    recordId,
    reason,
  }
}

/**
 * 첫 화면 검증 불일치 시 서버가 내려준 실제 사유와 주차면별 차이 목록을 추출합니다.
 * 서버가 제공하지 않은 가짜 사유를 만들어내지 않습니다.
 */
export function normalizeWookExitValidationDetails(raw, fallbackMessage = '') {
  const sources = []
  if (isObject(raw)) {
    sources.push(raw)
    if (isObject(raw.error)) sources.push(raw.error)
    if (isObject(raw.details)) sources.push(raw.details)
    if (isObject(raw.error?.details)) sources.push(raw.error.details)
    if (isObject(raw.validation)) sources.push(raw.validation)
    if (isObject(raw.validation_result)) sources.push(raw.validation_result)
    if (isObject(raw.validationResult)) sources.push(raw.validationResult)
    if (isObject(raw.initial_snapshot)) sources.push(raw.initial_snapshot)
    if (isObject(raw.initialSnapshot)) sources.push(raw.initialSnapshot)
  }

  let summary = null
  let code = null
  const mismatches = []
  const seen = new Set()

  for (const src of sources) {
    if (!code) {
      code = normalizeId(src.code ?? src.error_code ?? src.errorCode)
    }
    if (!summary) {
      const candidate = normalizeId(
        src.mismatch_reason ?? src.mismatchReason ?? src.reason ?? src.summary ?? src.detail ?? src.message,
      )
      if (candidate && candidate !== WOOK_EXIT_INITIAL_MISMATCH_MESSAGE) {
        summary = candidate
      }
    }
    const candidateArrays = [
      src.mismatches,
      src.seat_mismatches,
      src.seatMismatches,
      src.differences,
      src.seat_differences,
      src.seatDifferences,
      src.discrepancies,
      Array.isArray(src.details) ? src.details : null,
    ]
    for (const arr of candidateArrays) {
      if (!Array.isArray(arr)) continue
      for (const item of arr) {
        const normalized = normalizeMismatchEntry(item)
        if (!normalized) continue
        const dedupeKey = `${normalized.seatId ?? ''}|${normalized.seatNo ?? ''}|${normalized.dbStatus ?? ''}|${normalized.videoStatus ?? ''}|${normalized.reason ?? ''}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        mismatches.push(normalized)
      }
    }
  }

  if (!summary) {
    const fb = normalizeId(fallbackMessage)
    if (fb && fb !== WOOK_EXIT_INITIAL_MISMATCH_MESSAGE) {
      summary = fb
    }
  }

  if (!summary && mismatches.length === 0 && !code) return null
  return {
    code,
    summary,
    mismatches,
  }
}

export function isInitialMismatchSignal(code = '', message = '', data = null) {
  const upperCode = String(code ?? '').trim().toUpperCase()
  const text = String(message ?? '').trim()
  if (text.includes(WOOK_EXIT_INITIAL_MISMATCH_MESSAGE)) return true
  if (/(INITIAL|VIDEO|DB).*MISMATCH|INITIAL_VALIDATION_FAILED|EXIT_VIDEO_MISMATCH|MISMATCH_INITIAL/.test(upperCode)) {
    return true
  }
  if (isObject(data)) {
    if (data.mismatch === true || data.initial_mismatch === true || data.initialMismatch === true) return true
    if (data.valid === false || data.matched === false || data.ok === false) return true
    const dataStatus = normalizeId(data.status)?.toUpperCase()
    if (dataStatus === 'MISMATCH' || dataStatus === 'INVALID') return true
  }
  return false
}

async function readResponseBody(response) {
  const text = await response.text().catch(() => '')
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function isExpirationSignal(status, code, message) {
  if (status === 410) return true
  if (/EXPIRED|RETENTION|GONE/.test(code) && /EXPIRED|SESSION|MEDIA|TIMELINE/.test(code)) return true
  if (/만료|보관 기간|expired/i.test(message)) return true
  return false
}

export function createWookExitHttpError(status, data, path, { context = 'general' } = {}) {
  const message = extractServerMessage(data)
  const code = extractServerCode(data) || 'HTTP_ERROR'

  if (status === 401) {
    redirectToLoginIfBrowser()
    return new WookExitApiError('로그인이 만료되었습니다. 다시 로그인해 주세요.', {
      status,
      code: 'UNAUTHORIZED',
      data,
    })
  }

  if (isInitialMismatchSignal(code, message, data)) {
    return new WookExitApiError(WOOK_EXIT_INITIAL_MISMATCH_MESSAGE, {
      status,
      code: code === 'HTTP_ERROR' ? 'INITIAL_MISMATCH' : code,
      data,
      mismatch: true,
      validationDetails: normalizeWookExitValidationDetails(data, message),
    })
  }

  if (isExpirationSignal(status, code, message)) {
    return new WookExitApiError(
      message || '세션 보관 기간이 만료되어 분석 결과나 원본 영상을 불러올 수 없습니다. 새 출차 분석을 시작해 주세요.',
      { status, code: code === 'HTTP_ERROR' ? 'SESSION_EXPIRED' : code, data, expired: true },
    )
  }

  if (status === 404) {
    if (context === 'export') {
      const missingEndpoint = !code || code === 'HTTP_ERROR' || /no static resource|no handler|no endpoint|not supported/i.test(message)
      if (missingEndpoint) {
        return new WookExitApiError(
          message || `분석 영상 생성 API가 아직 서버에 준비되지 않았습니다: ${path} (HTTP 404)`,
          { status, code: 'ENDPOINT_NOT_IMPLEMENTED', data },
        )
      }
      return new WookExitApiError(
        message || '요청한 분석 영상 생성 작업을 찾을 수 없거나 보관 기간이 만료되었습니다.',
        { status, code: code === 'HTTP_ERROR' ? 'EXPORT_EXPIRED' : code, data, expired: true },
      )
    }
    if (['session', 'timeline', 'media', 'events', 'undo'].includes(context) && !/no static resource|no handler/i.test(message)) {
      return new WookExitApiError(
        message || '출차 분석 세션을 찾을 수 없거나 보관 기간이 만료되었습니다.',
        { status, code: code === 'HTTP_ERROR' ? 'SESSION_NOT_FOUND' : code, data, expired: context !== 'undo' },
      )
    }
    return new WookExitApiError(
      message || `출차 분석 API 경로를 찾을 수 없습니다: ${path} (HTTP 404)`,
      { status, code, data },
    )
  }

  if (status === 409) {
    return new WookExitApiError(
      message || (context === 'undo'
        ? '이미 다른 상태로 변경되었거나 버전이 일치하지 않아 되돌릴 수 없습니다.'
        : '요청이 현재 세션 상태와 충돌합니다 (HTTP 409).'),
      { status, code: code === 'HTTP_ERROR' ? 'CONFLICT' : code, data },
    )
  }

  if (status === 422) {
    return new WookExitApiError(
      message || (context === 'undo'
        ? '되돌리기 조건을 충족하지 않습니다.'
        : '요청 조건을 충족하지 않습니다.'),
      { status, code: code === 'HTTP_ERROR' ? 'UNPROCESSABLE' : code, data },
    )
  }

  if (status === 405 || status === 501) {
    return new WookExitApiError(
      message || (context === 'export'
        ? `분석 영상 생성 API가 아직 서버에 준비되지 않았습니다: ${path} (HTTP ${status})`
        : `출차 분석 API 경로를 찾을 수 없습니다: ${path} (HTTP ${status})`),
      { status, code: context === 'export' ? 'ENDPOINT_NOT_IMPLEMENTED' : code, data },
    )
  }

  return new WookExitApiError(
    message || `서버 요청이 실패했습니다 (HTTP ${status}).`,
    { status, code, data },
  )
}

export function describeWookExitError(error) {
  if (!error) return ''
  if (error instanceof WookExitApiError) return error.message
  if (error instanceof TypeError) return '서버에 연결할 수 없습니다. 네트워크 및 Spring 서버 상태를 확인해 주세요.'
  return error.message || '출차 분석 중 알 수 없는 오류가 발생했습니다.'
}

/* ───────────── 신뢰도·겹침률 정규화 (실제 제공 값만 유지) ───────────── */

export function normalizeWookExitMetrics(raw, fallback = null) {
  const src = isObject(raw) ? raw : {}
  const nested = isObject(src.confidence)
    ? src.confidence
    : isObject(src.metrics)
      ? src.metrics
      : {}
  const fb = isObject(fallback) ? fallback : {}

  const vehicle_detection = normalizeRatio(
    src.vehicle_detection ?? src.vehicleDetection ?? src.detection_score ?? src.detectionScore
    ?? nested.vehicle_detection ?? nested.vehicleDetection ?? nested.detection_score ?? nested.detectionScore
    ?? fb.vehicle_detection,
  )
  const initial_seat_overlap = normalizeRatio(
    src.initial_seat_overlap ?? src.initialSeatOverlap
    ?? nested.initial_seat_overlap ?? nested.initialSeatOverlap
    ?? fb.initial_seat_overlap,
  )
  const current_seat_overlap = normalizeRatio(
    src.current_seat_overlap ?? src.currentSeatOverlap
    ?? nested.current_seat_overlap ?? nested.currentSeatOverlap
    ?? fb.current_seat_overlap,
  )

  if (vehicle_detection === null && initial_seat_overlap === null && current_seat_overlap === null) {
    return null
  }
  return {
    vehicle_detection,
    initial_seat_overlap,
    current_seat_overlap,
  }
}

export function formatWookExitMetricItems(metrics) {
  if (!isObject(metrics)) return []
  const items = []
  for (const field of WOOK_EXIT_METRIC_FIELDS) {
    const val = normalizeRatio(metrics[field.key])
    if (val !== null) {
      items.push({
        key: field.key,
        label: field.label,
        value: val,
        text: `${Number((val * 100).toFixed(1))}%`,
      })
    }
  }
  return items
}

/* ───────────── 세션·스냅샷·로그 정규화 ───────────── */

function normalizePolygon(rawPolygon) {
  if (!Array.isArray(rawPolygon) || rawPolygon.length < 3) return null
  const points = []
  for (const pt of rawPolygon) {
    if (!Array.isArray(pt) || pt.length < 2) return null
    const x = Number(pt[0])
    const y = Number(pt[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    points.push(Object.freeze([x, y]))
  }
  return Object.freeze(points)
}

function normalizeBbox(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return null
  const coords = bbox.map(Number)
  if (coords.some((n) => !Number.isFinite(n))) return null
  const [x1, y1, x2, y2] = coords
  if (x2 <= x1 || y2 <= y1) return null
  return Object.freeze([x1, y1, x2, y2])
}

export function normalizeSeatOccupancy(raw) {
  if (typeof raw === 'boolean') return raw ? 'OCCUPIED' : 'EMPTY'
  const text = normalizeId(raw)?.toUpperCase()
  if (!text) return null
  if (['OCCUPIED', 'PARKED', 'IN_USE', 'BUSY'].includes(text)) return 'OCCUPIED'
  if (['EMPTY', 'AVAILABLE', 'VACANT', 'FREE'].includes(text)) return 'EMPTY'
  if (text === 'UNKNOWN') return 'UNKNOWN'
  return null
}

function normalizeSeatActive(raw) {
  if (!isObject(raw)) return true
  if (raw.active === false) return false
  if (raw.usable === false || raw.enabled === false) return false
  if (raw.admin_disabled === true || raw.adminDisabled === true || raw.disabled === true) return false
  const adminStatus = normalizeId(raw.admin_status ?? raw.adminStatus)?.toUpperCase()
  if (adminStatus === 'DISABLED' || adminStatus === 'INACTIVE' || adminStatus === 'UNAVAILABLE') return false
  return true
}

export function normalizeWookExitLayout(raw, fallbackSeats = []) {
  const layoutObj = isObject(raw) ? raw : {}
  const sourceWidth = Number(layoutObj.source_width ?? layoutObj.sourceWidth)
  const sourceHeight = Number(layoutObj.source_height ?? layoutObj.sourceHeight)

  const rawSeats = Array.isArray(layoutObj.seats) && layoutObj.seats.length > 0
    ? layoutObj.seats
    : Array.isArray(fallbackSeats)
      ? fallbackSeats
      : []

  const seats = []
  const seatNoById = new Map()
  for (const seat of rawSeats) {
    if (!isObject(seat)) continue
    const seatId = normalizeId(seat.seat_id ?? seat.seatId)
    const seatNo = normalizeId(seat.seat_no ?? seat.seatNo) ?? seatId
    if (seatId && seatNo) seatNoById.set(seatId, seatNo)
    const polygon = normalizePolygon(seat.polygon)
    if (!polygon) continue
    seats.push(Object.freeze({
      seatId,
      seatNo: seatNo ?? '',
      polygon,
    }))
  }

  if (!seats.length && !(Number.isFinite(sourceWidth) && sourceWidth > 0)) {
    return null
  }

  return Object.freeze({
    sourceWidth: Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : null,
    sourceHeight: Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : null,
    seats: Object.freeze(seats),
    seatNoById,
  })
}

export function normalizeWookExitInitialSeat(raw) {
  if (!isObject(raw)) return null
  const seatId = normalizeId(raw.seat_id ?? raw.seatId)
  if (!seatId) return null
  const seatNo = normalizeId(raw.seat_no ?? raw.seatNo) ?? seatId
  // 서버가 보낸 UNKNOWN 또는 미확정 상태를 EMPTY로 임의 치환하지 않습니다.
  const occupancyStatus = normalizeSeatOccupancy(
    raw.occupancy_status ?? raw.occupancyStatus ?? raw.seat_status ?? raw.seatStatus ?? raw.status ?? raw.occupied,
  ) ?? (raw.plate_number || raw.plateNumber || raw.plate || raw.vehicle_id || raw.vehicleId ? 'OCCUPIED' : 'UNKNOWN')

  return {
    seatId,
    seatNo,
    seatType: normalizeId(raw.seat_type ?? raw.seatType),
    active: normalizeSeatActive(raw),
    occupancyStatus,
    vehicleId: normalizeId(raw.vehicle_id ?? raw.vehicleId),
    recordId: normalizeId(raw.record_id ?? raw.recordId),
    plateNumber: normalizeId(raw.plate_number ?? raw.plateNumber ?? raw.plate),
    analysisVehicleId: normalizeId(raw.analysis_vehicle_id ?? raw.analysisVehicleId),
    trackId: normalizeId(raw.track_id ?? raw.trackId),
    polygon: normalizePolygon(raw.polygon),
  }
}

export function normalizeWookExitInitialVehicle(raw) {
  if (!isObject(raw)) return null
  const analysisVehicleId = normalizeId(raw.analysis_vehicle_id ?? raw.analysisVehicleId)
  const trackId = normalizeId(raw.track_id ?? raw.trackId ?? raw.initial_track_id ?? raw.initialTrackId)
  const vehicleId = normalizeId(raw.vehicle_id ?? raw.vehicleId)
  const originSeatId = normalizeId(raw.origin_seat_id ?? raw.originSeatId ?? raw.seat_id ?? raw.seatId)
  if (!analysisVehicleId && !trackId && !vehicleId && !originSeatId) return null

  return {
    analysisVehicleId,
    trackId,
    vehicleId,
    recordId: normalizeId(raw.record_id ?? raw.recordId),
    plateNumber: normalizeId(raw.plate_number ?? raw.plateNumber ?? raw.plate),
    originSeatId,
    originSeatNo: normalizeId(raw.origin_seat_no ?? raw.originSeatNo ?? raw.seat_no ?? raw.seatNo),
    recordStatus: normalizeId(raw.record_status ?? raw.recordStatus)?.toUpperCase() ?? 'PARKED',
    exitTime: normalizeId(raw.exit_time ?? raw.exitTime),
    bbox: normalizeBbox(raw.bbox),
    metrics: normalizeWookExitMetrics(raw),
  }
}

export function normalizeWookExitInitialSnapshot(raw) {
  if (!isObject(raw)) return null
  const container = isObject(raw.initial_snapshot)
    ? raw.initial_snapshot
    : isObject(raw.initialSnapshot)
      ? raw.initialSnapshot
      : raw

  const rawSeats = Array.isArray(container.seats)
    ? container.seats
    : Array.isArray(container.zone_seats)
      ? container.zone_seats
      : Array.isArray(container.zoneSeats)
        ? container.zoneSeats
        : []
  const seats = rawSeats.map(normalizeWookExitInitialSeat).filter(Boolean)

  const rawVehicles = Array.isArray(container.vehicles)
    ? container.vehicles
    : Array.isArray(container.initial_vehicles)
      ? container.initial_vehicles
      : Array.isArray(container.initialVehicles)
        ? container.initialVehicles
        : Array.isArray(container.parked_vehicles)
          ? container.parked_vehicles
          : Array.isArray(container.parkedVehicles)
            ? container.parkedVehicles
            : Array.isArray(container.mappings)
              ? container.mappings
              : []
  const vehicles = rawVehicles.map(normalizeWookExitInitialVehicle).filter(Boolean)

  // vehicles에 seat_no가 빠져 있으면 seats에서 보완
  const seatNoMap = new Map(seats.map((s) => [s.seatId, s.seatNo]))
  for (const v of vehicles) {
    if (!v.originSeatNo && v.originSeatId && seatNoMap.has(v.originSeatId)) {
      v.originSeatNo = seatNoMap.get(v.originSeatId)
    }
  }

  const layoutInput = isObject(container.layout)
    ? container.layout
    : {
        source_width: container.source_width ?? container.sourceWidth,
        source_height: container.source_height ?? container.sourceHeight,
        seats: rawSeats,
      }
  const layout = normalizeWookExitLayout(layoutInput, rawSeats)

  const valid = !(
    raw.valid === false
    || raw.matched === false
    || raw.ok === false
    || container.valid === false
    || container.matched === false
    || container.ok === false
    || normalizeId(raw.status ?? container.status)?.toUpperCase() === 'MISMATCH'
  )

  return {
    valid,
    capturedAt: normalizeId(container.captured_at ?? container.capturedAt ?? raw.captured_at ?? raw.capturedAt),
    layout,
    seats,
    vehicles,
  }
}

export function normalizeApplyStatus(raw) {
  const upper = normalizeId(raw)?.toUpperCase()
  if (!upper) return null
  if (['SAVING', 'PENDING', 'DETECTED', 'DEPARTED', 'PROCESSING'].includes(upper)) return 'SAVING'
  if (['SAVED', 'APPLIED', 'SUCCEEDED', 'SUCCESS', 'DONE'].includes(upper)) return 'SAVED'
  if (['FAILED', 'SAVE_FAILED', 'ERROR'].includes(upper)) return 'FAILED'
  if (['UNDONE', 'REVERTED', 'ROLLED_BACK'].includes(upper)) return 'UNDONE'
  if (['PARKED', 'NONE', 'INITIAL', 'STAYED'].includes(upper)) return 'PARKED'
  return upper
}

export function normalizeWookExitLogRow(raw) {
  if (!isObject(raw)) return null
  const eventId = normalizeId(raw.event_id ?? raw.eventId)
  const analysisVehicleId = normalizeId(raw.analysis_vehicle_id ?? raw.analysisVehicleId)
  const trackId = normalizeId(raw.track_id ?? raw.trackId)
  const vehicleId = normalizeId(raw.vehicle_id ?? raw.vehicleId)
  const originSeatId = normalizeId(raw.origin_seat_id ?? raw.originSeatId ?? raw.seat_id ?? raw.seatId)
  const plateNumber = normalizeId(raw.plate_number ?? raw.plateNumber ?? raw.plate)

  if (!eventId && !analysisVehicleId && !trackId && !vehicleId && !plateNumber) return null

  const versionVal = raw.version ?? raw.latest_version ?? raw.latestVersion
  const version = Number.isSafeInteger(versionVal) && versionVal >= 0 ? versionVal : null

  const applyStatus = normalizeApplyStatus(raw.apply_status ?? raw.applyStatus ?? raw.save_status ?? raw.saveStatus)
    ?? (normalizeId(raw.undone_at ?? raw.undoneAt)
      ? 'UNDONE'
      : normalizeId(raw.saved_at ?? raw.savedAt ?? raw.applied_at ?? raw.appliedAt)
        ? 'SAVED'
        : null)

  let canUndo = null
  if (typeof raw.can_undo === 'boolean') canUndo = raw.can_undo
  else if (typeof raw.canUndo === 'boolean') canUndo = raw.canUndo
  else if (typeof raw.undoable === 'boolean') canUndo = raw.undoable
  else if (typeof raw.undo_allowed === 'boolean') canUndo = raw.undo_allowed
  else if (typeof raw.undo_blocked === 'boolean') canUndo = !raw.undo_blocked
  else if (typeof raw.undoBlocked === 'boolean') canUndo = !raw.undoBlocked

  const departedMs = raw.departed_video_time_ms ?? raw.departedVideoTimeMs ?? raw.video_time_ms ?? raw.videoTimeMs
  const rowKey = eventId
    ? `ev:${eventId}`
    : analysisVehicleId
      ? `av:${analysisVehicleId}`
      : trackId
        ? `tr:${trackId}`
        : vehicleId
          ? `vh:${vehicleId}`
          : `seat:${originSeatId ?? plateNumber}`

  return {
    rowKey,
    eventId,
    version,
    analysisVehicleId,
    trackId,
    vehicleId,
    recordId: normalizeId(raw.record_id ?? raw.recordId),
    plateNumber,
    originSeatId,
    originSeatNo: normalizeId(raw.origin_seat_no ?? raw.originSeatNo ?? raw.seat_no ?? raw.seatNo),
    departedVideoTimeMs: normalizeNumber(departedMs, { min: 0 }),
    savedAt: normalizeId(
      raw.saved_at ?? raw.savedAt ?? raw.applied_at ?? raw.appliedAt ?? raw.server_applied_at ?? raw.serverAppliedAt,
    ),
    undoneAt: normalizeId(raw.undone_at ?? raw.undoneAt),
    recordStatus: normalizeId(raw.record_status ?? raw.recordStatus)?.toUpperCase()
      ?? (applyStatus === 'SAVED' ? 'EXITING' : applyStatus === 'UNDONE' ? 'PARKED' : null),
    seatStatus: normalizeSeatOccupancy(raw.seat_status ?? raw.seatStatus ?? raw.occupancy_status ?? raw.occupancyStatus)
      ?? (applyStatus === 'SAVED' ? 'EMPTY' : applyStatus === 'UNDONE' ? 'OCCUPIED' : null),
    exitTime: normalizeId(raw.exit_time ?? raw.exitTime),
    applyStatus,
    failureReason: normalizeId(
      raw.failure_reason ?? raw.failureReason ?? raw.error_message ?? raw.errorMessage ?? raw.save_error ?? raw.saveError ?? raw.reason,
    ),
    canUndo,
    undoBlockReason: normalizeId(
      raw.undo_block_reason ?? raw.undoBlockReason ?? raw.cannot_undo_reason ?? raw.cannotUndoReason,
    ),
    metrics: normalizeWookExitMetrics(raw),
    disappeared: Boolean(raw.disappeared),
  }
}

export function normalizeWookExitSessionStatus(raw) {
  if (typeof raw !== 'string') return null
  const upper = raw.trim().toUpperCase()
  if (upper === 'CANCELLED') return 'CANCELED'
  return upper || null
}

/**
 * GET /sessions/latest 및 GET /sessions/{id} 응답을 정규화합니다.
 */
export function normalizeWookExitSession(data, { originOverride = null } = {}) {
  if (!isObject(data)) {
    throw new WookExitApiError('세션 응답이 JSON 객체가 아닙니다.', {
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  const sessionId = normalizeId(data.session_id ?? data.sessionId)
  if (!sessionId) {
    throw new WookExitApiError('세션 응답에 session_id가 없습니다.', {
      code: 'INVALID_RESPONSE',
      data,
    })
  }

  const status = normalizeWookExitSessionStatus(data.status) ?? 'VALIDATING'
  const encodedId = encodeURIComponent(sessionId)

  const initialSnapshot = normalizeWookExitInitialSnapshot(data.initial_snapshot ?? data.initialSnapshot)

  const rawError = isObject(data.error) ? data.error : null
  const errCode = normalizeId(rawError?.code ?? data.error_code ?? data.errorCode ?? data.code)
  const errMessage = normalizeId(rawError?.message ?? data.error_message ?? data.errorMessage ?? (status === 'FAILED' ? data.message : null))

  const validationMismatch = Boolean(
    (initialSnapshot && initialSnapshot.valid === false)
    || isInitialMismatchSignal(errCode, errMessage, rawError ?? data),
  )

  const validationDetails = validationMismatch
    ? normalizeWookExitValidationDetails(data, errMessage)
    : null

  const errorObj = validationMismatch
    ? { code: errCode ?? 'INITIAL_MISMATCH', message: WOOK_EXIT_INITIAL_MISMATCH_MESSAGE }
    : (rawError || status === 'FAILED' || status === 'EXPIRED')
      ? {
          code: errCode,
          message: errMessage ?? (status === 'EXPIRED'
            ? '세션 보관 기간이 만료되었습니다. 새 출차 분석을 시작해 주세요.'
            : '출차 분석 처리 중 오류가 발생했습니다.'),
        }
      : null

  const canExposeMedia = !validationMismatch && ['ANALYZING', 'COMPLETED', 'FAILED', 'CANCELED'].includes(status)
  const rawMediaUrl = Object.hasOwn(data, 'media_url')
    ? data.media_url
    : Object.hasOwn(data, 'mediaUrl')
      ? data.mediaUrl
      : ['ANALYZING', 'COMPLETED'].includes(status)
        ? `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedId}/media`
        : null

  const rawTimelineUrl = Object.hasOwn(data, 'timeline_url')
    ? data.timeline_url
    : Object.hasOwn(data, 'timelineUrl')
      ? data.timelineUrl
      : status === 'COMPLETED'
        ? `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedId}/timeline`
        : null

  const mediaUrl = canExposeMedia ? resolveWookExitUrl(rawMediaUrl, originOverride) : null
  const timelineUrl = !validationMismatch ? resolveWookExitUrl(rawTimelineUrl, originOverride) : null

  const rawLogs = Array.isArray(data.logs)
    ? data.logs
    : Array.isArray(data.vehicle_logs)
      ? data.vehicle_logs
      : Array.isArray(data.vehicleLogs)
        ? data.vehicleLogs
        : Array.isArray(data.results)
          ? data.results
          : Array.isArray(data.result_rows)
            ? data.result_rows
            : Array.isArray(data.resultRows)
              ? data.resultRows
              : []
  const logs = rawLogs.map(normalizeWookExitLogRow).filter(Boolean)

  const progressObj = isObject(data.progress) ? data.progress : null
  const processedFrames = normalizeNumber(
    data.processed_frames ?? data.processedFrames ?? progressObj?.processed_frames ?? progressObj?.processedFrames,
    { min: 0 },
  )
  const totalFrames = normalizeNumber(
    data.total_frames ?? data.totalFrames ?? progressObj?.total_frames ?? progressObj?.totalFrames,
    { min: 1 },
  )
  const processedUntilMs = normalizeNumber(
    data.processed_until_ms ?? data.processedUntilMs ?? progressObj?.processed_until_ms ?? progressObj?.processedUntilMs,
    { min: 0 },
  )
  const durationMs = normalizeNumber(
    data.duration_ms ?? data.durationMs ?? progressObj?.duration_ms ?? progressObj?.durationMs,
    { min: 0 },
  )
  const progressValue = normalizeNumber(
    typeof data.progress === 'number' ? data.progress : (progressObj?.percent ?? progressObj?.ratio),
    { min: 0 },
  )

  return {
    sessionId,
    status,
    branchId: normalizeId(data.branch_id ?? data.branchId),
    floorId: normalizeId(data.floor_id ?? data.floorId),
    zoneId: normalizeId(data.zone_id ?? data.zoneId),
    mediaUrl,
    timelineUrl,
    initialSnapshot,
    durationMs,
    processedFrames,
    totalFrames,
    processedUntilMs,
    progress: progressValue,
    message: normalizeId(data.message ?? progressObj?.message),
    lastEventSeq: Number.isSafeInteger(data.last_event_seq ?? data.lastEventSeq)
      ? (data.last_event_seq ?? data.lastEventSeq)
      : 0,
    logs,
    error: errorObj,
    validationMismatch,
    validationDetails,
  }
}

/* ───────────── NDJSON 디코더 및 이벤트 파서 ───────────── */

export function createWookExitNdjsonDecoder(onLine) {
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let stopped = false

  function drain() {
    let start = 0
    let newlineIndex = buffer.indexOf('\n', start)
    while (newlineIndex !== -1) {
      const line = buffer.slice(start, newlineIndex).replace(/\r$/, '')
      start = newlineIndex + 1
      if (line.trim() && onLine(line) === true) {
        stopped = true
        break
      }
      newlineIndex = buffer.indexOf('\n', start)
    }
    buffer = buffer.slice(start)
    return stopped
  }

  return {
    push(chunk) {
      if (stopped) return true
      buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
      return drain()
    },
    end() {
      if (stopped) return true
      buffer += decoder.decode()
      if (drain()) return true
      const rest = buffer.replace(/\r$/, '').trim()
      buffer = ''
      if (rest && onLine(rest) === true) {
        stopped = true
      }
      return stopped
    },
    get pending() {
      return buffer
    },
  }
}

export function parseWookExitEventLine(line) {
  let raw
  try {
    raw = JSON.parse(line)
  } catch {
    return { ok: false, reason: 'JSON 파싱 실패', line }
  }
  if (!isObject(raw)) {
    return { ok: false, reason: '이벤트가 JSON 객체가 아닙니다.', line }
  }
  if (typeof raw.session_id !== 'string' || !raw.session_id.trim()) {
    return { ok: false, reason: 'session_id가 없습니다.', line }
  }
  if (!Number.isSafeInteger(raw.event_seq) || raw.event_seq < 1) {
    return { ok: false, reason: 'event_seq가 올바르지 않습니다.', line }
  }
  if (typeof raw.type !== 'string' || !raw.type.trim()) {
    return { ok: false, reason: 'type이 없습니다.', line }
  }
  if (raw.video_time_ms != null && (typeof raw.video_time_ms !== 'number' || !Number.isFinite(raw.video_time_ms) || raw.video_time_ms < 0)) {
    return { ok: false, reason: 'video_time_ms 형식이 올바르지 않습니다.', line }
  }
  if (raw.data != null && !isObject(raw.data)) {
    return { ok: false, reason: 'data가 객체가 아닙니다.', line }
  }
  return {
    ok: true,
    event: {
      session_id: raw.session_id.trim(),
      event_seq: raw.event_seq,
      type: raw.type.trim(),
      video_time_ms: raw.video_time_ms ?? null,
      data: raw.data ?? {},
    },
  }
}

/* ───────────── Spring 세션 API ───────────── */

/**
 * POST /api/admin/wook-exit/v1/sessions
 * multipart: zoneId, file
 * 응답 202: { "session_id": "...", "status": "VALIDATING" }
 */
export async function createWookExitSession(
  { zoneId, file },
  { signal, fetchImpl = fetch } = {},
) {
  if (zoneId == null || String(zoneId).trim() === '') {
    throw new WookExitApiError('주차 구역을 선택해 주세요.', { code: 'INVALID_INPUT' })
  }
  if (!file) {
    throw new WookExitApiError('출차 영상을 선택해 주세요.', { code: 'INVALID_INPUT' })
  }

  const form = new FormData()
  form.append('zoneId', String(zoneId).trim())
  form.append('file', file)

  const path = `${WOOK_EXIT_API_BASE_PATH}/sessions`
  const response = await fetchImpl(wookExitApiUrl('/sessions'), {
    method: 'POST',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    redirect: 'error',
    body: form,
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createWookExitHttpError(response.status, data, path, { context: 'create' })
  }
  const sid = isObject(data) ? normalizeId(data.session_id ?? data.sessionId) : null
  if (!sid) {
    throw new WookExitApiError('세션 생성 응답에 session_id가 없습니다.', {
      status: response.status,
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  return {
    sessionId: sid,
    status: normalizeWookExitSessionStatus(data.status) ?? 'VALIDATING',
    httpStatus: response.status,
  }
}

/**
 * GET /api/admin/wook-exit/v1/sessions/latest?branchId=...
 * 현재 관리자·지점의 최근 세션. 없으면 204(null 반환).
 */
export async function getLatestWookExitSession(
  branchId,
  { signal, fetchImpl = fetch, originOverride = null } = {},
) {
  if (branchId == null || String(branchId).trim() === '') {
    throw new WookExitApiError('지점 ID가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const path = `${WOOK_EXIT_API_BASE_PATH}/sessions/latest`
  const url = `${wookExitApiUrl('/sessions/latest')}?branchId=${encodeURIComponent(String(branchId).trim())}`
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 204) return null
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createWookExitHttpError(response.status, data, path, { context: 'latest' })
  }
  return normalizeWookExitSession(data, { originOverride })
}

/**
 * GET /api/admin/wook-exit/v1/sessions/{id}
 */
export async function getWookExitSession(
  sessionId,
  { signal, fetchImpl = fetch, originOverride = null } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookExitApiError('조회할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedId = encodeURIComponent(String(sessionId).trim())
  const path = `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedId}`
  const response = await fetchImpl(wookExitApiUrl(`/sessions/${encodedId}`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createWookExitHttpError(response.status, data, path, { context: 'session' })
  }
  return normalizeWookExitSession(data, { originOverride })
}

/**
 * GET /api/admin/wook-exit/v1/sessions/{id}/events?after_seq=0
 * application/x-ndjson 실시간 스트림 구독.
 */
export async function streamWookExitEvents(
  sessionId,
  { afterSeq = 0, signal, onEvent, fetchImpl = fetch } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookExitApiError('구독할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedId = encodeURIComponent(String(sessionId).trim())
  const safeAfterSeq = Number.isSafeInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0
  const path = `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedId}/events`
  const url = `${wookExitApiUrl(`/sessions/${encodedId}/events`)}?after_seq=${safeAfterSeq}`

  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: NDJSON_CONTENT_TYPE },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })

  if (!response.ok) {
    throw createWookExitHttpError(response.status, await readResponseBody(response), path, { context: 'events' })
  }

  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (contentType !== NDJSON_CONTENT_TYPE || !response.body?.getReader) {
    void response.body?.cancel?.().catch(() => {})
    throw new WookExitApiError(
      `출차 분석 이벤트 응답이 NDJSON 형식이 아닙니다 (content-type: ${contentType ?? '없음'}).`,
      { status: response.status, code: 'NOT_NDJSON' },
    )
  }

  let parseFailure = null
  let terminalReceived = false
  let stoppedByConsumer = false

  const decoder = createWookExitNdjsonDecoder((line) => {
    const parsed = parseWookExitEventLine(line)
    if (!parsed.ok) {
      parseFailure = new WookExitApiError(
        `이벤트 스트림 파싱에 실패했습니다 (${parsed.reason}).`,
        { code: 'STREAM_PARSE_ERROR' },
      )
      return true
    }
    const { event } = parsed
    if (
      event.type === 'complete'
      || (event.type === 'error' && event.data?.fatal !== false)
      || (event.type === 'initial_validated' && isInitialMismatchSignal(event.data?.code, event.data?.message, event.data))
    ) {
      terminalReceived = true
    }
    if (onEvent?.(event) === true) {
      stoppedByConsumer = true
      return true
    }
    return false
  })

  const reader = response.body.getReader()
  try {
    while (true) {
      let chunk
      try {
        chunk = await reader.read()
      } catch (error) {
        if (signal?.aborted) throw error
        throw new WookExitApiError(
          `이벤트 스트림 연결이 끊겼습니다.${error?.message ? ` (${error.message})` : ''}`,
          { code: 'STREAM_DISCONNECTED' },
        )
      }
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      }
      if (chunk.done) {
        decoder.end()
        break
      }
      if (decoder.push(chunk.value)) {
        break
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock?.()
  }

  if (parseFailure) throw parseFailure
  return { terminalReceived, stoppedByConsumer }
}

/**
 * GET /api/admin/wook-exit/v1/sessions/{id}/timeline
 * 준비된 실제 프레임·시점별 이벤트 (완료 후 불변 분석 데이터).
 */
export async function getWookExitTimeline(
  sessionId,
  { timelineUrl = null, signal, fetchImpl = fetch } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookExitApiError('타임라인을 조회할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedId = encodeURIComponent(String(sessionId).trim())
  const path = `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedId}/timeline`
  const resolvedUrl = resolveWookExitUrl(timelineUrl) ?? wookExitApiUrl(`/sessions/${encodedId}/timeline`)
  const response = await fetchImpl(resolvedUrl, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createWookExitHttpError(response.status, data, path, { context: 'timeline' })
  }
  if (!isObject(data)) {
    throw new WookExitApiError('타임라인 응답이 JSON 객체가 아닙니다.', {
      status: response.status,
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  const responseSid = normalizeId(data.session_id ?? data.sessionId)
  if (responseSid && responseSid !== String(sessionId).trim()) {
    throw new WookExitApiError('타임라인 응답의 session_id가 일치하지 않습니다.', {
      status: response.status,
      code: 'SESSION_MISMATCH',
      data,
    })
  }
  return data
}

/**
 * POST /api/admin/wook-exit/v1/sessions/{id}/events/{eventId}/undo
 * 요청: { "request_id": "UUID", "expected_version": 1 }
 * 응답: { event_id, version, apply_status: "UNDONE", undone_at, 복원된 DB 상태 }
 */
export async function undoWookExitEvent(
  sessionId,
  eventId,
  { requestId, expectedVersion },
  { signal, fetchImpl = fetch } = {},
) {
  if (!sessionId || !String(sessionId).trim() || !eventId || !String(eventId).trim()) {
    throw new WookExitApiError('되돌릴 세션 또는 이벤트 ID가 없습니다.', { code: 'INVALID_INPUT' })
  }
  if (!requestId || !String(requestId).trim()) {
    throw new WookExitApiError('되돌리기 요청 ID(request_id)가 없습니다.', { code: 'INVALID_INPUT' })
  }
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new WookExitApiError('되돌리기 버전(expected_version)이 올바르지 않습니다.', { code: 'INVALID_INPUT' })
  }

  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const encodedEvent = encodeURIComponent(String(eventId).trim())
  const path = `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedSession}/events/${encodedEvent}/undo`

  const response = await fetchImpl(
    wookExitApiUrl(`/sessions/${encodedSession}/events/${encodedEvent}/undo`),
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      redirect: 'error',
      body: JSON.stringify({
        request_id: String(requestId).trim(),
        expected_version: expectedVersion,
      }),
      signal,
    },
  )
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createWookExitHttpError(response.status, data, path, { context: 'undo' })
  }
  if (!isObject(data)) {
    throw new WookExitApiError('되돌리기 응답이 JSON 객체가 아닙니다.', {
      status: response.status,
      code: 'INVALID_RESPONSE',
      data,
    })
  }

  const restored = isObject(data.restored_state)
    ? data.restored_state
    : isObject(data.restoredState)
      ? data.restoredState
      : isObject(data.restored)
        ? data.restored
        : data

  return {
    eventId: normalizeId(data.event_id ?? data.eventId) ?? String(eventId).trim(),
    version: Number.isSafeInteger(data.version) ? data.version : expectedVersion + 1,
    applyStatus: normalizeApplyStatus(data.apply_status ?? data.applyStatus) ?? 'UNDONE',
    undoneAt: normalizeId(data.undone_at ?? data.undoneAt),
    seatId: normalizeId(restored.seat_id ?? restored.seatId ?? data.seat_id ?? data.seatId),
    seatNo: normalizeId(restored.seat_no ?? restored.seatNo ?? data.seat_no ?? data.seatNo),
    seatStatus: normalizeSeatOccupancy(
      restored.seat_status ?? restored.seatStatus ?? restored.occupancy_status ?? restored.occupancyStatus ?? data.seat_status,
    ) ?? 'OCCUPIED',
    recordId: normalizeId(restored.record_id ?? restored.recordId ?? data.record_id ?? data.recordId),
    recordStatus: normalizeId(restored.record_status ?? restored.recordStatus ?? data.record_status)?.toUpperCase() ?? 'PARKED',
    vehicleId: normalizeId(restored.vehicle_id ?? restored.vehicleId ?? data.vehicle_id ?? data.vehicleId),
    plateNumber: normalizeId(restored.plate_number ?? restored.plateNumber ?? restored.plate ?? data.plate_number),
    raw: data,
  }
}

/* ───────────── 분석 영상 MP4 생성 · 상태 조회 · 다운로드 API ───────────── */

const VALID_EXIT_EXPORT_STATUSES = new Set(['QUEUED', 'RENDERING', 'READY', 'FAILED', 'EXPIRED'])

function isOriginalExitMediaPath(url) {
  if (typeof url !== 'string') return false
  return /\/sessions\/[^/?#]+\/media(?:\/[^/?#]+)?(?:[?#]|$)/i.test(url)
}

export function normalizeWookExitExportStatus(raw) {
  if (typeof raw !== 'string') return null
  const upper = raw.trim().toUpperCase()
  return VALID_EXIT_EXPORT_STATUSES.has(upper) ? upper : null
}

export function resolveWookExitExportDownloadUrl(sessionId, exportId, rawDownloadUrl = null, originOverride = null) {
  const resolved = resolveWookExitUrl(rawDownloadUrl, originOverride)
  // 원본 영상 URL(/media)은 분석 영상 다운로드 URL로 절대 사용하지 않습니다.
  if (resolved && !isOriginalExitMediaPath(resolved)) return resolved
  if (!sessionId || !exportId) return null
  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const encodedExport = encodeURIComponent(String(exportId).trim())
  const fallbackPath = `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedSession}/exports/${encodedExport}/download`
  return resolveWookExitUrl(fallbackPath, originOverride)
}

export function normalizeWookExitExport(data, sessionId, { originOverride = null, fallbackExportId = null } = {}) {
  if (!isObject(data)) {
    throw new WookExitApiError('분석 영상 생성 응답이 JSON 객체가 아닙니다.', {
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  const exportId = normalizeId(data.export_id ?? data.exportId) ?? normalizeId(fallbackExportId)
  if (!exportId) {
    throw new WookExitApiError('분석 영상 생성 응답에 export_id가 없습니다.', {
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  const status = normalizeWookExitExportStatus(data.status)
  if (!status) {
    throw new WookExitApiError(`지원하지 않는 분석 영상 생성 상태입니다: ${String(data.status ?? '없음')}`, {
      code: 'INVALID_RESPONSE',
      data,
    })
  }

  const rawProgress = data.progress
  const progress = typeof rawProgress === 'number' && Number.isFinite(rawProgress) && rawProgress >= 0
    ? Math.min(100, Math.round(rawProgress))
    : null

  const rawDownloadUrl = data.download_url ?? data.downloadUrl ?? null
  const downloadUrl = status === 'READY'
    ? resolveWookExitExportDownloadUrl(sessionId, exportId, rawDownloadUrl, originOverride)
    : null

  const errorObj = isObject(data.error)
    ? {
        code: normalizeId(data.error.code),
        message: normalizeId(data.error.message) ?? '분석 영상 생성에 실패했습니다.',
      }
    : (status === 'FAILED' || status === 'EXPIRED') && normalizeId(data.message)
      ? { code: normalizeId(data.code), message: normalizeId(data.message) }
      : null

  return {
    exportId,
    status,
    progress,
    downloadUrl,
    error: errorObj,
  }
}

/**
 * POST /api/admin/wook-exit/v1/sessions/{sessionId}/exports
 * 응답 202: { export_id, status }
 */
export async function createWookExitExport(
  sessionId,
  { signal, fetchImpl = fetch, originOverride = null } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookExitApiError('분석 영상을 생성할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const path = `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedSession}/exports`
  const response = await fetchImpl(wookExitApiUrl(`/sessions/${encodedSession}/exports`), {
    method: 'POST',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createWookExitHttpError(response.status, data, path, { context: 'export' })
  }
  return {
    ...normalizeWookExitExport(data, sessionId, { originOverride }),
    httpStatus: response.status,
  }
}

/**
 * GET /api/admin/wook-exit/v1/sessions/{sessionId}/exports/{exportId}
 * 응답: { export_id, status, progress, download_url, error }
 */
export async function getWookExitExport(
  sessionId,
  exportId,
  { signal, fetchImpl = fetch, originOverride = null } = {},
) {
  if (!sessionId || !String(sessionId).trim() || !exportId || !String(exportId).trim()) {
    throw new WookExitApiError('조회할 세션 또는 생성 작업 ID가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const encodedExport = encodeURIComponent(String(exportId).trim())
  const path = `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedSession}/exports/${encodedExport}`
  const response = await fetchImpl(wookExitApiUrl(`/sessions/${encodedSession}/exports/${encodedExport}`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createWookExitHttpError(response.status, data, path, { context: 'export' })
  }
  return normalizeWookExitExport(data, sessionId, { originOverride, fallbackExportId: exportId })
}

/**
 * GET /api/admin/wook-exit/v1/sessions/{sessionId}/exports/{exportId}/download
 * 서버가 렌더링한 완성 MP4 바이너리를 받아 Blob으로 반환합니다.
 */
export async function downloadWookExitExportMp4(
  sessionId,
  exportId,
  { downloadUrl = null, signal, fetchImpl = fetch } = {},
) {
  const url = resolveWookExitExportDownloadUrl(sessionId, exportId, downloadUrl)
  if (!url) {
    throw new WookExitApiError('다운로드할 분석 영상 주소가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const encodedExport = encodeURIComponent(String(exportId).trim())
  const path = `${WOOK_EXIT_API_BASE_PATH}/sessions/${encodedSession}/exports/${encodedExport}/download`

  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'video/mp4, application/octet-stream' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (!response.ok) {
    throw createWookExitHttpError(response.status, await readResponseBody(response), path, { context: 'export' })
  }
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
  if (contentType === 'application/json' || contentType === 'text/html') {
    throw new WookExitApiError(
      `분석 영상 MP4 대신 잘못된 응답 형식(${contentType})을 받았습니다.`,
      { status: response.status, code: 'INVALID_MEDIA_RESPONSE' },
    )
  }
  const blob = await response.blob()
  if (!blob || blob.size === 0) {
    throw new WookExitApiError('다운로드된 분석 영상 파일이 비어 있습니다.', {
      status: response.status,
      code: 'EMPTY_MEDIA_RESPONSE',
    })
  }
  return {
    blob,
    filename: `live-exit-analysis-${String(sessionId).trim()}.mp4`,
  }
}
