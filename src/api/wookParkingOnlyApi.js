// 주차하기 단독 분석 API (Spring /api/admin/wook-parking-only)
// 브라우저는 Spring만 호출하며 Python에 직접 접근하지 않습니다.

export const PARKING_ONLY_BASE_PATH = '/api/admin/wook-parking-only'
export const PARKING_ONLY_ENGINES = ['geometry', 'slot']

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isMissingEndpointMessage = (message) => /no static resource|no endpoint|no handler found|not supported/i.test(message)

function apiBase() {
  return (import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')
}

export function parkingOnlyUrl(path = '') {
  return `${apiBase()}${PARKING_ONLY_BASE_PATH}${path}`
}

function redirectToLogin() {
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.replace('/login')
  }
}

export class ParkingOnlyApiError extends Error {
  constructor(message, { status = null, code = 'ERROR', data = null } = {}) {
    super(message)
    this.name = 'ParkingOnlyApiError'
    this.status = status
    this.code = code
    this.data = data
  }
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

export function buildApiError(status, data, { context = 'general' } = {}) {
  const code = isObject(data) && typeof data.code === 'string' && data.code.trim()
    ? data.code.trim().toUpperCase()
    : 'HTTP_ERROR'
  const rawMessage = isObject(data) && typeof data.message === 'string' && data.message.trim()
    ? data.message.trim()
    : typeof data === 'string' && data.trim()
      ? data.trim().slice(0, 300)
      : ''

  if (status === 401) {
    redirectToLogin()
    return new ParkingOnlyApiError('로그인이 만료되었습니다. 다시 로그인해 주세요.', {
      status, code: 'UNAUTHORIZED', data,
    })
  }

  if (status === 405 || status === 501) {
    return new ParkingOnlyApiError(rawMessage || `주차하기 API 경로가 아직 서버에 구현되지 않았습니다 (HTTP ${status}).`, {
      status, code: 'ENDPOINT_NOT_IMPLEMENTED', data,
    })
  }

  if (status === 409 && code === 'SEAT_OCCUPIED') {
    return new ParkingOnlyApiError(rawMessage || '이미 점유된 주차면입니다.', {
      status, code, data,
    })
  }

  if (status === 409 && code === 'VEHICLE_ALREADY_PARKED') {
    return new ParkingOnlyApiError(rawMessage || '해당 번호판에 미출차 기록이 있습니다. 다른 번호판을 입력해 주세요.', {
      status, code, data,
    })
  }

  if (status === 404) {
    if (context === 'latest' && (code === 'HTTP_ERROR' || isMissingEndpointMessage(rawMessage))) {
      return new ParkingOnlyApiError(rawMessage || '최근 세션 조회(/sessions/latest) API가 서버에 아직 구현되지 않았습니다.', {
        status, code: 'ENDPOINT_NOT_IMPLEMENTED', data,
      })
    }
    return new ParkingOnlyApiError(rawMessage || '분석 세션을 찾을 수 없습니다.', {
      status, code: code === 'HTTP_ERROR' ? 'NOT_FOUND' : code, data,
    })
  }

  if (status === 400) {
    return new ParkingOnlyApiError(rawMessage || '입력 값을 확인해 주세요.', {
      status, code: code === 'HTTP_ERROR' ? 'BAD_REQUEST' : code, data,
    })
  }

  return new ParkingOnlyApiError(rawMessage || `요청 처리에 실패했습니다 (HTTP ${status}).`, {
    status, code, data,
  })
}

export function describeParkingOnlyError(error) {
  if (!error) return ''
  if (error instanceof ParkingOnlyApiError) return error.message
  if (error instanceof TypeError) return '서버에 연결할 수 없습니다.'
  return error.message || '요청 처리 중 오류가 발생했습니다.'
}

async function requestJson(path, { method = 'GET', body, signal, fetchImpl = fetch } = {}) {
  const headers = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetchImpl(parkingOnlyUrl(path), {
    method,
    headers,
    credentials: 'include',
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) throw buildApiError(response.status, data)
  return data
}

/** GET /floors?branchId=... */
export async function getParkingOnlyFloors(branchId, { signal, fetchImpl = fetch } = {}) {
  const params = new URLSearchParams({ branchId: String(branchId) })
  const data = await requestJson(`/floors?${params.toString()}`, { signal, fetchImpl })
  return Array.isArray(data) ? data : []
}

/** GET /zones?branchId=...&floorId=... */
export async function getParkingOnlyZones(branchId, floorId, { signal, fetchImpl = fetch } = {}) {
  const params = new URLSearchParams({
    branchId: String(branchId),
    floorId: String(floorId),
  })
  const data = await requestJson(`/zones?${params.toString()}`, { signal, fetchImpl })
  return Array.isArray(data) ? data : []
}

/** GET /seats?branchId=...&floorId=...&zoneId=... */
export async function getParkingOnlySeats(branchId, floorId, zoneId, { signal, fetchImpl = fetch } = {}) {
  const params = new URLSearchParams({
    branchId: String(branchId),
    floorId: String(floorId),
    zoneId: String(zoneId),
  })
  const data = await requestJson(`/seats?${params.toString()}`, { signal, fetchImpl })
  return {
    seats: Array.isArray(data?.seats) ? data.seats : [],
    occupiedSeatIds: Array.isArray(data?.occupiedSeatIds) ? data.occupiedSeatIds : [],
    occupiedRecords: Array.isArray(data?.occupiedRecords) ? data.occupiedRecords : [],
  }
}

/**
 * POST /sessions (multipart/form-data)
 * 필드: branchId, floorId, zoneId, parkingEngine, parkingVideo, vehicleRetentionSec(선택)
 * 응답: HTTP 202 {"sessionId":"...", "status":"RUNNING", "analysisOptions": {...}}
 */
export async function createParkingOnlySession(
  { branchId, floorId, zoneId, parkingEngine = 'geometry', parkingVideo, vehicleRetentionSec },
  { signal, onUploadProgress, fetchImpl } = {},
) {
  if (!branchId || !floorId || !zoneId) {
    throw new ParkingOnlyApiError('지점, 층, 주차구역을 모두 선택해 주세요.', { code: 'BAD_REQUEST' })
  }
  if (!parkingVideo) {
    throw new ParkingOnlyApiError('주차 영상을 선택해 주세요.', { code: 'BAD_REQUEST' })
  }
  if (!PARKING_ONLY_ENGINES.includes(parkingEngine)) {
    throw new ParkingOnlyApiError(`지원하지 않는 주차 판별 방식입니다: ${parkingEngine}`, { code: 'BAD_REQUEST' })
  }

  const form = new FormData()
  form.append('branchId', String(branchId))
  form.append('floorId', String(floorId))
  form.append('zoneId', String(zoneId))
  form.append('parkingEngine', parkingEngine)
  form.append('parkingVideo', parkingVideo)

  if (vehicleRetentionSec !== undefined && vehicleRetentionSec !== null && String(vehicleRetentionSec).trim() !== '') {
    const parsed = Number(vehicleRetentionSec)
    if (!Number.isFinite(parsed) || parsed < 1.2 || parsed > 3.0) {
      throw new ParkingOnlyApiError('차량 객체 유지 시간은 1.2초 이상 3.0초 이하로 입력해 주세요.', { code: 'BAD_REQUEST' })
    }
    form.append('vehicleRetentionSec', String(parsed))
  }

  // 테스트에서 fetchImpl을 주입하거나 XHR이 없는 환경이면 fetch로 전송합니다.
  if (fetchImpl || typeof XMLHttpRequest === 'undefined') {
    const fn = fetchImpl ?? fetch
    const response = await fn(parkingOnlyUrl('/sessions'), {
      method: 'POST',
      headers: { Accept: 'application/json' },
      credentials: 'include',
      body: form,
      signal,
    })
    const data = await readResponseBody(response)
    if (!response.ok) throw buildApiError(response.status, data)
    if (!isObject(data) || !data.sessionId) {
      throw new ParkingOnlyApiError('세션 응답에 sessionId가 없습니다.', { status: response.status, code: 'INVALID_RESPONSE', data })
    }
    return data
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const onAbort = () => xhr.abort()

    xhr.open('POST', parkingOnlyUrl('/sessions'))
    xhr.withCredentials = true
    xhr.setRequestHeader('Accept', 'application/json')

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onUploadProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)))
      }
    }

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort)
      let data = xhr.responseText
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        // 일반 텍스트 응답 유지
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(buildApiError(xhr.status, data))
        return
      }
      if (!isObject(data) || !data.sessionId) {
        reject(new ParkingOnlyApiError('세션 응답에 sessionId가 없습니다.', { status: xhr.status, code: 'INVALID_RESPONSE', data }))
        return
      }
      resolve(data)
    }

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort)
      reject(new ParkingOnlyApiError('영상 업로드 중 서버 연결에 실패했습니다.', { code: 'NETWORK_ERROR' }))
    }

    xhr.onabort = () => {
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }

    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    xhr.send(form)
  })
}

/**
 * GET /sessions/latest?branchId=...
 * 현재 관리자/지점의 주차하기 현재 또는 최근 세션. 있으면 200, 없으면 204(null 반환).
 */
export async function getLatestParkingOnlySession(branchId, { signal, fetchImpl = fetch } = {}) {
  if (branchId === null || branchId === undefined || String(branchId).trim() === '') {
    throw new ParkingOnlyApiError('지점 ID가 없습니다.', { code: 'BAD_REQUEST' })
  }
  const params = new URLSearchParams({ branchId: String(branchId) })
  const response = await fetchImpl(parkingOnlyUrl(`/sessions/latest?${params.toString()}`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    signal,
  })
  if (response.status === 204) return null
  const data = await readResponseBody(response)
  if (!response.ok) throw buildApiError(response.status, data, { context: 'latest' })
  if (!isObject(data)) {
    throw new ParkingOnlyApiError('최근 세션 응답이 올바른 JSON 객체가 아닙니다.', {
      status: response.status, code: 'INVALID_RESPONSE', data,
    })
  }
  return data
}

/** GET /sessions/{sessionId} */
export async function getParkingOnlySession(sessionId, { signal, fetchImpl = fetch } = {}) {
  const encoded = encodeURIComponent(String(sessionId))
  return requestJson(`/sessions/${encoded}`, { signal, fetchImpl })
}

/**
 * POST /sessions/{sessionId}/results/{analysisVehicleId}/save
 * 요청: {"plateNumber":"12가3456", "entryTime":"2026-12-24T14:30:00"}
 * 응답: ParkingRecordDto
 */
export async function saveParkingOnlyResult(
  sessionId,
  analysisVehicleId,
  { plateNumber, entryTime },
  { signal, fetchImpl = fetch } = {},
) {
  const encodedSession = encodeURIComponent(String(sessionId))
  const encodedVehicle = encodeURIComponent(String(analysisVehicleId))
  return requestJson(`/sessions/${encodedSession}/results/${encodedVehicle}/save`, {
    method: 'POST',
    body: { plateNumber, entryTime },
    signal,
    fetchImpl,
  })
}
