// 실시간 주차분석 API 및 비중첩 상태 폴링 컨트롤러 (Spring /api/admin/wook-live-parking/v1).
// - 완성된 분석 MP4를 READY 시점에만 재생하며, 프런트에서 추적·매칭·주차 상태나 퍼센트를 임의 계산하지 않습니다.
// - HttpOnly 로그인 쿠키(credentials: 'include')만 사용합니다.

export const WOOK_LIVE_PARKING_BASE_PATH = '/api/admin/wook-live-parking/v1'
export const WOOK_LIVE_PARKING_POLL_INTERVAL_MS = 1500
export const TERMINAL_LIVE_PARKING_STATUSES = Object.freeze(new Set(['READY', 'FAILED', 'CANCELED']))

const VALID_STATUSES = new Set(['QUEUED', 'ANALYZING', 'ENCODING', 'READY', 'FAILED', 'CANCELED'])
const VALID_STAGES = new Set(['PLATE', 'PARKING', 'ENCODING'])

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function apiOrigin() {
  return (import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')
}

export function wookLiveParkingUrl(path = '') {
  return `${apiOrigin()}${WOOK_LIVE_PARKING_BASE_PATH}${path}`
}

export class WookLiveParkingApiError extends Error {
  constructor(message, { status = null, code = 'ERROR', data = null } = {}) {
    super(message)
    this.name = 'WookLiveParkingApiError'
    this.status = status
    this.code = code
    this.data = data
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

export function createLiveParkingHttpError(status, data, path) {
  const message = extractServerMessage(data)
  const code = extractServerCode(data) || 'HTTP_ERROR'

  if (status === 401) {
    redirectToLoginIfBrowser()
    return new WookLiveParkingApiError('로그인이 만료되었습니다. 다시 로그인해 주세요.', {
      status,
      code: 'UNAUTHORIZED',
      data,
    })
  }

  if (status === 404 || status === 405 || status === 501) {
    return new WookLiveParkingApiError(
      message || `실시간 주차분석 API 경로를 찾을 수 없습니다: ${path} (HTTP ${status})`,
      { status, code, data },
    )
  }

  return new WookLiveParkingApiError(
    message || `서버 요청이 실패했습니다 (HTTP ${status}).`,
    { status, code, data },
  )
}

export function describeLiveParkingError(error) {
  if (!error) return ''
  if (error instanceof WookLiveParkingApiError) return error.message
  if (error instanceof TypeError) return '서버에 연결할 수 없습니다. 네트워크 및 Spring 서버 상태를 확인해 주세요.'
  return error.message || '실시간 주차분석 처리 중 알 수 없는 오류가 발생했습니다.'
}

/**
 * 서버가 반환한 video_url을 재생 가능한 URL로 정규화합니다.
 * 안전하지 않은 스킴이나 빈 값은 null을 반환합니다.
 */
export function resolveLiveParkingVideoUrl(rawUrl, originOverride = null) {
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

function normalizeStatus(raw) {
  if (typeof raw !== 'string') return null
  const upper = raw.trim().toUpperCase()
  if (upper === 'CANCELLED') return 'CANCELED'
  return VALID_STATUSES.has(upper) ? upper : null
}

function normalizeStage(raw) {
  if (typeof raw !== 'string') return null
  const upper = raw.trim().toUpperCase()
  return VALID_STAGES.has(upper) ? upper : null
}

function normalizeFrameCount(raw, { allowZero = true } = {}) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  const floored = Math.floor(raw)
  if (allowZero ? floored < 0 : floored <= 0) return null
  return floored
}

function normalizeSessionError(raw) {
  if (!isObject(raw)) return null
  const code = typeof raw.code === 'string' && raw.code.trim() ? raw.code.trim() : null
  const message = typeof raw.message === 'string' && raw.message.trim() ? raw.message.trim() : null
  if (!code && !message) return null
  return { code, message: message ?? '서버 분석 중 오류가 발생했습니다.' }
}

/**
 * GET /sessions/{sessionId} 응답을 안전하게 정규화합니다.
 * READY 상태가 아니면 videoUrl은 항상 null로 유지합니다.
 */
export function normalizeLiveParkingSession(data, { originOverride = null } = {}) {
  if (!isObject(data) || typeof data.session_id !== 'string' || !data.session_id.trim()) {
    throw new WookLiveParkingApiError('세션 상태 응답 형식이 올바르지 않습니다.', {
      code: 'INVALID_RESPONSE',
      data,
    })
  }

  const status = normalizeStatus(data.status)
  if (!status) {
    throw new WookLiveParkingApiError(`알 수 없는 세션 상태입니다: ${String(data.status ?? '')}`, {
      code: 'INVALID_STATUS',
      data,
    })
  }

  const stage = normalizeStage(data.stage)
  const processedFrames = normalizeFrameCount(data.processed_frames, { allowZero: true })
  const totalFrames = normalizeFrameCount(data.total_frames, { allowZero: false })
  const videoUrl = status === 'READY' ? resolveLiveParkingVideoUrl(data.video_url, originOverride) : null
  const error = normalizeSessionError(data.error)

  return {
    sessionId: data.session_id.trim(),
    status,
    stage,
    processedFrames,
    totalFrames,
    videoUrl,
    error,
  }
}

/* ───────────── Spring API 호출 ───────────── */

/**
 * POST /api/admin/wook-live-parking/v1/sessions
 * multipart: plateVideo, parkingVideo, zoneId
 * 응답 HTTP 202: { session_id, status: "QUEUED" }
 */
export async function createLiveParkingSession(
  { plateVideo, parkingVideo, zoneId },
  { signal, fetchImpl = fetch } = {},
) {
  if (!plateVideo || !parkingVideo) {
    throw new WookLiveParkingApiError('번호판 영상과 주차 영상을 모두 선택해 주세요.', {
      code: 'INVALID_INPUT',
    })
  }
  if (zoneId == null || String(zoneId).trim() === '') {
    throw new WookLiveParkingApiError('주차 구역을 선택해 주세요.', {
      code: 'INVALID_INPUT',
    })
  }

  const form = new FormData()
  form.append('plateVideo', plateVideo)
  form.append('parkingVideo', parkingVideo)
  form.append('zoneId', String(zoneId))

  const path = `${WOOK_LIVE_PARKING_BASE_PATH}/sessions`
  const response = await fetchImpl(wookLiveParkingUrl('/sessions'), {
    method: 'POST',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    redirect: 'error',
    body: form,
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createLiveParkingHttpError(response.status, data, path)
  }
  if (!isObject(data) || typeof data.session_id !== 'string' || !data.session_id.trim()) {
    throw new WookLiveParkingApiError('세션 생성 응답에 session_id가 없습니다.', {
      status: response.status,
      code: 'INVALID_RESPONSE',
      data,
    })
  }

  return {
    sessionId: data.session_id.trim(),
    status: normalizeStatus(data.status) ?? 'QUEUED',
    httpStatus: response.status,
  }
}

/**
 * GET /api/admin/wook-live-parking/v1/sessions/{sessionId}
 */
export async function getLiveParkingSession(sessionId, { signal, fetchImpl = fetch, originOverride = null } = {}) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookLiveParkingApiError('조회할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedId = encodeURIComponent(String(sessionId).trim())
  const path = `${WOOK_LIVE_PARKING_BASE_PATH}/sessions/${encodedId}`
  const response = await fetchImpl(wookLiveParkingUrl(`/sessions/${encodedId}`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createLiveParkingHttpError(response.status, data, path)
  }
  return normalizeLiveParkingSession(data, { originOverride })
}

/**
 * POST /api/admin/wook-live-parking/v1/sessions/{sessionId}/cancel
 */
export async function cancelLiveParkingSession(
  sessionId,
  { signal, keepalive = false, fetchImpl = fetch } = {},
) {
  if (!sessionId || !String(sessionId).trim()) {
    throw new WookLiveParkingApiError('취소할 session_id가 없습니다.', { code: 'INVALID_INPUT' })
  }
  const encodedId = encodeURIComponent(String(sessionId).trim())
  const path = `${WOOK_LIVE_PARKING_BASE_PATH}/sessions/${encodedId}/cancel`
  const response = await fetchImpl(wookLiveParkingUrl(`/sessions/${encodedId}/cancel`), {
    method: 'POST',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    redirect: 'error',
    keepalive,
    signal,
  })
  const data = await readResponseBody(response)
  if (!response.ok) {
    throw createLiveParkingHttpError(response.status, data, path)
  }
  return {
    sessionId: isObject(data) && typeof data.session_id === 'string' && data.session_id.trim()
      ? data.session_id.trim()
      : String(sessionId).trim(),
    status: (isObject(data) ? normalizeStatus(data.status) : null) ?? 'CANCELED',
  }
}

/* ───────────── 진행 상태 표시 계산 ───────────── */

const STAGE_LABEL_MAP = Object.freeze({
  PLATE: '번호판 분석 단계',
  PARKING: '주차 분석 단계',
  ENCODING: '분석 영상 생성 단계',
})

/**
 * 실제 서버 상태·단계·프레임 수를 기반으로 사실대로 표시할 UI 정보를 계산합니다.
 * - total_frames가 null이면 임의 퍼센트를 만들지 않습니다.
 * - 단계별 진행률은 반드시 해당 단계 명칭과 함께 표시해 전체 진행률로 오해되지 않게 합니다.
 */
export function deriveLiveParkingDisplay(state) {
  const status = state?.status ?? null
  const stage = state?.stage ?? null
  const stageName = stage ? (STAGE_LABEL_MAP[stage] ?? null) : null
  const processedFrames = typeof state?.processedFrames === 'number' && Number.isFinite(state.processedFrames)
    ? state.processedFrames
    : null
  const totalFrames = typeof state?.totalFrames === 'number' && Number.isFinite(state.totalFrames) && state.totalFrames > 0
    ? state.totalFrames
    : null

  const hasRatio = processedFrames !== null && totalFrames !== null
  const stagePercent = hasRatio
    ? Math.min(100, Math.max(0, Math.round((processedFrames / totalFrames) * 100)))
    : null

  const stagePrefix = stageName ?? '현재 단계'
  let progressText = ''
  if (hasRatio) {
    progressText = `${stagePrefix} ${processedFrames.toLocaleString('ko-KR')} / ${totalFrames.toLocaleString('ko-KR')} 프레임 (${stagePercent}%)`
  } else if (processedFrames !== null) {
    progressText = `${stagePrefix} ${processedFrames.toLocaleString('ko-KR')} 프레임 처리됨 (전체 프레임 수 미확인)`
  } else if (status === 'ANALYZING' || status === 'ENCODING') {
    progressText = `${stagePrefix} 진행 프레임 수 확인 중`
  }

  if (state?.phase === 'uploading') {
    return {
      label: '영상 업로드 중',
      tone: 'run',
      stageName: null,
      detail: '번호판 영상과 주차 영상을 서버로 전송하고 있습니다.',
      progressText: '',
      stagePercent: null,
      processedFrames: null,
      totalFrames: null,
      canPlayVideo: false,
    }
  }

  switch (status) {
    case 'QUEUED':
      return {
        label: '분석 중',
        tone: 'run',
        stageName: '작업 대기열',
        detail: '서버 분석 대기열에 등록되었습니다. 순서대로 분석을 시작합니다.',
        progressText: '',
        stagePercent: null,
        processedFrames,
        totalFrames,
        canPlayVideo: false,
      }
    case 'ANALYZING':
      return {
        label: stage === 'ENCODING' ? '분석 영상 생성 중' : '분석 중',
        tone: 'run',
        stageName: stageName ?? '분석 준비 중',
        detail: stage === 'PLATE'
          ? '번호판 영상을 분석하고 있습니다. 분석과 영상 생성이 끝나면 결과 영상을 재생할 수 있습니다.'
          : stage === 'PARKING'
            ? '주차 영상을 분석하고 있습니다. 분석과 영상 생성이 끝나면 결과 영상을 재생할 수 있습니다.'
            : '영상을 분석하고 있습니다. 완료 후 생성된 결과 영상을 재생할 수 있습니다.',
        progressText,
        stagePercent,
        processedFrames,
        totalFrames,
        canPlayVideo: false,
      }
    case 'ENCODING':
      return {
        label: '분석 영상 생성 중',
        tone: 'warn',
        stageName: stageName ?? STAGE_LABEL_MAP.ENCODING,
        detail: '분석 결과를 프레임에 반영한 MP4 영상을 생성하고 있습니다.',
        progressText,
        stagePercent,
        processedFrames,
        totalFrames,
        canPlayVideo: false,
      }
    case 'READY':
      return {
        label: '완료',
        tone: 'ok',
        stageName: '분석 영상 준비 완료',
        detail: state?.videoUrl
          ? '분석과 영상 생성이 모두 완료되었습니다. 아래 플레이어에서 결과 영상을 재생할 수 있습니다.'
          : '분석이 완료되었지만 결과 영상 주소를 받지 못했습니다.',
        progressText: '',
        stagePercent: null,
        processedFrames,
        totalFrames,
        canPlayVideo: Boolean(state?.videoUrl),
      }
    case 'FAILED':
      return {
        label: '오류',
        tone: 'bad',
        stageName: stageName ?? '처리 실패',
        detail: state?.error?.message || '분석 또는 영상 생성 중 오류가 발생했습니다.',
        progressText: '',
        stagePercent: null,
        processedFrames,
        totalFrames,
        canPlayVideo: false,
      }
    case 'CANCELED':
      return {
        label: '중지됨',
        tone: 'muted',
        stageName: null,
        detail: '진행 중이던 실시간 주차분석 작업을 중지했습니다.',
        progressText: '',
        stagePercent: null,
        processedFrames: null,
        totalFrames: null,
        canPlayVideo: false,
      }
    default:
      return {
        label: '대기',
        tone: 'muted',
        stageName: null,
        detail: '층·구역과 번호판·주차 영상을 선택한 뒤 분석 시작을 눌러 주세요.',
        progressText: '',
        stagePercent: null,
        processedFrames: null,
        totalFrames: null,
        canPlayVideo: false,
      }
  }
}

/* ───────────── 독립 세션 · 비중첩 폴링 컨트롤러 ───────────── */

export function initialLiveParkingState() {
  return {
    phase: 'idle', // idle | uploading | polling | terminal
    sessionId: null,
    status: null,
    stage: null,
    processedFrames: null,
    totalFrames: null,
    videoUrl: null,
    error: null,
    stopping: false,
  }
}

/**
 * 페이지 인스턴스별 독립 세션 컨트롤러.
 * - 세션 생성 후 비중첩 상태 조회(응답 완료 후 다음 타이머 예약)를 수행합니다.
 * - READY / FAILED / CANCELED 시 즉시 조회를 중단합니다.
 * - 세대 번호(generation)와 sessionId 검증으로 이전 세션 응답 혼입을 차단합니다.
 * - 페이지 이탈(dispose) 시 진행 중 작업만 서버 취소(keepalive)하고 타이머·요청을 정리합니다.
 */
export function createWookLiveParkingController({
  createSession = createLiveParkingSession,
  getSession = getLiveParkingSession,
  cancelSession = cancelLiveParkingSession,
  pollIntervalMs = WOOK_LIVE_PARKING_POLL_INTERVAL_MS,
  onStateChange,
} = {}) {
  let state = initialLiveParkingState()
  let generation = 0
  let activeSessionId = null
  let abortController = null
  let pollTimer = null
  let disposed = false

  function emit(nextPatch) {
    state = typeof nextPatch === 'function' ? nextPatch(state) : { ...state, ...nextPatch }
    if (!disposed) {
      onStateChange?.(state)
    }
    return state
  }

  function clearPollTimer() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  function abortInFlight() {
    if (abortController) {
      abortController.abort()
      abortController = null
    }
  }

  function cancelPreviousIfActive({ keepalive = false } = {}) {
    clearPollTimer()
    abortInFlight()
    const prevSid = activeSessionId
    activeSessionId = null
    if (prevSid) {
      void cancelSession(prevSid, { keepalive }).catch(() => {})
    }
  }

  async function pollOnce(sessionId, myGen) {
    if (disposed || myGen !== generation || activeSessionId !== sessionId) return
    clearPollTimer()

    const controller = new AbortController()
    abortController = controller

    try {
      const snapshot = await getSession(sessionId, { signal: controller.signal })
      if (abortController === controller) abortController = null
      if (disposed || myGen !== generation || activeSessionId !== sessionId) return
      if (snapshot.sessionId !== sessionId) return

      if (snapshot.status === 'READY' && !snapshot.videoUrl) {
        activeSessionId = null
        emit({
          phase: 'terminal',
          sessionId,
          status: 'FAILED',
          stage: snapshot.stage,
          processedFrames: snapshot.processedFrames,
          totalFrames: snapshot.totalFrames,
          videoUrl: null,
          error: {
            code: 'MISSING_VIDEO_URL',
            message: '분석은 완료되었으나 재생할 결과 영상 경로(video_url)가 응답에 없습니다.',
          },
          stopping: false,
        })
        return
      }

      const terminal = TERMINAL_LIVE_PARKING_STATUSES.has(snapshot.status)
      if (terminal) {
        activeSessionId = null
      }

      emit({
        phase: terminal ? 'terminal' : 'polling',
        sessionId: snapshot.sessionId,
        status: snapshot.status,
        stage: snapshot.stage,
        processedFrames: snapshot.processedFrames,
        totalFrames: snapshot.totalFrames,
        videoUrl: snapshot.status === 'READY' ? snapshot.videoUrl : null,
        error: snapshot.status === 'FAILED'
          ? (snapshot.error ?? { code: 'ANALYSIS_FAILED', message: '서버에서 분석이 실패했습니다.' })
          : null,
        stopping: false,
      })

      if (!terminal && !disposed && myGen === generation && activeSessionId === sessionId) {
        pollTimer = setTimeout(() => {
          pollTimer = null
          void pollOnce(sessionId, myGen)
        }, pollIntervalMs)
      }
    } catch (error) {
      if (abortController === controller) abortController = null
      if (disposed || myGen !== generation || controller.signal.aborted) return
      activeSessionId = null
      emit({
        phase: 'terminal',
        sessionId,
        status: 'FAILED',
        videoUrl: null,
        error: {
          code: error?.code ?? 'POLL_ERROR',
          message: describeLiveParkingError(error),
        },
        stopping: false,
      })
    }
  }

  async function start({ plateVideo, parkingVideo, zoneId }) {
    if (disposed) return { started: false, disposed: true }

    cancelPreviousIfActive()
    const myGen = ++generation
    const controller = new AbortController()
    abortController = controller

    emit({
      ...initialLiveParkingState(),
      phase: 'uploading',
    })

    try {
      const created = await createSession(
        { plateVideo, parkingVideo, zoneId },
        { signal: controller.signal },
      )
      if (abortController === controller) abortController = null

      if (disposed || myGen !== generation) {
        void cancelSession(created.sessionId, { keepalive: disposed }).catch(() => {})
        return { started: false, canceled: true }
      }

      const terminal = TERMINAL_LIVE_PARKING_STATUSES.has(created.status)
      activeSessionId = terminal ? null : created.sessionId

      emit({
        phase: terminal ? 'terminal' : 'polling',
        sessionId: created.sessionId,
        status: created.status,
        stage: null,
        processedFrames: null,
        totalFrames: null,
        videoUrl: null,
        error: null,
        stopping: false,
      })

      if (!terminal) {
        void pollOnce(created.sessionId, myGen)
      }
      return { started: true, sessionId: created.sessionId }
    } catch (error) {
      if (abortController === controller) abortController = null
      if (disposed || myGen !== generation || controller.signal.aborted) {
        return { started: false, canceled: true }
      }
      emit({
        ...initialLiveParkingState(),
        phase: 'terminal',
        status: 'FAILED',
        error: {
          code: error?.code ?? 'CREATE_ERROR',
          message: describeLiveParkingError(error),
        },
      })
      return { started: false, error }
    }
  }

  async function stop() {
    const stopGen = ++generation
    clearPollTimer()
    abortInFlight()
    const sid = activeSessionId
    activeSessionId = null

    if (!sid) {
      emit({
        ...initialLiveParkingState(),
        phase: 'terminal',
        status: 'CANCELED',
        stopping: false,
      })
      return { canceled: true, hadSession: false }
    }

    emit({ stopping: true })
    try {
      await cancelSession(sid)
      if (disposed || stopGen !== generation) {
        return { canceled: true, hadSession: true, sessionId: sid }
      }
      emit({
        phase: 'terminal',
        sessionId: sid,
        status: 'CANCELED',
        stage: null,
        processedFrames: null,
        totalFrames: null,
        videoUrl: null,
        error: null,
        stopping: false,
      })
      return { canceled: true, hadSession: true, sessionId: sid }
    } catch (error) {
      if (disposed || stopGen !== generation) {
        return { canceled: false, hadSession: true, sessionId: sid, error }
      }
      emit({
        phase: 'terminal',
        sessionId: sid,
        status: 'FAILED',
        videoUrl: null,
        error: {
          code: error?.code ?? 'CANCEL_FAILED',
          message: `분석 중지 요청에 실패했습니다: ${describeLiveParkingError(error)}`,
        },
        stopping: false,
      })
      return { canceled: false, hadSession: true, sessionId: sid, error }
    }
  }

  function dispose() {
    disposed = true
    generation += 1
    cancelPreviousIfActive({ keepalive: true })
  }

  return {
    start,
    stop,
    dispose,
    getState: () => state,
  }
}
