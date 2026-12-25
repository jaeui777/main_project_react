// 주차장·구역·주차면 관리 및 주차 현황 이력 API (Spring /api/admin/wook-parking)
// branchId는 로그인 관리자의 DB 정보로 Spring이 결정하므로 클라이언트에서 하드코딩하지 않습니다.

export const WOOK_PARKING_BASE_PATH = '/api/admin/wook-parking'
export const PARKING_CHANGED_EVENT = 'parking-changed'
export const PARKING_FLOORS_CHANGED_EVENT = 'parking-floors-changed'
export const PARKING_OCCUPANCY_CHANGED_EVENT = 'parking-occupancy-changed'

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function apiBase() {
  return (import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')
}

export function wookParkingUrl(path = '') {
  return `${apiBase()}${WOOK_PARKING_BASE_PATH}${path}`
}

function redirectToLogin() {
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.replace('/login')
  }
}

export function createParkingRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const hex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')
  return `${hex()}-${hex().slice(0, 4)}-4${hex().slice(1, 4)}-a${hex().slice(1, 4)}-${hex()}${hex().slice(0, 4)}`
}

export function emitParkingFloorsChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PARKING_FLOORS_CHANGED_EVENT))
  }
}

export function emitParkingOccupancyChanged(detail = null) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PARKING_OCCUPANCY_CHANGED_EVENT, { detail }))
    window.dispatchEvent(new Event(PARKING_CHANGED_EVENT))
  }
}

export class WookParkingApiError extends Error {
  constructor(message, { status = null, code = 'ERROR', details = null, data = null } = {}) {
    super(message)
    this.name = 'WookParkingApiError'
    this.status = status
    this.code = code
    this.details = details
    this.data = data
  }
}

async function readBody(response) {
  const text = await response.text().catch(() => '')
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function defaultStatusMessage(status) {
  if (status === 400) return '입력 값을 확인해 주세요.'
  if (status === 403) return '이 작업을 수행할 권한이 없습니다.'
  if (status === 404) return '요청한 대상 또는 API를 찾을 수 없습니다.'
  if (status === 409) return '최신 상태와 충돌했습니다. 화면을 다시 불러온 뒤 확인해 주세요.'
  if (status === 413) return '업로드 파일 크기가 허용 한도를 초과했습니다.'
  if (status === 415) return '지원하지 않는 파일 형식입니다.'
  if (status === 422) return '사진을 분석하거나 처리할 수 없습니다.'
  if (status === 502 || status === 503) return '외부 분석 서비스가 응답하지 않습니다. 잠시 후 다시 시도해 주세요.'
  return `요청 처리에 실패했습니다 (HTTP ${status}).`
}

export function buildWookParkingError(status, data) {
  const code = isObject(data) && typeof data.code === 'string' && data.code.trim()
    ? data.code.trim().toUpperCase()
    : `HTTP_${status}`
  const details = isObject(data) ? (data.details ?? null) : null
  const rawMessage = isObject(data) && typeof data.message === 'string' && data.message.trim()
    ? data.message.trim()
    : typeof data === 'string' && data.trim()
      ? data.trim().slice(0, 300)
      : ''

  if (status === 401) {
    redirectToLogin()
    return new WookParkingApiError('로그인이 만료되었습니다. 다시 로그인해 주세요.', {
      status, code: 'UNAUTHORIZED', details, data,
    })
  }

  return new WookParkingApiError(rawMessage || defaultStatusMessage(status), {
    status, code, details, data,
  })
}

export function describeWookParkingError(error) {
  if (!error) return ''
  if (error instanceof WookParkingApiError) return error.message
  if (error instanceof TypeError) return '서버에 연결할 수 없습니다.'
  return error.message || '요청 처리 중 오류가 발생했습니다.'
}

async function requestJson(path, { method = 'GET', body, signal, fetchImpl = fetch } = {}) {
  const headers = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetchImpl(wookParkingUrl(path), {
    method,
    headers,
    credentials: 'include',
    cache: 'no-store',
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  })
  const data = await readBody(response)
  if (!response.ok) throw buildWookParkingError(response.status, data)
  return data
}

/** GET /api/admin/wook-parking/floors -> { items: [...] } */
export async function getManagedFloors({ signal, fetchImpl = fetch } = {}) {
  const data = await requestJson('/floors', { signal, fetchImpl })
  return Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : []
}

/** POST /api/admin/wook-parking/floors -> 201 Floor DTO */
export async function createManagedFloor(
  { requestId, floorName, floorOrder, floorType, description },
  { signal, fetchImpl = fetch } = {},
) {
  const created = await requestJson('/floors', {
    method: 'POST',
    body: {
      requestId: requestId || createParkingRequestId(),
      floorName: String(floorName ?? '').trim(),
      floorOrder: Number(floorOrder),
      floorType,
      description: String(description ?? '').trim(),
    },
    signal,
    fetchImpl,
  })
  emitParkingFloorsChanged()
  return created
}

/** GET /api/admin/wook-parking/floors/{floorId}/zones -> { items: [...] } */
export async function getManagedZones(floorId, { signal, fetchImpl = fetch } = {}) {
  const encoded = encodeURIComponent(String(floorId))
  const data = await requestJson(`/floors/${encoded}/zones`, { signal, fetchImpl })
  return Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : []
}

/** POST /api/admin/wook-parking/floors/{floorId}/zones -> 201 Zone DTO */
export async function createManagedZone(
  floorId,
  { requestId, zoneName, description = '' },
  { signal, fetchImpl = fetch } = {},
) {
  const encoded = encodeURIComponent(String(floorId))
  return requestJson(`/floors/${encoded}/zones`, {
    method: 'POST',
    body: {
      requestId: requestId || createParkingRequestId(),
      zoneName: String(zoneName ?? '').trim(),
      description: String(description ?? '').trim(),
    },
    signal,
    fetchImpl,
  })
}

/** GET /api/admin/wook-parking/zones/{zoneId}/layout */
export async function getZoneLayout(zoneId, { signal, fetchImpl = fetch } = {}) {
  const encoded = encodeURIComponent(String(zoneId))
  const data = await requestJson(`/zones/${encoded}/layout`, { signal, fetchImpl })
  return {
    zoneId: data?.zoneId ?? zoneId,
    floorId: data?.floorId ?? null,
    revision: data?.revision ?? 0,
    referenceWidth: data?.referenceWidth ?? null,
    referenceHeight: data?.referenceHeight ?? null,
    seats: Array.isArray(data?.seats) ? data.seats : [],
  }
}

/**
 * POST /api/admin/wook-parking/zones/{zoneId}/photo-analyses
 * multipart: file, requestId, expectedRevision
 */
export async function analyzeZonePhoto(
  zoneId,
  { file, requestId, expectedRevision },
  { signal, fetchImpl = fetch } = {},
) {
  const encoded = encodeURIComponent(String(zoneId))
  const form = new FormData()
  form.append('file', file)
  form.append('requestId', requestId || createParkingRequestId())
  form.append('expectedRevision', String(expectedRevision ?? 0))

  const response = await fetchImpl(wookParkingUrl(`/zones/${encoded}/photo-analyses`), {
    method: 'POST',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    body: form,
    signal,
  })
  const data = await readBody(response)
  if (!response.ok) throw buildWookParkingError(response.status, data)
  return data
}

/**
 * PUT /api/admin/wook-parking/zones/{zoneId}/layout
 * 요청: { requestId, analysisId, expectedRevision, mappings: [{ detectedId, existingSeatId }] }
 * 임의 polygon, 차량 식별자, 점유 상태를 보내지 않습니다.
 */
export async function replaceZoneLayout(
  zoneId,
  { requestId, analysisId, expectedRevision, mappings },
  { signal, fetchImpl = fetch } = {},
) {
  const encoded = encodeURIComponent(String(zoneId))
  const cleanMappings = (mappings ?? []).map((item) => ({
    detectedId: String(item.detectedId),
    existingSeatId: item.existingSeatId == null || item.existingSeatId === ''
      ? null
      : Number(item.existingSeatId),
  }))
  const result = await requestJson(`/zones/${encoded}/layout`, {
    method: 'PUT',
    body: {
      requestId: requestId || createParkingRequestId(),
      analysisId,
      expectedRevision,
      mappings: cleanMappings,
    },
    signal,
    fetchImpl,
  })
  emitParkingOccupancyChanged({ zoneId })
  return result
}

/**
 * POST /api/admin/wook-parking/seats/{seatId}/force-exit
 * 요청: { requestId, recordId, reason } (adminId, exitTime, branchId는 서버에서 결정)
 */
export async function forceExitSeat(
  seatId,
  { requestId, recordId, reason },
  { signal, fetchImpl = fetch } = {},
) {
  const encoded = encodeURIComponent(String(seatId))
  const result = await requestJson(`/seats/${encoded}/force-exit`, {
    method: 'POST',
    body: {
      requestId: requestId || createParkingRequestId(),
      recordId: Number(recordId),
      reason: String(reason ?? '').trim(),
    },
    signal,
    fetchImpl,
  })
  emitParkingOccupancyChanged({ seatId })
  return result
}

/**
 * GET /api/admin/wook-parking/history
 */
export async function getParkingHistory(
  {
    from = '',
    to = '',
    keyword = '',
    floorId = '',
    zoneId = '',
    status = '',
    forcedOnly = false,
    page = 0,
    size = 20,
  } = {},
  { signal, fetchImpl = fetch } = {},
) {
  const safeSize = Math.min(100, Math.max(1, Number(size) || 20))
  const params = new URLSearchParams({
    from: String(from ?? ''),
    to: String(to ?? ''),
    keyword: String(keyword ?? '').trim(),
    floorId: floorId === '' || floorId == null ? '' : String(floorId),
    zoneId: zoneId === '' || zoneId == null ? '' : String(zoneId),
    status: String(status ?? ''),
    forcedOnly: String(Boolean(forcedOnly)),
    page: String(Math.max(0, Number(page) || 0)),
    size: String(safeSize),
  })
  const data = await requestJson(`/history?${params.toString()}`, { signal, fetchImpl })
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    page: Number(data?.page ?? page),
    size: Number(data?.size ?? safeSize),
    totalElements: Number(data?.totalElements ?? 0),
    totalPages: Number(data?.totalPages ?? 0),
  }
}
