/**
 * 관리자 "분석하기 > 나가기" 기능 전용 Spring API 클라이언트 및 표시 유틸.
 *
 * 계약 기본 경로: /api/admin/nagagi/v1
 * - 기존 API/client.js를 수정하거나 의존하지 않고 독립적으로 동작한다.
 * - 브라우저 시각이나 영상 재생 시각으로 요금을 계산하지 않고 서버 응답 값만 정규화한다.
 */

export const NAGAGI_API_BASE_PATH = '/api/admin/nagagi/v1'
export const NAGAGI_STATUS_POLL_INTERVAL_MS = 3000

const ACTIVE_ANALYSIS_STATUSES = new Set([
  'UPLOADING',
  'QUEUED',
  'PENDING',
  'ACCEPTED',
  'STARTED',
  'RUNNING',
  'ANALYZING',
  'PROCESSING',
  'IN_PROGRESS',
])

const COMPLETED_ANALYSIS_STATUSES = new Set(['COMPLETED', 'DONE'])
const TERMINAL_ANALYSIS_STATUSES = new Set([
  'COMPLETED',
  'DONE',
  'CANCELED',
  'CANCELLED',
  'FAILED',
  'ERROR',
])

export class NagagiApiError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'NagagiApiError'
    this.status = options.status ?? 0
    this.code = options.code ?? null
    this.details = options.details ?? null
    this.data = options.data ?? null
    this.kind = options.kind ?? 'server'
    this.unauthorized = this.kind === 'auth_expired' || this.status === 401
    this.expired = this.kind === 'session_expired' || this.status === 410
    this.network = this.kind === 'network'
  }
}

export function getNagagiApiOrigin(originOverride) {
  if (typeof originOverride === 'string') {
    return originOverride.replace(/\/+$/, '')
  }
  const configured = typeof import.meta !== 'undefined' && import.meta.env
    ? import.meta.env.VITE_API_URL
    : ''
  return String(configured ?? '').replace(/\/+$/, '')
}

export function buildNagagiApiUrl(path, originOverride) {
  const origin = getNagagiApiOrigin(originOverride)
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${origin}${NAGAGI_API_BASE_PATH}${normalizedPath}`
}

export function resolveNagagiMediaUrl(mediaUrl, sessionId, originOverride) {
  const origin = getNagagiApiOrigin(originOverride)
  const raw = typeof mediaUrl === 'string' ? mediaUrl.trim() : ''
  if (raw) {
    if (/^https?:\/\//i.test(raw)) {
      return raw
    }
    const normalized = raw.startsWith('/') ? raw : `/${raw}`
    return origin ? `${origin}${normalized}` : normalized
  }
  if (sessionId) {
    return buildNagagiApiUrl(`/sessions/${encodeURIComponent(String(sessionId))}/media`, originOverride)
  }
  return ''
}

export function createNagagiRequestId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16)
    const value = char === 'x' ? rand : (rand & 0x3) | 0x8
    return value.toString(16)
  })
}

function normalizeFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function normalizeText(value) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text === '' ? null : text
}

function normalizeUpperCode(value) {
  const text = normalizeText(value)
  return text ? text.toUpperCase() : null
}

export function normalizeNagagiAnalysisStatus(status) {
  const code = normalizeUpperCode(status)
  if (!code) return 'IDLE'
  if (code === 'CANCELLED') return 'CANCELED'
  return code
}

export function isNagagiSessionActive(status) {
  return ACTIVE_ANALYSIS_STATUSES.has(normalizeNagagiAnalysisStatus(status))
}

export function isNagagiSessionCompleted(status) {
  return COMPLETED_ANALYSIS_STATUSES.has(normalizeNagagiAnalysisStatus(status))
}

export function isNagagiSessionTerminal(status) {
  return TERMINAL_ANALYSIS_STATUSES.has(normalizeNagagiAnalysisStatus(status))
}

export function normalizeNagagiDetection(raw) {
  if (!raw || typeof raw !== 'object') return null
  const detectionId = raw.detectionId != null ? String(raw.detectionId) : null
  if (!detectionId) return null

  return {
    detectionId,
    plateNumber: normalizeText(raw.plateNumber),
    recognitionStatus: normalizeUpperCode(raw.recognitionStatus),
    videoTimeMs: normalizeFiniteNumber(raw.videoTimeMs),
    recognizedAt: normalizeText(raw.recognizedAt),
    vehicleId: raw.vehicleId ?? null,
    memberId: raw.memberId ?? null,
    recordId: raw.recordId ?? null,
    recordStatus: normalizeUpperCode(raw.recordStatus),
    entryTime: normalizeText(raw.entryTime),
    exitTime: normalizeText(raw.exitTime),
    parkedMinutes: normalizeFiniteNumber(raw.parkedMinutes),
    freeMinutes: normalizeFiniteNumber(raw.freeMinutes),
    totalFee: normalizeFiniteNumber(raw.totalFee),
    paidAmount: normalizeFiniteNumber(raw.paidAmount),
    amountDue: normalizeFiniteNumber(raw.amountDue),
    paymentState: normalizeUpperCode(raw.paymentState),
    pushStatus: normalizeUpperCode(raw.pushStatus),
    canExit: raw.canExit === true,
    blockReason: normalizeText(raw.blockReason),
  }
}

export function normalizeNagagiSession(raw, originOverride) {
  if (!raw || typeof raw !== 'object') return null
  const sessionId = raw.sessionId != null ? String(raw.sessionId) : null
  if (!sessionId) return null

  const detections = Array.isArray(raw.detections)
    ? raw.detections.map((item) => normalizeNagagiDetection(item)).filter(Boolean)
    : null

  const rawProgress = normalizeFiniteNumber(raw.progress)
  const progress = rawProgress == null
    ? null
    : Math.max(0, Math.min(100, rawProgress))

  const lastSeq = normalizeFiniteNumber(raw.lastSeq) ?? 0
  const analysisStatus = normalizeNagagiAnalysisStatus(raw.analysisStatus)

  return {
    sessionId,
    analysisStatus,
    progress,
    lastSeq,
    mediaUrl: resolveNagagiMediaUrl(raw.mediaUrl, sessionId, originOverride),
    detections,
    error: normalizeText(raw.error ?? raw.message),
  }
}

export function canExecuteNagagiExit(detection) {
  if (!detection || detection.detectionId == null) return false
  if (detection.recordStatus !== 'EXITING') return false
  if (detection.exitTime != null && detection.exitTime !== '') return false
  return detection.canExit === true
}

export function hasUnexitedNagagiDetections(detections) {
  if (!Array.isArray(detections) || detections.length === 0) return false
  return detections.some((item) => {
    if (!item) return false
    if (item.recordStatus === 'EXITED') return false
    if (item.recordId != null) return true
    return item.recordStatus === 'ENTERED'
      || item.recordStatus === 'PARKED'
      || item.recordStatus === 'EXITING'
  })
}

function classifyHttpError(status, code, context = 'general') {
  const upperCode = normalizeUpperCode(code) ?? ''
  if (status === 401 || upperCode.includes('UNAUTHORIZED') || upperCode.includes('AUTH_EXPIRED')) {
    return 'auth_expired'
  }
  if (
    status === 410
    || upperCode.includes('SESSION_EXPIRED')
    || upperCode.includes('EXPIRED')
    || (status === 404 && context === 'session')
  ) {
    return 'session_expired'
  }
  if (status === 409) {
    return 'conflict'
  }
  if (status === 404 || status === 405 || status === 501) {
    return 'unavailable'
  }
  return 'server'
}

export function describeNagagiError(error, fallbackMessage = '나가기 요청을 처리하지 못했습니다.') {
  if (error instanceof NagagiApiError) {
    if (error.kind === 'auth_expired') {
      return error.message || '관리자 인증이 만료되었습니다. 다시 로그인한 뒤 이용해 주세요.'
    }
    if (error.kind === 'session_expired') {
      return error.message || '나가기 분석 세션이 만료되었거나 서버에 존재하지 않습니다.'
    }
    if (error.kind === 'network') {
      return error.message || '서버와 통신할 수 없습니다. 네트워크 연결과 서버 상태를 확인해 주세요.'
    }
    return error.message || fallbackMessage
  }
  if (error?.name === 'TypeError' || error?.code === 'NETWORK_ERROR') {
    return '서버와 통신할 수 없습니다. 네트워크 연결과 서버 상태를 확인해 주세요.'
  }
  if (error instanceof Error && error.message) {
    return error.message
  }
  return fallbackMessage
}

async function parseJsonSafely(response) {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return { message: text }
  }
}

async function toNagagiApiError(response, fallbackMessage, context = 'general') {
  const payload = await parseJsonSafely(response)
  const code = normalizeText(payload?.code)
  const details = payload?.details ?? null
  const kind = classifyHttpError(response.status, code, context)

  let defaultMessage = fallbackMessage
  if (kind === 'auth_expired') {
    defaultMessage = '관리자 인증이 만료되었습니다. 다시 로그인해 주세요.'
  } else if (kind === 'session_expired') {
    defaultMessage = '나가기 분석 세션이 만료되었거나 찾을 수 없습니다.'
  } else if (kind === 'unavailable') {
    defaultMessage = '나가기 서버 API가 준비되지 않았습니다. 백엔드 연결을 확인해 주세요.'
  }

  const serverMessage = normalizeText(payload?.message)
  return new NagagiApiError(serverMessage || defaultMessage, {
    status: response.status,
    code,
    details,
    data: payload,
    kind,
  })
}

async function runFetch(url, options, { fetchImpl = globalThis.fetch, context = 'general', fallbackMessage } = {}) {
  let response
  try {
    response = await fetchImpl(url, {
      credentials: 'include',
      ...options,
    })
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw error
    }
    throw new NagagiApiError(
      '서버와 통신할 수 없습니다. 네트워크 연결과 서버 상태를 확인해 주세요.',
      { status: 0, code: 'NETWORK_ERROR', kind: 'network', data: error },
    )
  }

  if (!response.ok) {
    throw await toNagagiApiError(response, fallbackMessage, context)
  }

  return response
}

export async function createNagagiSession(
  { file, requestId } = {},
  { signal, fetchImpl = globalThis.fetch, originOverride } = {},
) {
  if (!file) {
    throw new NagagiApiError('업로드할 출구 영상을 선택해 주세요.', {
      status: 400,
      code: 'FILE_REQUIRED',
      kind: 'validation',
    })
  }

  const effectiveRequestId = requestId || createNagagiRequestId()
  const formData = new FormData()
  formData.append('file', file)
  formData.append('requestId', effectiveRequestId)

  const response = await runFetch(
    buildNagagiApiUrl('/sessions', originOverride),
    {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: formData,
      signal,
    },
    {
      fetchImpl,
      context: 'create',
      fallbackMessage: '나가기 분석 세션을 생성하지 못했습니다.',
    },
  )

  const payload = await parseJsonSafely(response)
  const normalized = normalizeNagagiSession(payload, originOverride)
  if (!normalized) {
    throw new NagagiApiError('서버가 유효한 세션 정보를 반환하지 않았습니다.', {
      status: response.status,
      code: 'INVALID_SESSION_RESPONSE',
      data: payload,
      kind: 'server',
    })
  }
  return normalized
}

export async function getLatestNagagiSession(
  { signal, fetchImpl = globalThis.fetch, originOverride } = {},
) {
  const response = await runFetch(
    buildNagagiApiUrl('/sessions/latest', originOverride),
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal,
    },
    {
      fetchImpl,
      context: 'latest',
      fallbackMessage: '최근 나가기 세션을 조회하지 못했습니다.',
    },
  )

  if (response.status === 204) {
    return null
  }

  const payload = await parseJsonSafely(response)
  if (!payload) return null
  return normalizeNagagiSession(payload, originOverride)
}

export async function getNagagiSession(
  sessionId,
  { signal, fetchImpl = globalThis.fetch, originOverride } = {},
) {
  if (!sessionId) {
    throw new NagagiApiError('조회할 세션 ID가 없습니다.', {
      status: 400,
      code: 'SESSION_ID_REQUIRED',
      kind: 'validation',
    })
  }

  const response = await runFetch(
    buildNagagiApiUrl(`/sessions/${encodeURIComponent(String(sessionId))}`, originOverride),
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal,
    },
    {
      fetchImpl,
      context: 'session',
      fallbackMessage: '나가기 세션 상태를 조회하지 못했습니다.',
    },
  )

  const payload = await parseJsonSafely(response)
  const normalized = normalizeNagagiSession(payload, originOverride)
  if (!normalized) {
    throw new NagagiApiError('서버가 유효한 세션 상태를 반환하지 않았습니다.', {
      status: response.status,
      code: 'INVALID_SESSION_RESPONSE',
      data: payload,
      kind: 'server',
    })
  }
  return normalized
}

export async function streamNagagiEvents(
  sessionId,
  { afterSeq = 0, signal, onEvent, fetchImpl = globalThis.fetch, originOverride } = {},
) {
  if (!sessionId) {
    throw new NagagiApiError('이벤트를 구독할 세션 ID가 없습니다.', {
      status: 400,
      code: 'SESSION_ID_REQUIRED',
      kind: 'validation',
    })
  }

  const safeAfterSeq = Number.isFinite(Number(afterSeq)) && Number(afterSeq) >= 0
    ? Math.floor(Number(afterSeq))
    : 0
  const url = buildNagagiApiUrl(
    `/sessions/${encodeURIComponent(String(sessionId))}/events?afterSeq=${safeAfterSeq}`,
    originOverride,
  )

  const response = await runFetch(
    url,
    {
      method: 'GET',
      headers: { Accept: 'application/x-ndjson' },
      cache: 'no-store',
      signal,
    },
    {
      fetchImpl,
      context: 'session',
      fallbackMessage: '나가기 분석 이벤트 스트림을 연결하지 못했습니다.',
    },
  )

  const dispatchLine = (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object') return
    if (typeof onEvent === 'function') {
      onEvent(parsed)
    }
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    for (const line of text.split(/\r?\n/)) {
      dispatchLine(line)
    }
    return
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        buffer += decoder.decode()
        break
      }
      buffer += decoder.decode(value, { stream: true })
      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex)
        buffer = buffer.slice(newlineIndex + 1)
        dispatchLine(line)
        newlineIndex = buffer.indexOf('\n')
      }
    }
    if (buffer.trim()) {
      dispatchLine(buffer)
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // ignore release errors on aborted streams
    }
  }
}

export async function exitNagagiDetection(
  sessionId,
  detectionId,
  { requestId } = {},
  { signal, fetchImpl = globalThis.fetch, originOverride } = {},
) {
  if (!sessionId || !detectionId) {
    throw new NagagiApiError('출차 처리 대상 정보가 올바르지 않습니다.', {
      status: 400,
      code: 'EXIT_TARGET_REQUIRED',
      kind: 'validation',
    })
  }

  const effectiveRequestId = requestId || createNagagiRequestId()
  const response = await runFetch(
    buildNagagiApiUrl(
      `/sessions/${encodeURIComponent(String(sessionId))}/detections/${encodeURIComponent(String(detectionId))}/exit`,
      originOverride,
    ),
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ requestId: effectiveRequestId }),
      signal,
    },
    {
      fetchImpl,
      context: 'exit',
      fallbackMessage: '출차 처리를 완료하지 못했습니다.',
    },
  )

  const payload = await parseJsonSafely(response)
  const normalized = normalizeNagagiDetection(payload)
  if (!normalized) {
    throw new NagagiApiError('서버가 유효한 출차 결과를 반환하지 않았습니다.', {
      status: response.status,
      code: 'INVALID_EXIT_RESPONSE',
      data: payload,
      kind: 'server',
    })
  }
  return normalized
}

export async function cancelNagagiSession(
  sessionId,
  { signal, fetchImpl = globalThis.fetch, originOverride } = {},
) {
  if (!sessionId) {
    throw new NagagiApiError('중단할 세션 ID가 없습니다.', {
      status: 400,
      code: 'SESSION_ID_REQUIRED',
      kind: 'validation',
    })
  }

  const response = await runFetch(
    buildNagagiApiUrl(`/sessions/${encodeURIComponent(String(sessionId))}/cancel`, originOverride),
    {
      method: 'POST',
      headers: { Accept: 'application/json' },
      signal,
    },
    {
      fetchImpl,
      context: 'session',
      fallbackMessage: '분석 중단을 처리하지 못했습니다.',
    },
  )

  if (response.status === 204) {
    return null
  }
  const payload = await parseJsonSafely(response)
  return payload ? normalizeNagagiSession(payload, originOverride) : null
}

// ---------------------------------------------------------------------------
// 표시용 순수 포맷터 (React Fast Refresh 분리를 위해 .js 모듈에 배치)
// ---------------------------------------------------------------------------

const ANALYSIS_STATUS_LABELS = {
  IDLE: '대기',
  UPLOADING: '영상 업로드 중',
  QUEUED: '분석 대기',
  PENDING: '분석 대기',
  ACCEPTED: '분석 대기',
  STARTED: '분석 중',
  RUNNING: '분석 중',
  ANALYZING: '분석 중',
  PROCESSING: '분석 중',
  IN_PROGRESS: '분석 중',
  COMPLETED: '분석 완료',
  DONE: '분석 완료',
  CANCELED: '분석 중단됨',
  FAILED: '분석 오류',
  ERROR: '분석 오류',
}

const RECOGNITION_STATUS_LABELS = {
  CONFIRMED: '인식 확정',
  UNREADABLE: '판독 불가',
}

const RECORD_STATUS_LABELS = {
  ENTERED: '입차',
  PARKED: '주차 중',
  EXITING: '출차 중',
  EXITED: '출차 완료',
}

const PAYMENT_STATE_LABELS = {
  UNPAID: '미정산',
  PAID: '결제 완료',
  FREE: '무료',
}

const PUSH_STATUS_LABELS = {
  NOT_REQUIRED: '발송 불필요',
  NO_MEMBER: '회원 정보 없음',
  NO_DEVICE: '등록 기기 없음',
  PENDING: '발송 대기',
  ACCEPTED: '발송 요청 수락',
  FAILED: '발송 실패',
  UNKNOWN: '상태 미확인',
}

export function getNagagiAnalysisStatusLabel(status) {
  const code = normalizeNagagiAnalysisStatus(status)
  return ANALYSIS_STATUS_LABELS[code] || code
}

export function getNagagiRecognitionStatusLabel(status) {
  const code = normalizeUpperCode(status)
  if (!code) return '-'
  return RECOGNITION_STATUS_LABELS[code] || code
}

export function getNagagiRecordStatusLabel(status) {
  const code = normalizeUpperCode(status)
  if (!code) return '기록 없음'
  return RECORD_STATUS_LABELS[code] || code
}

export function getNagagiPaymentStateLabel(state) {
  const code = normalizeUpperCode(state)
  if (!code) return '-'
  return PAYMENT_STATE_LABELS[code] || code
}

export function getNagagiPushStatusLabel(status) {
  const code = normalizeUpperCode(status)
  if (!code) return '-'
  return PUSH_STATUS_LABELS[code] || code
}

export function formatNagagiWon(amount) {
  const num = normalizeFiniteNumber(amount)
  if (num === null) return '-'
  return `${Math.round(num).toLocaleString('ko-KR')}원`
}

export function formatNagagiMinutes(minutes, freeMinutes = null) {
  const parked = normalizeFiniteNumber(minutes)
  if (parked === null) return '-'
  const total = Math.max(0, Math.round(parked))
  const hours = Math.floor(total / 60)
  const mins = total % 60
  const base = hours > 0 ? `${hours}시간 ${mins}분` : `${mins}분`
  const free = normalizeFiniteNumber(freeMinutes)
  if (free !== null && free > 0) {
    return `${base} (무료 ${Math.round(free)}분)`
  }
  return base
}

export function formatNagagiDateTime(value) {
  const text = normalizeText(value)
  if (!text) return '-'
  const parsed = new Date(text)
  if (Number.isNaN(parsed.getTime())) {
    return text.replace('T', ' ').slice(0, 19)
  }
  const yyyy = parsed.getFullYear()
  const mm = String(parsed.getMonth() + 1).padStart(2, '0')
  const dd = String(parsed.getDate()).padStart(2, '0')
  const hh = String(parsed.getHours()).padStart(2, '0')
  const mi = String(parsed.getMinutes()).padStart(2, '0')
  const ss = String(parsed.getSeconds()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`
}

export function formatNagagiVideoTime(videoTimeMs) {
  const ms = normalizeFiniteNumber(videoTimeMs)
  if (ms === null || ms < 0) return '-'
  const totalSec = Math.floor(ms / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatNagagiFileSize(bytes) {
  const num = normalizeFiniteNumber(bytes)
  if (num === null || num < 0) return ''
  if (num < 1024) return `${num} B`
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`
  return `${(num / (1024 * 1024)).toFixed(1)} MB`
}

export function getNagagiExitBlockMessage(detection) {
  if (!detection) return ''
  if (detection.blockReason) return detection.blockReason
  if (detection.recordStatus === 'EXITED') return '이미 출차 완료된 차량입니다.'
  if (detection.recordStatus && detection.recordStatus !== 'EXITING') {
    return `${getNagagiRecordStatusLabel(detection.recordStatus)} 상태는 출차 처리할 수 없습니다.`
  }
  if (!detection.recordId) return '연결된 주차 기록이 없습니다.'
  if (detection.canExit !== true) return '출차 처리할 수 없는 상태입니다.'
  return ''
}
