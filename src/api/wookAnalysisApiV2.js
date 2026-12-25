// 분석하기 V2 API (Spring /api/admin/wook-analysis/v2).
// 브라우저는 Spring만 호출합니다. Python 직접 호출·번호판 임의 재매칭은 하지 않습니다.
// Node 테스트에서 import할 수 있도록 axios client.js 대신 fetch/XHR만 사용합니다.

export const V2_BASE_PATH = '/api/admin/wook-analysis/v2'
export const PARKING_ENGINES = ['geometry', 'slot']
export const EXECUTIONS = ['parallel', 'sequential']
const NDJSON = 'application/x-ndjson'

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function apiBase() {
  return (import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')
}

export function v2Url(path = '') {
  return `${apiBase()}${V2_BASE_PATH}${path}`
}

/** API 오류. permanent=true면 재연결해도 소용없는 오류입니다. */
export class AnalysisApiError extends Error {
  constructor(message, { status = null, code = 'ERROR', permanent = false, data = null } = {}) {
    super(message)
    this.name = 'AnalysisApiError'
    this.status = status
    this.code = code
    this.permanent = permanent
    this.data = data
  }
}

function toLogin() {
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') window.location.replace('/login')
}

function serverMessage(data) {
  if (typeof data === 'string' && data.trim()) return data.trim().slice(0, 300)
  if (!isObject(data)) return ''
  if (typeof data.message === 'string' && data.message.trim()) return data.message
  if (typeof data.detail === 'string' && data.detail.trim()) return data.detail
  if (data.detail != null) return JSON.stringify(data.detail)
  return ''
}

function serverErrorCode(data) {
  if (!isObject(data)) return ''
  if (typeof data.code === 'string' && data.code.trim()) return data.code.trim().toUpperCase()
  if (typeof data.error === 'string' && data.error.trim()) return data.error.trim().toUpperCase()
  return ''
}

function isMissingEndpointMessage(message) {
  return /no static resource|no endpoint|no handler found|not supported/i.test(message)
}

/**
 * Spring ApiErrorResponse({ status, error, message, path })와 공통 오류 계약을 해석합니다.
 * - 세션 소멸(404 / ANALYSIS_SESSION_NOT_FOUND)과 경로 미구현(404/405/501)을 구별합니다.
 * - 409 EVENT_HISTORY_TRUNCATED / 실행 중 중복 시작 / 저장 충돌을 구별합니다.
 * - 422 저장 조건 미충족을 구별합니다.
 */
export function httpError(status, data, path, { context = 'general' } = {}) {
  const msg = serverMessage(data)
  const errCode = serverErrorCode(data)

  if (status === 401) {
    toLogin()
    return new AnalysisApiError('로그인이 만료되었습니다. 다시 로그인해 주세요.', {
      status, code: 'UNAUTHORIZED', permanent: true, data,
    })
  }

  if (status === 404) {
    const explicitMissing = errCode === 'ANALYSIS_SESSION_NOT_FOUND' || /ANALYSIS_SESSION_NOT_FOUND/.test(msg)
    const sessionPath = /\/sessions\/[^/?]+(\/events|\/records|\/vehicles\/[^/?]+\/save)?$/i.test(path)
    const isLatestOrSaveUnimplemented = ['latest', 'save', 'records', 'cancel'].includes(context) && !explicitMissing && (!errCode || isMissingEndpointMessage(msg))
    if (explicitMissing || (sessionPath && !isMissingEndpointMessage(msg) && !isLatestOrSaveUnimplemented)) {
      return new AnalysisApiError(
        msg || '임시 분석 세션이 만료되었거나 서버 재시작으로 사라졌습니다.',
        { status, code: 'ANALYSIS_SESSION_NOT_FOUND', permanent: true, data },
      )
    }
    return new AnalysisApiError(
      `Spring V2 API 경로가 아직 구현되지 않았습니다: ${path} (HTTP 404)${msg ? ` · ${msg}` : ''}`,
      { status, code: 'ENDPOINT_NOT_IMPLEMENTED', permanent: true, data },
    )
  }

  if (status === 405 || status === 501) {
    return new AnalysisApiError(
      `Spring V2 API 경로가 아직 구현되지 않았습니다: ${path} (HTTP ${status})${msg ? ` · ${msg}` : ''}`,
      { status, code: 'ENDPOINT_NOT_IMPLEMENTED', permanent: true, data },
    )
  }

  if (status === 409) {
    if (errCode === 'EVENT_HISTORY_TRUNCATED' || /EVENT_HISTORY_TRUNCATED/.test(msg)) {
      return new AnalysisApiError(
        msg || '이벤트 재생 구간이 소실되었습니다. 최신 상태를 다시 동기화합니다.',
        { status, code: 'EVENT_HISTORY_TRUNCATED', permanent: false, data },
      )
    }
    if (context === 'create') {
      return new AnalysisApiError(
        msg || '이미 진행 중인 분석 세션이 있습니다.',
        { status, code: 'SESSION_CONFLICT', permanent: true, data },
      )
    }
    if (context === 'save') {
      return new AnalysisApiError(
        msg || '차량 상태가 변경되었거나 주차면 충돌이 발생했습니다. 최신 상태를 다시 불러옵니다.',
        { status, code: 'SAVE_CONFLICT', permanent: true, data },
      )
    }
    return new AnalysisApiError(msg || '요청이 현재 상태와 충돌합니다 (HTTP 409).', {
      status, code: 'CONFLICT', permanent: true, data,
    })
  }

  if (status === 422) {
    return new AnalysisApiError(
      msg || '저장 조건을 충족하지 않습니다.',
      { status, code: 'UNPROCESSABLE', permanent: true, data },
    )
  }

  return new AnalysisApiError(msg || `서버가 HTTP ${status} 오류를 반환했습니다.`, {
    status, code: 'HTTP', permanent: status < 500, data,
  })
}

export function describeApiError(error) {
  if (!error) return ''
  if (error instanceof AnalysisApiError) return error.message
  if (error instanceof TypeError) return '서버에 연결할 수 없습니다. Spring 서버 상태를 확인해 주세요.'
  return error.message || '알 수 없는 오류가 발생했습니다.'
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

/* ───────────── NDJSON ───────────── */

/**
 * UTF-8 바이트 조각을 받아 줄 단위로 onLine을 호출합니다.
 * - 끊긴 멀티바이트 문자와 미완성 JSON 줄은 다음 조각까지 버퍼에 보관합니다.
 * - 한 조각에 여러 줄이 있으면 각각 처리합니다.
 * - onLine이 true를 반환하면 처리를 멈추고 push/end가 true를 반환합니다.
 */
export function createNdjsonDecoder(onLine) {
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let stopped = false

  function drain() {
    let start = 0
    let end = buffer.indexOf('\n', start)
    while (end !== -1) {
      const line = buffer.slice(start, end).replace(/\r$/, '')
      start = end + 1
      if (line.trim() && onLine(line) === true) {
        stopped = true
        break
      }
      end = buffer.indexOf('\n', start)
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
      const rest = buffer.trim()
      buffer = ''
      if (rest && onLine(rest) === true) stopped = true
      return stopped
    },
    get pending() {
      return buffer
    },
  }
}

/** V2 공통 이벤트 한 줄을 파싱·형식 검사합니다. */
export function parseV2Line(line) {
  let event
  try {
    event = JSON.parse(line)
  } catch {
    return { ok: false, reason: 'JSON 파싱 실패', line }
  }
  if (!isObject(event)) return { ok: false, reason: '객체가 아님', line }
  if (typeof event.session_id !== 'string' || !event.session_id.trim()) return { ok: false, reason: 'session_id 없음', line }
  if (!Number.isSafeInteger(event.event_seq) || event.event_seq < 1) return { ok: false, reason: 'event_seq 오류', line }
  if (typeof event.type !== 'string' || !event.type) return { ok: false, reason: 'type 없음', line }
  if (event.data != null && !isObject(event.data)) return { ok: false, reason: 'data 형식 오류', line }
  return { ok: true, event: { ...event, data: event.data ?? {} } }
}

async function pumpNdjson(body, signal, onLine) {
  const reader = body.getReader()
  const decoder = createNdjsonDecoder(onLine)
  try {
    while (true) {
      let chunk
      try {
        chunk = await reader.read()
      } catch (error) {
        signal?.throwIfAborted()
        throw new AnalysisApiError(`스트림 연결이 끊겼습니다. ${error?.message ?? ''}`.trim(), { code: 'STREAM_CLOSED' })
      }
      signal?.throwIfAborted()
      if (chunk.done) return decoder.end()
      if (decoder.push(chunk.value)) return true
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock?.()
  }
}

function assertNdjson(response, path) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (type !== NDJSON || !response.body?.getReader) {
    void response.body?.cancel?.().catch(() => {})
    throw new AnalysisApiError(`${path} 응답이 NDJSON이 아닙니다 (content-type: ${type ?? '없음'}).`, {
      code: 'NOT_NDJSON', permanent: true,
    })
  }
}

/* ───────────── V2 세션 API ───────────── */

/**
 * POST /sessions (multipart). 기본값은 execution='parallel', persist=false 입니다.
 * 선택 필드: vehicleRetentionSec(1.2~3.0), plateFrameStep(1~30), plateLostFrames(1~120), plateMaxOcrRuns(1~60)
 * 빈 값/미입력 필드는 생략해 서버 기본값을 사용합니다.
 * 응답: 202 {"session_id":"...","status":"ACCEPTED","server_instance_id":"...","analysisOptions":{...}}
 */
export function createAnalysisSession(options, { signal, onUploadProgress, onUploaded } = {}) {
  const {
    plateVideo,
    parkingVideo,
    zoneId,
    parkingEngine = 'geometry',
    execution = 'parallel',
    persist = false,
    vehicleRetentionSec,
    plateFrameStep,
    plateLostFrames,
    plateMaxOcrRuns,
  } = options
  if (!plateVideo || !parkingVideo) return Promise.reject(new AnalysisApiError('번호판 영상과 주차 영상을 모두 선택해 주세요.', { permanent: true }))
  if (zoneId == null || zoneId === '') return Promise.reject(new AnalysisApiError('주차 구역을 선택해 주세요.', { permanent: true }))
  if (!PARKING_ENGINES.includes(parkingEngine)) return Promise.reject(new AnalysisApiError(`parkingEngine 값 오류: ${parkingEngine}`, { permanent: true }))
  if (!EXECUTIONS.includes(execution)) return Promise.reject(new AnalysisApiError(`execution 값 오류: ${execution}`, { permanent: true }))
  if (typeof persist !== 'boolean') return Promise.reject(new AnalysisApiError('persist는 true/false여야 합니다.', { permanent: true }))

  const form = new FormData()
  form.append('plateVideo', plateVideo)
  form.append('parkingVideo', parkingVideo)
  form.append('zoneId', String(zoneId))
  form.append('parkingEngine', parkingEngine)
  form.append('execution', execution)
  form.append('persist', String(persist))

  const hasValue = (val) => val !== undefined && val !== null && String(val).trim() !== ''

  if (hasValue(vehicleRetentionSec)) {
    const parsed = Number(vehicleRetentionSec)
    if (!Number.isFinite(parsed) || parsed < 1.2 || parsed > 3.0) {
      return Promise.reject(new AnalysisApiError('차량 객체 유지 시간은 1.2초 이상 3.0초 이하로 입력해 주세요.', { permanent: true }))
    }
    form.append('vehicleRetentionSec', String(parsed))
  }

  const intSpecs = [
    ['plateFrameStep', plateFrameStep, 1, 30, '번호판 분석 프레임 간격'],
    ['plateLostFrames', plateLostFrames, 1, 120, '번호판 추적 유실 허용 프레임'],
    ['plateMaxOcrRuns', plateMaxOcrRuns, 1, 60, '차량당 최대 OCR 시도 횟수'],
  ]
  for (const [key, raw, min, max, fieldLabel] of intSpecs) {
    if (!hasValue(raw)) continue
    const parsed = Number(raw)
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      return Promise.reject(new AnalysisApiError(`${fieldLabel}은(는) ${min}~${max} 사이의 정수로 입력해 주세요.`, { permanent: true }))
    }
    form.append(key, String(parsed))
  }

  const path = `${V2_BASE_PATH}/sessions`
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    xhr.open('POST', v2Url('/sessions'))
    xhr.withCredentials = true
    xhr.setRequestHeader('Accept', 'application/json')
    xhr.upload.onprogress = (event) => onUploadProgress?.(event.loaded, event.lengthComputable ? event.total : null)
    xhr.upload.onload = () => onUploaded?.()
    xhr.onload = () => {
      signal?.removeEventListener('abort', abort)
      let data = xhr.responseText
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        // 일반 텍스트 오류 응답
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(httpError(xhr.status, data, path, { context: 'create' }))
        return
      }
      if (!isObject(data) || typeof data.session_id !== 'string' || !data.session_id.trim()) {
        reject(new AnalysisApiError('세션 접수 응답에 session_id가 없습니다.', {
          status: xhr.status, code: 'INVALID_RESPONSE', permanent: true, data,
        }))
        return
      }
      resolve({
        sessionId: data.session_id,
        status: data.status ?? null,
        serverInstanceId: typeof data.server_instance_id === 'string' && data.server_instance_id.trim()
          ? data.server_instance_id.trim()
          : null,
        analysisOptions: isObject(data.analysisOptions) ? data.analysisOptions : null,
        httpStatus: xhr.status,
      })
    }
    xhr.onerror = () => {
      signal?.removeEventListener('abort', abort)
      reject(new AnalysisApiError('영상 업로드 중 서버 연결이 끊겼습니다. Spring 서버 상태를 확인해 주세요.', { code: 'UPLOAD_NETWORK' }))
    }
    xhr.onabort = () => reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    signal?.addEventListener('abort', abort, { once: true })
    xhr.send(form)
  })
}

/**
 * GET /sessions/latest?branchId={branchId}
 * 200: 현재/최근 세션 스냅샷, 204: 결과 없음(null 반환)
 */
export async function getLatestAnalysisSession(branchId, { signal, fetchImpl = fetch } = {}) {
  if (branchId == null || branchId === '') {
    throw new AnalysisApiError('지점 ID가 없습니다.', { code: 'INVALID_REQUEST', permanent: true })
  }
  const path = `${V2_BASE_PATH}/sessions/latest`
  const response = await fetchImpl(`${v2Url('/sessions/latest')}?branchId=${encodeURIComponent(String(branchId))}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 204) return null
  const data = await readBody(response)
  if (!response.ok) throw httpError(response.status, data, path, { context: 'latest' })
  if (!isObject(data)) {
    throw new AnalysisApiError(`${path} 응답이 JSON 객체가 아닙니다.`, {
      status: response.status, code: 'INVALID_RESPONSE', permanent: true,
    })
  }
  return data
}

/** GET /sessions/{id}: 현재 상태와 누적 결과 스냅샷 */
export async function getAnalysisSession(sessionId, { signal, fetchImpl = fetch } = {}) {
  const path = `${V2_BASE_PATH}/sessions/${encodeURIComponent(sessionId)}`
  const response = await fetchImpl(v2Url(`/sessions/${encodeURIComponent(sessionId)}`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  const data = await readBody(response)
  if (!response.ok) throw httpError(response.status, data, path, { context: 'session' })
  if (!isObject(data)) {
    throw new AnalysisApiError(`${path} 응답이 JSON 객체가 아닙니다.`, {
      status: response.status, code: 'INVALID_RESPONSE', permanent: true,
    })
  }
  return data
}

/** GET /sessions/{id}/records: DB에 커밋된 이력만 조회합니다. */
export async function getAnalysisRecords(sessionId, { signal, fetchImpl = fetch } = {}) {
  const path = `${V2_BASE_PATH}/sessions/${encodeURIComponent(sessionId)}/records`
  const response = await fetchImpl(v2Url(`/sessions/${encodeURIComponent(sessionId)}/records`), {
    method: 'GET', headers: { Accept: 'application/json' }, credentials: 'include', cache: 'no-store', redirect: 'error', signal,
  })
  const data = await readBody(response)
  if (!response.ok) throw httpError(response.status, data, path, { context: 'records' })
  const records = Array.isArray(data) ? data : data?.records
  if (!Array.isArray(records)) {
    throw new AnalysisApiError(`${path} 응답에 records 배열이 없습니다.`, { code: 'INVALID_RESPONSE', permanent: true, data })
  }
  return records
}

/** POST /sessions/{id}/cancel: 스트림 종료와 별개로 Spring 분석 취소를 요청합니다. */
export async function cancelAnalysisSession(sessionId, { signal, fetchImpl = fetch } = {}) {
  const path = `${V2_BASE_PATH}/sessions/${encodeURIComponent(sessionId)}/cancel`
  const response = await fetchImpl(v2Url(`/sessions/${encodeURIComponent(sessionId)}/cancel`), {
    method: 'POST', headers: { Accept: 'application/json' }, credentials: 'include', redirect: 'error', signal,
  })
  const data = await readBody(response)
  if (!response.ok) throw httpError(response.status, data, path, { context: 'cancel' })
  return assertCanceledSession(data, sessionId)
}

export function assertCanceledSession(data, sessionId) {
  // 완료와 중지 요청이 경합하면 Spring은 기존 종료 상태와 canceled=false를 반환합니다.
  const alreadyFinished = ['COMPLETED', 'PARTIAL', 'FAILED'].includes(String(data?.status ?? '').toUpperCase())
    && (data?.canceled === false || data?.cancelled === false)
  if (isObject(data) && alreadyFinished && data.session_id === sessionId) return data
  const terminal = ['CANCELED', 'CANCELLED'].includes(String(data?.status ?? '').toUpperCase())
  const confirmed = data?.canceled === true || data?.cancelled === true || terminal
  if (!isObject(data) || !confirmed || data.canceled === false || data.cancelled === false
      || (data.status != null && !terminal)
      || (data.session_id != null && data.session_id !== sessionId)) {
    throw new AnalysisApiError(data?.message || '서버 응답에서 분석 취소를 확인하지 못했습니다.', { code: 'CANCEL_NOT_CONFIRMED', permanent: true, data })
  }
  return data
}

/** 커밋이 확인된 저장 응답만 성공으로 표시합니다. DI 스토어에서도 같은 검증을 사용합니다. */
export function assertCommittedSave(data, { sessionId, analysisVehicleId, expectedVersion } = {}) {
  const status = data?.save_status
  const hasId = (value) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
    || (typeof value === 'string' && value.trim().length > 0)
  const committed = status === 'LOG_ONLY'
    ? hasId(data.analysis_record_id) || hasId(data.record_id)
    : (status === 'SAVED' || status === 'UPDATED') && hasId(data.record_id)
  if (!isObject(data) || !committed || data.saved_version !== expectedVersion
      || (data.session_id != null && data.session_id !== sessionId)
      || (data.analysis_vehicle_id != null && String(data.analysis_vehicle_id) !== String(analysisVehicleId))) {
    throw new AnalysisApiError(data?.reason || '저장 응답에서 DB 커밋된 이력 ID와 차량 버전을 확인할 수 없습니다.', {
      code: 'SAVE_NOT_CONFIRMED', permanent: true, data,
    })
  }
  return data
}

/**
 * POST /sessions/{sessionId}/vehicles/{analysisVehicleId}/save
 * 요청 본문에는 expected_version만 전달합니다.
 */
export async function saveAnalysisVehicle(sessionId, analysisVehicleId, expectedVersion, { signal, fetchImpl = fetch } = {}) {
  if (!sessionId || !analysisVehicleId) {
    throw new AnalysisApiError('세션 ID 또는 차량 ID가 없습니다.', { code: 'INVALID_REQUEST', permanent: true })
  }
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new AnalysisApiError('저장할 차량 버전(expected_version)이 올바르지 않습니다.', { code: 'INVALID_REQUEST', permanent: true })
  }
  const encodedSession = encodeURIComponent(sessionId)
  const encodedVehicle = encodeURIComponent(String(analysisVehicleId))
  const path = `${V2_BASE_PATH}/sessions/${encodedSession}/vehicles/${encodedVehicle}/save`
  const response = await fetchImpl(v2Url(`/sessions/${encodedSession}/vehicles/${encodedVehicle}/save`), {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    credentials: 'include',
    redirect: 'error',
    body: JSON.stringify({ expected_version: expectedVersion }),
    signal,
  })
  const data = await readBody(response)
  if (!response.ok) throw httpError(response.status, data, path, { context: 'save' })
  if (!isObject(data)) {
    throw new AnalysisApiError(`${path} 응답이 JSON 객체가 아닙니다.`, {
      status: response.status, code: 'INVALID_RESPONSE', permanent: true,
    })
  }
  return assertCommittedSave(data, { sessionId, analysisVehicleId, expectedVersion })
}

/**
 * GET /sessions/{id}/events?after=N 를 한 번 구독합니다.
 * 반환: { complete: boolean }
 */
export async function subscribeSessionEvents(sessionId, { after = 0, signal, onEvent, onInvalid, fetchImpl = fetch } = {}) {
  const path = `${V2_BASE_PATH}/sessions/${encodeURIComponent(sessionId)}/events`
  const response = await fetchImpl(`${v2Url(`/sessions/${encodeURIComponent(sessionId)}/events`)}?after=${after}`, {
    method: 'GET',
    headers: { Accept: NDJSON },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (!response.ok) throw httpError(response.status, await readBody(response), path, { context: 'events' })
  assertNdjson(response, path)
  const complete = await pumpNdjson(response.body, signal, (line) => {
    const parsed = parseV2Line(line)
    if (!parsed.ok) {
      onInvalid?.(parsed)
      return false
    }
    return onEvent(parsed.event) === true
  })
  return { complete }
}

export function abortableWait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export const reconnectDelay = (attempt) => Math.min(500 * 2 ** (attempt - 1), 5000)

/**
 * complete 이벤트를 받을 때까지 구독합니다.
 * - 완료 전 끊기면 마지막 event_seq 이후부터 재연결합니다.
 * - 409 EVENT_HISTORY_TRUNCATED이면 onTruncated()로 snapshot을 재조회하고 새 last_event_seq부터 재구독합니다.
 * - 404 ANALYSIS_SESSION_NOT_FOUND 등 영구 오류는 재시도하지 않고 호출자에게 전달합니다.
 */
export async function followSession(sessionId, {
  after = 0,
  signal,
  onEvent,
  onInvalid,
  onStatus,
  onTruncated,
  maxRetries = 5,
  subscribe = subscribeSessionEvents,
  wait = abortableWait,
} = {}) {
  let last = after
  let retries = 0
  while (true) {
    let progressed = false
    let failure
    onStatus?.({ type: retries ? 'reconnecting' : 'connecting', after: last, attempt: retries })
    try {
      const result = await subscribe(sessionId, {
        after: last,
        signal,
        onInvalid,
        onEvent(event) {
          const fresh = event.session_id === sessionId && event.event_seq > last
          if (fresh) {
            last = event.event_seq
            progressed = true
          }
          onEvent(event)
          return fresh && event.type === 'complete'
        },
      })
      if (result.complete) {
        onStatus?.({ type: 'closed', after: last, attempt: retries })
        return { lastSeq: last }
      }
      failure = new AnalysisApiError('complete 이벤트 전에 스트림이 종료되었습니다.', { code: 'STREAM_ENDED' })
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof AnalysisApiError && error.code === 'EVENT_HISTORY_TRUNCATED' && onTruncated) {
        onStatus?.({ type: 'reconnecting', after: last, attempt: retries, message: '이벤트 구간 재동기화 중' })
        const resync = await onTruncated(last)
        if (resync?.finished) {
          onStatus?.({ type: 'closed', after: resync.lastSeq ?? last, attempt: retries })
          return { lastSeq: resync.lastSeq ?? last, resynced: true }
        }
        if (Number.isSafeInteger(resync?.lastSeq) && resync.lastSeq >= last) {
          last = resync.lastSeq
        }
        retries = 0
        continue
      }
      if (error instanceof AnalysisApiError && error.permanent) {
        error.lastSeq = last
        throw error
      }
      failure = error
    }
    if (progressed) retries = 0
    retries += 1
    if (retries > maxRetries) {
      const error = new AnalysisApiError(`재연결 ${maxRetries}회 실패: ${describeApiError(failure)}`, { code: 'RECONNECT_EXHAUSTED' })
      error.lastSeq = last
      throw error
    }
    onStatus?.({ type: 'disconnected', after: last, attempt: retries, message: describeApiError(failure) })
    await wait(reconnectDelay(retries), signal)
  }
}
