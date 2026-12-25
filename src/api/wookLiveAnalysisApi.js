// 실시간 분석 API (Spring /api/admin/wook-live-analysis/v1).
// 브라우저는 Spring 엔드포인트만 호출하며, HttpOnly 인증 쿠키(credentials: 'include')를 사용합니다.
// Node 단위 테스트에서도 그대로 import할 수 있도록 fetch 기반으로 작성합니다.

export const WOOK_LIVE_API_BASE_PATH = '/api/admin/wook-live-analysis/v1'
export const WOOK_LIVE_POLL_INTERVAL_MS = 1500
const NDJSON_CONTENT_TYPE = 'application/x-ndjson'

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function apiOrigin() {
  return (import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')
}

export function wookLiveApiUrl(path = '') {
  return `${apiOrigin()}${WOOK_LIVE_API_BASE_PATH}${path}`
}

/**
 * 서버가 내려준 media_url / timeline_url 등 상대 경로를 현재 API Origin 기준으로 정규화합니다.
 */
export function resolveLiveAnalysisUrl(rawUrl, originOverride = null) {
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

export class WookLiveAnalysisApiError extends Error {
  constructor(message, { status = null, code = 'ERROR', data = null, expired = false } = {}) {
    super(message)
    this.name = 'WookLiveAnalysisApiError'
    this.status = status
    this.code = code
    this.data = data
    this.expired = expired
  }
}

function redirectToLoginIfBrowser() {
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.replace('/login')
  }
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
  if (/EXPIRED|RETENTION|GONE|NOT_FOUND/.test(code) && /EXPIRED|SESSION|MEDIA|TIMELINE/.test(code)) return true
  if (/만료|보관 기간|expired/i.test(message)) return true
  return false
}

export function createLiveHttpError(status, data, path, { context = 'general' } = {}) {
  const message = extractServerMessage(data)
  const code = extractServerCode(data) || 'HTTP_ERROR'

  if (status === 401) {
    redirectToLoginIfBrowser()
    return new WookLiveAnalysisApiError('로그인이 만료되었습니다. 다시 로그인해 주세요.', {
      status,
      code: 'UNAUTHORIZED',
      data,
    })
  }

  if (isExpirationSignal(status, code, message)) {
    return new WookLiveAnalysisApiError(
      message || '세션 보관 기간이 만료되어 분석 결과나 원본 영상을 불러올 수 없습니다. 새 분석을 시작해 주세요.',
      { status, code: code === 'HTTP_ERROR' ? 'SESSION_EXPIRED' : code, data, expired: true },
    )
  }

  if (status === 404) {
    if (context === 'export') {
      const missingEndpoint = !code || code === 'HTTP_ERROR' || /no static resource|no handler|no endpoint|not supported/i.test(message)
      if (missingEndpoint) {
        return new WookLiveAnalysisApiError(
          message || `분석 영상 생성 API가 아직 서버에 준비되지 않았습니다: ${path} (HTTP 404)`,
          { status, code: 'ENDPOINT_NOT_IMPLEMENTED', data },
        )
      }
      return new WookLiveAnalysisApiError(
        message || '요청한 분석 영상 생성 작업을 찾을 수 없거나 보관 기간이 만료되었습니다.',
        { status, code: code === 'HTTP_ERROR' ? 'EXPORT_EXPIRED' : code, data, expired: true },
      )
    }
    if (['session', 'timeline', 'media', 'save'].includes(context) && !/no static resource|no handler/i.test(message)) {
      return new WookLiveAnalysisApiError(
        message || '분석 세션을 찾을 수 없거나 보관 기간이 만료되었습니다.',
        { status, code: code === 'HTTP_ERROR' ? 'SESSION_EXPIRED' : code, data, expired: true },
      )
    }
    return new WookLiveAnalysisApiError(
      message || `실시간 분석 API 경로를 찾을 수 없습니다: ${path} (HTTP 404)`,
      { status, code, data },
    )
  }

  if (status === 409) {
    return new WookLiveAnalysisApiError(
      message || (context === 'save'
        ? '차량 버전 또는 주차면 상태가 변경되었습니다. 최신 상태를 다시 확인해 주세요.'
        : '요청이 현재 세션 상태와 충돌합니다 (HTTP 409).'),
      { status, code: code === 'HTTP_ERROR' ? 'CONFLICT' : code, data },
    )
  }

  if (status === 422) {
    return new WookLiveAnalysisApiError(
      message || '저장 조건을 충족하지 않습니다.',
      { status, code: code === 'HTTP_ERROR' ? 'UNPROCESSABLE' : code, data },
    )
  }

  if (status === 405 || status === 501) {
    return new WookLiveAnalysisApiError(
      message || (context === 'export'
        ? `분석 영상 생성 API가 아직 서버에 준비되지 않았습니다: ${path} (HTTP ${status})`
        : `실시간 분석 API 경로를 찾을 수 없습니다: ${path} (HTTP ${status})`),
      { status, code: context === 'export' ? 'ENDPOINT_NOT_IMPLEMENTED' : code, data },
    )
  }

  return new WookLiveAnalysisApiError(
    message || `서버 요청이 실패했습니다 (HTTP ${status}).`,
    { status, code, data },
  )
}

export function describeLiveApiError(error) {
  if (!error) return ''
  if (error instanceof WookLiveAnalysisApiError) return error.message
  if (error instanceof TypeError) return '서버에 연결할 수 없습니다. 네트워크 및 Spring 서버 상태를 확인해 주세요.'
  return error.message || '실시간 분석 중 알 수 없는 오류가 발생했습니다.'
}

/* ───────────── 응답 정규화 ───────────── */

function normalizeId(value) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text.length > 0 ? text : null
}

function normalizeNumber(value, { min = 0 } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return value >= min ? value : null
}

function normalizeConfidenceScore(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < 0 || value > 1) return null
  return value
}

export function normalizeLiveConfidence(raw) {
  if (!isObject(raw)) return null
  const vehicle_detection = normalizeConfidenceScore(raw.vehicle_detection ?? raw.vehicleDetection)
  const plate_detection = normalizeConfidenceScore(raw.plate_detection ?? raw.plateDetection)
  const ocr_vote_agreement = normalizeConfidenceScore(raw.ocr_vote_agreement ?? raw.ocrVoteAgreement)
  if (vehicle_detection === null && plate_detection === null && ocr_vote_agreement === null) {
    return null
  }
  return { vehicle_detection, plate_detection, ocr_vote_agreement }
}

export function normalizeParkingRecordDto(raw) {
  if (!isObject(raw)) return null
  const recordId = raw.recordId ?? raw.record_id ?? raw.id ?? null
  const vehicleId = raw.vehicleId ?? raw.vehicle_id ?? null
  const seatId = raw.seatId ?? raw.seat_id ?? null
  const seatNo = normalizeId(raw.seatNo ?? raw.seat_no)
  const plateNumber = normalizeId(raw.plateNumber ?? raw.plate_number)
  const entryTime = normalizeId(raw.entryTime ?? raw.entry_time)
  const exitTime = normalizeId(raw.exitTime ?? raw.exit_time)
  const status = normalizeId(raw.status)
  if (recordId == null && vehicleId == null && plateNumber == null && entryTime == null) {
    return null
  }
  return {
    recordId,
    vehicleId,
    seatId,
    seatNo,
    plateNumber,
    entryTime,
    exitTime,
    status,
    raw,
  }
}

export function normalizeResultRow(raw) {
  if (!isObject(raw)) return null
  const analysisVehicleId = normalizeId(raw.analysis_vehicle_id ?? raw.analysisVehicleId)
  if (!analysisVehicleId) return null

  const rawSeatIds = Array.isArray(raw.seat_ids)
    ? raw.seat_ids
    : Array.isArray(raw.seatIds)
      ? raw.seatIds
      : raw.seat_id != null
        ? [raw.seat_id]
        : raw.seatId != null
          ? [raw.seatId]
          : []
  const seatIds = []
  const seenSeatIds = new Set()
  for (const item of rawSeatIds) {
    const id = normalizeId(item)
    if (id && !seenSeatIds.has(id)) {
      seenSeatIds.add(id)
      seatIds.push(id)
    }
  }

  const rawSeatNos = Array.isArray(raw.seat_nos)
    ? raw.seat_nos
    : Array.isArray(raw.seatNos)
      ? raw.seatNos
      : raw.seat_no != null
        ? [raw.seat_no]
        : raw.seatNo != null
          ? [raw.seatNo]
          : []
  const seatNos = []
  const seenSeatNos = new Set()
  for (const item of rawSeatNos) {
    const text = normalizeId(item)
    if (text && !seenSeatNos.has(text)) {
      seenSeatNos.add(text)
      seatNos.push(text)
    }
  }

  const ocrStatus = normalizeId(raw.ocr_status ?? raw.ocrStatus)?.toUpperCase() ?? null
  const matchStatus = normalizeId(raw.match_status ?? raw.matchStatus)?.toUpperCase() ?? null
  const parkingStatus = normalizeId(raw.parking_status ?? raw.parkingStatus)?.toUpperCase() ?? null
  const rawPlate = normalizeId(raw.plate ?? raw.plate_number ?? raw.plateNumber)
  const plate = ocrStatus === 'OCR_ERROR' || rawPlate === '인식실패' ? null : rawPlate

  const versionVal = raw.version ?? raw.latest_version ?? raw.latestVersion
  const version = Number.isSafeInteger(versionVal) && versionVal >= 0 ? versionVal : 0

  const record = normalizeParkingRecordDto(raw.record ?? raw.saved_record ?? raw.savedRecord)
  const saveStatus = normalizeId(raw.save_status ?? raw.saveStatus)?.toUpperCase()
    ?? (record ? 'SAVED' : null)

  let canSave = null
  if (typeof raw.can_save === 'boolean') canSave = raw.can_save
  else if (typeof raw.canSave === 'boolean') canSave = raw.canSave
  else if (typeof raw.saveable === 'boolean') canSave = raw.saveable
  else if (typeof raw.save_allowed === 'boolean') canSave = raw.save_allowed
  else if (typeof raw.save_blocked === 'boolean') canSave = !raw.save_blocked
  else if (typeof raw.saveBlocked === 'boolean') canSave = !raw.saveBlocked

  const saveBlockReason = normalizeId(
    raw.save_block_reason ?? raw.saveBlockReason ?? raw.save_reason ?? raw.saveReason ?? raw.cannot_save_reason,
  )

  return {
    analysisVehicleId,
    trackId: normalizeId(raw.track_id ?? raw.trackId ?? raw.initial_track_id ?? raw.initialTrackId),
    entryOrder: Number.isSafeInteger(raw.entry_order ?? raw.entryOrder) ? (raw.entry_order ?? raw.entryOrder) : null,
    detectionId: normalizeId(raw.detection_id ?? raw.detectionId),
    plate,
    ocrStatus,
    matchStatus,
    parkingStatus,
    seatIds,
    seatNos,
    confidence: normalizeLiveConfidence(raw.confidence),
    version,
    canSave,
    saveBlockReason,
    saveStatus,
    record,
  }
}

export function normalizeLiveSessionStatus(raw) {
  if (typeof raw !== 'string') return null
  const upper = raw.trim().toUpperCase()
  if (upper === 'CANCELLED') return 'CANCELED'
  return upper || null
}

/**
 * GET /sessions/latest 및 GET /sessions/{id} 응답을 정규화합니다.
 */
export function normalizeLiveAnalysisSession(data, { originOverride = null } = {}) {
  if (!isObject(data)) {
    throw new WookLiveAnalysisApiError('세션 응답이 JSON 객체가 아닙니다.', {
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  const sessionId = normalizeId(data.session_id ?? data.sessionId)
  if (!sessionId) {
    throw new WookLiveAnalysisApiError('세션 응답에 session_id가 없습니다.', {
      code: 'INVALID_RESPONSE',
      data,
    })
  }

  const status = normalizeLiveSessionStatus(data.status) ?? 'RUNNING'
  const stage = normalizeId(data.stage)?.toUpperCase() ?? null
  const isCompleted = status === 'COMPLETED'
  const encodedId = encodeURIComponent(sessionId)

  const rawMediaUrl = Object.hasOwn(data, 'media_url')
    ? data.media_url
    : Object.hasOwn(data, 'mediaUrl')
      ? data.mediaUrl
      : isCompleted
        ? `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedId}/media/parking`
        : null

  const rawTimelineUrl = Object.hasOwn(data, 'timeline_url')
    ? data.timeline_url
    : Object.hasOwn(data, 'timelineUrl')
      ? data.timelineUrl
      : isCompleted
        ? `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedId}/timeline`
        : null

  const mediaUrl = isCompleted ? resolveLiveAnalysisUrl(rawMediaUrl, originOverride) : null
  const timelineUrl = isCompleted ? resolveLiveAnalysisUrl(rawTimelineUrl, originOverride) : null

  const rawRows = Array.isArray(data.result_rows)
    ? data.result_rows
    : Array.isArray(data.resultRows)
      ? data.resultRows
      : []
  const resultRows = rawRows.map(normalizeResultRow).filter(Boolean)

  const errorObj = isObject(data.error)
    ? {
        code: normalizeId(data.error.code),
        message: normalizeId(data.error.message) ?? '분석 처리 중 오류가 발생했습니다.',
      }
    : (status === 'FAILED' || status === 'EXPIRED') && normalizeId(data.message)
      ? { code: normalizeId(data.code), message: normalizeId(data.message) }
      : null

  return {
    sessionId,
    status,
    stage,
    branchId: normalizeId(data.branch_id ?? data.branchId),
    floorId: normalizeId(data.floor_id ?? data.floorId),
    zoneId: normalizeId(data.zone_id ?? data.zoneId),
    durationMs: normalizeNumber(data.duration_ms ?? data.durationMs, { min: 0 }),
    processedFrames: normalizeNumber(data.processed_frames ?? data.processedFrames, { min: 0 }),
    totalFrames: normalizeNumber(data.total_frames ?? data.totalFrames, { min: 1 }),
    processedUntilMs: normalizeNumber(data.processed_until_ms ?? data.processedUntilMs, { min: 0 }),
    progress: normalizeNumber(data.progress, { min: 0 }),
    message: normalizeId(data.message),
    plateQueueTotal: normalizeNumber(data.queue_total ?? data.plate_queue_total ?? data.plateQueueTotal, { min: 0 }),
    plateQueueConsumed: normalizeNumber(data.queue_consumed ?? data.plate_queue_consumed ?? data.plateQueueConsumed, { min: 0 }),
    mediaUrl,
    timelineUrl,
    resultRows,
    error: errorObj,
  }
}

/* ───────────── NDJSON 디코더 및 이벤트 파서 (진행 표시용 유지) ───────────── */

export function createLiveNdjsonDecoder(onLine) {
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

export function parseLiveEventLine(line) {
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
      source: typeof raw.source === 'string' ? raw.source.trim() : null,
      type: raw.type.trim(),
      video_time_ms: raw.video_time_ms ?? null,
      data: raw.data ?? {},
    },
  }
}

/* ───────────── Spring 세션 API ───────────── */

/**
 * POST /api/admin/wook-live-analysis/v1/sessions
 * multipart: plateVideo, parkingVideo, zoneId
 */
export async function createLiveAnalysisSession(
  { plateVideo, parkingVideo, zoneId },
  { signal, fetchImpl = fetch } = {},
) {
  if (!plateVideo || !parkingVideo) {
    throw new WookLiveAnalysisApiError('번호판 영상과 주차 영상을 모두 선택해 주세요.', {
      code: 'INVALID_INPUT',
    })
  }
  if (zoneId == null || String(zoneId).trim() === '') {
    throw new WookLiveAnalysisApiError('주차 구역을 선택해 주세요.', {
      code: 'INVALID_INPUT',
    })
  }

  const form = new FormData()
  form.append('plateVideo', plateVideo)
  form.append('parkingVideo', parkingVideo)
  form.append('zoneId', String(zoneId))

  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions`
  const response = await fetchImpl(wookLiveApiUrl('/sessions'), {
    method: 'POST',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    redirect: 'error',
    body: form,
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createLiveHttpError(response.status, data, path, { context: 'create' })
  }
  if (!isObject(data) || typeof data.session_id !== 'string' || !data.session_id.trim()) {
    throw new WookLiveAnalysisApiError('세션 생성 응답에 session_id가 없습니다.', {
      status: response.status,
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  return {
    sessionId: data.session_id.trim(),
    status: normalizeLiveSessionStatus(data.status) ?? 'ACCEPTED',
    httpStatus: response.status,
  }
}

/**
 * GET /api/admin/wook-live-analysis/v1/sessions/latest?branchId=...
 * 현재 관리자·지점의 최근 세션 반환. 없으면 204(null 반환).
 */
export async function getLatestLiveAnalysisSession(
  branchId,
  { signal, fetchImpl = fetch, originOverride = null } = {},
) {
  if (branchId == null || String(branchId).trim() === '') {
    throw new WookLiveAnalysisApiError('지점 ID가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions/latest`
  const url = `${wookLiveApiUrl('/sessions/latest')}?branchId=${encodeURIComponent(String(branchId).trim())}`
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
    throw createLiveHttpError(response.status, data, path, { context: 'latest' })
  }
  return normalizeLiveAnalysisSession(data, { originOverride })
}

/**
 * GET /api/admin/wook-live-analysis/v1/sessions/{sessionId}
 * 진행 정보, 완료 시 media_url/timeline_url/duration_ms, result_rows·저장 상태 조회.
 */
export async function getLiveAnalysisSession(
  sessionId,
  { signal, fetchImpl = fetch, originOverride = null } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookLiveAnalysisApiError('조회할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedId = encodeURIComponent(String(sessionId).trim())
  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedId}`
  const response = await fetchImpl(wookLiveApiUrl(`/sessions/${encodedId}`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createLiveHttpError(response.status, data, path, { context: 'session' })
  }
  return normalizeLiveAnalysisSession(data, { originOverride })
}

/**
 * GET /api/admin/wook-live-analysis/v1/sessions/{sessionId}/timeline
 * COMPLETED 후 전체 재생 및 앞뒤 탐색용 불변 타임라인 메타데이터 조회.
 */
export async function getLiveAnalysisTimeline(
  sessionId,
  { timelineUrl = null, signal, fetchImpl = fetch } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookLiveAnalysisApiError('타임라인을 조회할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedId = encodeURIComponent(String(sessionId).trim())
  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedId}/timeline`
  const resolvedUrl = resolveLiveAnalysisUrl(timelineUrl) ?? wookLiveApiUrl(`/sessions/${encodedId}/timeline`)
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
    throw createLiveHttpError(response.status, data, path, { context: 'timeline' })
  }
  if (!isObject(data)) {
    throw new WookLiveAnalysisApiError('타임라인 응답이 JSON 객체가 아닙니다.', {
      status: response.status,
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  const responseSid = normalizeId(data.session_id ?? data.sessionId)
  if (responseSid && responseSid !== String(sessionId).trim()) {
    throw new WookLiveAnalysisApiError('타임라인 응답의 session_id가 일치하지 않습니다.', {
      status: response.status,
      code: 'SESSION_MISMATCH',
      data,
    })
  }
  return data
}

/**
 * POST /api/admin/wook-live-analysis/v1/sessions/{sessionId}/vehicles/{analysisVehicleId}/save
 * 요청 본문: { request_id, expected_version, plate_number, seat_id, entry_time }
 * 응답: { session_id, analysis_vehicle_id, version, record }
 */
export async function saveLiveAnalysisVehicle(
  sessionId,
  analysisVehicleId,
  { requestId, expectedVersion, plateNumber, seatId, entryTime },
  { signal, fetchImpl = fetch } = {},
) {
  if (!sessionId || !String(sessionId).trim() || !analysisVehicleId || !String(analysisVehicleId).trim()) {
    throw new WookLiveAnalysisApiError('저장할 세션 또는 차량 ID가 없습니다.', { code: 'INVALID_INPUT' })
  }
  if (!requestId || !String(requestId).trim()) {
    throw new WookLiveAnalysisApiError('저장 요청 ID(request_id)가 없습니다.', { code: 'INVALID_INPUT' })
  }
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new WookLiveAnalysisApiError('차량 버전(expected_version) 정보가 올바르지 않습니다.', { code: 'INVALID_INPUT' })
  }
  const trimmedPlate = String(plateNumber ?? '').trim()
  if (!trimmedPlate) {
    throw new WookLiveAnalysisApiError('번호판을 입력해 주세요.', { code: 'INVALID_INPUT' })
  }
  const parsedSeatId = Number(seatId)
  if (seatId == null || String(seatId).trim() === '' || !Number.isSafeInteger(parsedSeatId) || parsedSeatId <= 0) {
    throw new WookLiveAnalysisApiError('주차면을 선택해 주세요.', { code: 'INVALID_INPUT' })
  }
  const trimmedEntryTime = String(entryTime ?? '').trim()
  if (!trimmedEntryTime) {
    throw new WookLiveAnalysisApiError('입차 시각을 입력해 주세요.', { code: 'INVALID_INPUT' })
  }

  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const encodedVehicle = encodeURIComponent(String(analysisVehicleId).trim())
  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedSession}/vehicles/${encodedVehicle}/save`

  const response = await fetchImpl(
    wookLiveApiUrl(`/sessions/${encodedSession}/vehicles/${encodedVehicle}/save`),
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
        plate_number: trimmedPlate,
        seat_id: parsedSeatId,
        entry_time: trimmedEntryTime,
      }),
      signal,
    },
  )
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createLiveHttpError(response.status, data, path, { context: 'save' })
  }
  if (!isObject(data)) {
    throw new WookLiveAnalysisApiError('저장 응답이 JSON 객체가 아닙니다.', {
      status: response.status,
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  const record = normalizeParkingRecordDto(data.record)
  if (!record) {
    throw new WookLiveAnalysisApiError('저장 응답에서 주차 기록(record)을 확인할 수 없습니다.', {
      status: response.status,
      code: 'SAVE_NOT_CONFIRMED',
      data,
    })
  }
  return {
    sessionId: normalizeId(data.session_id ?? data.sessionId) ?? String(sessionId).trim(),
    analysisVehicleId: normalizeId(data.analysis_vehicle_id ?? data.analysisVehicleId) ?? String(analysisVehicleId).trim(),
    version: Number.isSafeInteger(data.version) ? data.version : expectedVersion,
    record,
  }
}

/**
 * GET /api/admin/wook-live-analysis/v1/sessions/{sessionId}/events?after_seq=0
 * 진행 표시용 NDJSON 스트림 구독 (선택적).
 */
export async function streamLiveAnalysisEvents(
  sessionId,
  { afterSeq = 0, signal, onEvent, fetchImpl = fetch } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookLiveAnalysisApiError('구독할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedId = encodeURIComponent(String(sessionId).trim())
  const safeAfterSeq = Number.isSafeInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0
  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedId}/events`
  const url = `${wookLiveApiUrl(`/sessions/${encodedId}/events`)}?after_seq=${safeAfterSeq}`

  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: NDJSON_CONTENT_TYPE },
    credentials: 'include',
    redirect: 'error',
    signal,
  })

  if (!response.ok) {
    throw createLiveHttpError(response.status, await readResponseBody(response), path, { context: 'events' })
  }

  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (contentType !== NDJSON_CONTENT_TYPE || !response.body?.getReader) {
    void response.body?.cancel?.().catch(() => {})
    throw new WookLiveAnalysisApiError(
      `실시간 이벤트 응답이 NDJSON 형식이 아닙니다 (content-type: ${contentType ?? '없음'}).`,
      { status: response.status, code: 'NOT_NDJSON' },
    )
  }

  let parseFailure = null
  let terminalReceived = false
  let stoppedByConsumer = false

  const decoder = createLiveNdjsonDecoder((line) => {
    const parsed = parseLiveEventLine(line)
    if (!parsed.ok) {
      parseFailure = new WookLiveAnalysisApiError(
        `이벤트 스트림 파싱에 실패했습니다 (${parsed.reason}).`,
        { code: 'STREAM_PARSE_ERROR' },
      )
      return true
    }
    const { event } = parsed
    if (event.type === 'complete' || (event.type === 'error' && event.data?.fatal !== false)) {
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
        throw new WookLiveAnalysisApiError(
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
  if (!terminalReceived && !stoppedByConsumer) {
    throw new WookLiveAnalysisApiError('분석 완료 전에 이벤트 스트림이 종료되었습니다.', {
      code: 'STREAM_CLOSED_EARLY',
    })
  }
  return { completed: terminalReceived, stopped: stoppedByConsumer }
}

/**
 * POST /api/admin/wook-live-analysis/v1/sessions/{sessionId}/cancel
 * 명시적 ‘분석 중지’ 요청에서만 호출합니다.
 */
export async function cancelLiveAnalysisSession(
  sessionId,
  { signal, keepalive = false, fetchImpl = fetch } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookLiveAnalysisApiError('취소할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedId = encodeURIComponent(String(sessionId).trim())
  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedId}/cancel`
  const response = await fetchImpl(wookLiveApiUrl(`/sessions/${encodedId}/cancel`), {
    method: 'POST',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    redirect: 'error',
    keepalive,
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createLiveHttpError(response.status, data, path, { context: 'cancel' })
  }
  return isObject(data) ? data : { session_id: String(sessionId), status: 'CANCELED' }
}

/* ───────────── 분석 영상 MP4 생성 · 상태 조회 · 다운로드 API ───────────── */

const VALID_EXPORT_STATUSES = new Set(['QUEUED', 'RENDERING', 'READY', 'FAILED', 'EXPIRED'])

function isOriginalMediaPath(url) {
  if (typeof url !== 'string') return false
  return /\/sessions\/[^/?#]+\/media(?:\/[^/?#]+)?(?:[?#]|$)/i.test(url)
}

export function normalizeLiveAnalysisExportStatus(raw) {
  if (typeof raw !== 'string') return null
  const upper = raw.trim().toUpperCase()
  return VALID_EXPORT_STATUSES.has(upper) ? upper : null
}

export function resolveLiveExportDownloadUrl(sessionId, exportId, rawDownloadUrl = null, originOverride = null) {
  const resolved = resolveLiveAnalysisUrl(rawDownloadUrl, originOverride)
  // 원본 영상 URL(/media, /media/parking)은 분석 영상 다운로드 URL로 절대 사용하지 않습니다.
  if (resolved && !isOriginalMediaPath(resolved)) return resolved
  if (!sessionId || !exportId) return null
  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const encodedExport = encodeURIComponent(String(exportId).trim())
  const fallbackPath = `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedSession}/exports/${encodedExport}/download`
  return resolveLiveAnalysisUrl(fallbackPath, originOverride)
}

export function normalizeLiveAnalysisExport(data, sessionId, { originOverride = null, fallbackExportId = null } = {}) {
  if (!isObject(data)) {
    throw new WookLiveAnalysisApiError('분석 영상 생성 응답이 JSON 객체가 아닙니다.', {
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  const exportId = normalizeId(data.export_id ?? data.exportId) ?? normalizeId(fallbackExportId)
  if (!exportId) {
    throw new WookLiveAnalysisApiError('분석 영상 생성 응답에 export_id가 없습니다.', {
      code: 'INVALID_RESPONSE',
      data,
    })
  }
  const status = normalizeLiveAnalysisExportStatus(data.status)
  if (!status) {
    throw new WookLiveAnalysisApiError(`지원하지 않는 분석 영상 생성 상태입니다: ${String(data.status ?? '없음')}`, {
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
    ? resolveLiveExportDownloadUrl(sessionId, exportId, rawDownloadUrl, originOverride)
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
 * POST /api/admin/wook-live-analysis/v1/sessions/{sessionId}/exports
 * 응답 202: { export_id, status }
 */
export async function createLiveAnalysisExport(
  sessionId,
  { signal, fetchImpl = fetch, originOverride = null } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookLiveAnalysisApiError('분석 영상을 생성할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedSession}/exports`
  const response = await fetchImpl(wookLiveApiUrl(`/sessions/${encodedSession}/exports`), {
    method: 'POST',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createLiveHttpError(response.status, data, path, { context: 'export' })
  }
  return {
    ...normalizeLiveAnalysisExport(data, sessionId, { originOverride }),
    httpStatus: response.status,
  }
}

/**
 * GET /api/admin/wook-live-analysis/v1/sessions/{sessionId}/exports/{exportId}
 * 응답: { export_id, status, progress, download_url, error }
 */
export async function getLiveAnalysisExport(
  sessionId,
  exportId,
  { signal, fetchImpl = fetch, originOverride = null } = {},
) {
  if (!sessionId || !String(sessionId).trim() || !exportId || !String(exportId).trim()) {
    throw new WookLiveAnalysisApiError('조회할 세션 또는 생성 작업 ID가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const encodedExport = encodeURIComponent(String(exportId).trim())
  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedSession}/exports/${encodedExport}`
  const response = await fetchImpl(wookLiveApiUrl(`/sessions/${encodedSession}/exports/${encodedExport}`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createLiveHttpError(response.status, data, path, { context: 'export' })
  }
  return normalizeLiveAnalysisExport(data, sessionId, { originOverride, fallbackExportId: exportId })
}

/**
 * GET /api/admin/wook-live-analysis/v1/sessions/{sessionId}/exports/{exportId}/download
 * 서버가 렌더링한 완성 MP4 바이너리를 받아 Blob으로 반환합니다.
 */
export async function downloadLiveAnalysisExportMp4(
  sessionId,
  exportId,
  { downloadUrl = null, signal, fetchImpl = fetch } = {},
) {
  const url = resolveLiveExportDownloadUrl(sessionId, exportId, downloadUrl)
  if (!url) {
    throw new WookLiveAnalysisApiError('다운로드할 분석 영상 주소가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedSession = encodeURIComponent(String(sessionId).trim())
  const encodedExport = encodeURIComponent(String(exportId).trim())
  const path = `${WOOK_LIVE_API_BASE_PATH}/sessions/${encodedSession}/exports/${encodedExport}/download`

  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'video/mp4, application/octet-stream' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (!response.ok) {
    throw createLiveHttpError(response.status, await readResponseBody(response), path, { context: 'export' })
  }
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
  if (contentType === 'application/json' || contentType === 'text/html') {
    throw new WookLiveAnalysisApiError(
      `분석 영상 MP4 대신 잘못된 응답 형식(${contentType})을 받았습니다.`,
      { status: response.status, code: 'INVALID_MEDIA_RESPONSE' },
    )
  }
  const blob = await response.blob()
  if (!blob || blob.size === 0) {
    throw new WookLiveAnalysisApiError('다운로드된 분석 영상 파일이 비어 있습니다.', {
      status: response.status,
      code: 'EMPTY_MEDIA_RESPONSE',
    })
  }
  return {
    blob,
    filename: `live-entry-analysis-${String(sessionId).trim()}.mp4`,
  }
}
