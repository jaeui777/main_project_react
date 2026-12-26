import {
  NAGAGI_STATUS_POLL_INTERVAL_MS,
  NagagiApiError,
  canExecuteNagagiExit,
  cancelNagagiSession,
  createNagagiRequestId,
  createNagagiSession,
  describeNagagiError,
  exitNagagiDetection,
  getLatestNagagiSession,
  getNagagiSession,
  hasUnexitedNagagiDetections,
  isNagagiSessionActive,
  isNagagiSessionCompleted,
  isNagagiSessionTerminal,
  normalizeNagagiAnalysisStatus,
  normalizeNagagiDetection,
  streamNagagiEvents,
} from '../api/nagagiApi.js'

const STORAGE_PREFIX = 'nagagi-recovery:v1:'
const DEFAULT_RECONNECT_BASE_MS = 1000
const DEFAULT_RECONNECT_MAX_MS = 5000
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 5

function getDefaultStorage() {
  try {
    if (typeof globalThis.sessionStorage !== 'undefined') {
      return globalThis.sessionStorage
    }
  } catch {
    // ignore storage access restrictions
  }
  return null
}

function buildScopeKey(scope = {}) {
  const adminId = scope?.adminId != null ? String(scope.adminId).trim() : ''
  const branchId = scope?.branchId != null ? String(scope.branchId).trim() : ''
  if (!adminId && !branchId) return 'default'
  return `${adminId}:${branchId}`
}

function createInitialState(scopeKey = '') {
  return {
    scopeKey,
    sessionId: null,
    analysisStatus: 'IDLE',
    progress: null,
    lastSeq: 0,
    mediaUrl: '',
    detections: [],
    selectedFileName: '',
    selectedFileSize: 0,
    uploading: false,
    syncing: false,
    canceling: false,
    streamConnected: false,
    reconnecting: false,
    statusWatching: false,
    exitingIds: [],
    rowErrors: {},
    error: null,
    errorKind: null,
    lastSyncedAt: null,
  }
}

function upsertDetection(detections, nextDetection) {
  if (!nextDetection?.detectionId) return detections
  const index = detections.findIndex((item) => item.detectionId === nextDetection.detectionId)
  if (index < 0) {
    return [...detections, nextDetection]
  }
  const updated = detections.slice()
  updated[index] = nextDetection
  return updated
}

function mergeDetectionsPreservingNewer(currentDetections, incomingDetections) {
  if (!Array.isArray(incomingDetections)) return currentDetections
  let merged = incomingDetections.slice()
  for (const current of currentDetections || []) {
    if (!merged.some((item) => item.detectionId === current.detectionId)) {
      merged.push(current)
    }
  }
  return merged
}

function didAnyDetectionBecomeExited(prevDetections, nextDetections) {
  if (!Array.isArray(nextDetections) || nextDetections.length === 0) return false
  const prevMap = new Map((prevDetections || []).map((item) => [item.detectionId, item.recordStatus]))
  return nextDetections.some((item) => (
    item.recordStatus === 'EXITED' && prevMap.get(item.detectionId) !== 'EXITED'
  ))
}

function extractErrorKind(error) {
  if (error instanceof NagagiApiError) {
    return error.kind
  }
  if (error?.name === 'TypeError') {
    return 'network'
  }
  return 'server'
}

export function createNagagiStore(overrides = {}) {
  const api = {
    createSession: overrides.createSession ?? createNagagiSession,
    getLatestSession: overrides.getLatestSession ?? getLatestNagagiSession,
    getSession: overrides.getSession ?? getNagagiSession,
    streamEvents: overrides.streamEvents ?? streamNagagiEvents,
    exitDetection: overrides.exitDetection ?? exitNagagiDetection,
    cancelSession: overrides.cancelSession ?? cancelNagagiSession,
    createRequestId: overrides.createRequestId ?? createNagagiRequestId,
  }

  const storage = overrides.storage !== undefined ? overrides.storage : getDefaultStorage()
  const onOccupancyChanged = typeof overrides.onOccupancyChanged === 'function'
    ? overrides.onOccupancyChanged
    : () => {}
  const statusPollIntervalMs = overrides.statusPollIntervalMs ?? NAGAGI_STATUS_POLL_INTERVAL_MS
  const reconnectBaseMs = overrides.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS
  const reconnectMaxMs = overrides.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS
  const maxReconnectAttempts = overrides.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS
  const setTimer = overrides.setTimeoutImpl ?? ((fn, ms) => globalThis.setTimeout(fn, ms))
  const clearTimer = overrides.clearTimeoutImpl ?? ((id) => globalThis.clearTimeout(id))
  const now = overrides.now ?? (() => Date.now())

  let state = createInitialState('')
  const listeners = new Set()

  // 페이지 수명과 분리된 내부 실행 상태
  let storeGeneration = 0
  let mountedCount = 0
  let playbackState = { playbackTimeMs: 0, paused: true }

  let activeUploadPromise = null
  let activeSyncPromise = null
  let activeSyncScopeKey = null

  let streamSessionId = null
  let streamController = null
  let streamActive = false
  let reconnectTimerId = null
  let reconnectAttempts = 0
  const seenSeqs = new Set()

  let statusWatchTimerId = null
  let statusWatchInFlight = false

  function emit() {
    for (const listener of listeners) {
      listener()
    }
  }

  function setState(updater) {
    const patch = typeof updater === 'function' ? updater(state) : updater
    if (!patch || patch === state) return
    state = { ...state, ...patch }
    emit()
  }

  function getRecoveryKey(scopeKey = state.scopeKey) {
    return `${STORAGE_PREFIX}${scopeKey || 'default'}`
  }

  function readRecovery(scopeKey = state.scopeKey) {
    if (!storage) return null
    try {
      const raw = storage.getItem(getRecoveryKey(scopeKey))
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || !parsed.sessionId) return null
      return {
        sessionId: String(parsed.sessionId),
        lastSeq: Number.isFinite(Number(parsed.lastSeq)) ? Math.max(0, Math.floor(Number(parsed.lastSeq))) : 0,
        playbackTimeMs: Number.isFinite(Number(parsed.playbackTimeMs)) ? Math.max(0, Number(parsed.playbackTimeMs)) : 0,
        paused: parsed.paused !== false,
      }
    } catch {
      return null
    }
  }

  function saveRecovery(partial = {}) {
    if (!storage) return
    const sessionId = partial.sessionId !== undefined ? partial.sessionId : state.sessionId
    if (!sessionId) return
    const payload = {
      sessionId: String(sessionId),
      lastSeq: Number.isFinite(Number(partial.lastSeq ?? state.lastSeq))
        ? Math.max(0, Math.floor(Number(partial.lastSeq ?? state.lastSeq)))
        : 0,
      playbackTimeMs: Number.isFinite(Number(partial.playbackTimeMs ?? playbackState.playbackTimeMs))
        ? Math.max(0, Math.floor(Number(partial.playbackTimeMs ?? playbackState.playbackTimeMs)))
        : 0,
      paused: (partial.paused ?? playbackState.paused) !== false,
    }
    try {
      storage.setItem(getRecoveryKey(state.scopeKey), JSON.stringify(payload))
    } catch {
      // ignore quota/security errors
    }
  }

  function clearRecovery(scopeKey = state.scopeKey) {
    if (!storage) return
    try {
      storage.removeItem(getRecoveryKey(scopeKey))
    } catch {
      // ignore storage errors
    }
  }

  function clearReconnectTimer() {
    if (reconnectTimerId !== null) {
      clearTimer(reconnectTimerId)
      reconnectTimerId = null
    }
  }

  function stopStreamInternal() {
    clearReconnectTimer()
    streamActive = false
    streamSessionId = null
    reconnectAttempts = 0
    if (streamController) {
      const controller = streamController
      streamController = null
      try {
        controller.abort()
      } catch {
        // ignore abort errors
      }
    }
    if (state.streamConnected || state.reconnecting) {
      setState({ streamConnected: false, reconnecting: false })
    }
  }

  function clearStatusWatchTimer() {
    if (statusWatchTimerId !== null) {
      clearTimer(statusWatchTimerId)
      statusWatchTimerId = null
    }
    if (state.statusWatching) {
      setState({ statusWatching: false })
    }
  }

  function shouldWatchStatus() {
    return mountedCount > 0
      && Boolean(state.sessionId)
      && isNagagiSessionCompleted(state.analysisStatus)
      && hasUnexitedNagagiDetections(state.detections)
      && state.errorKind !== 'auth_expired'
      && state.errorKind !== 'session_expired'
  }

  function scheduleStatusWatchIfNeeded() {
    if (!shouldWatchStatus()) {
      clearStatusWatchTimer()
      return
    }
    if (statusWatchTimerId !== null || statusWatchInFlight) {
      if (!state.statusWatching) {
        setState({ statusWatching: true })
      }
      return
    }
    if (!state.statusWatching) {
      setState({ statusWatching: true })
    }
    const gen = storeGeneration
    const targetSessionId = state.sessionId
    statusWatchTimerId = setTimer(() => {
      statusWatchTimerId = null
      void runStatusWatchTick(gen, targetSessionId)
    }, statusPollIntervalMs)
  }

  async function runStatusWatchTick(gen, targetSessionId) {
    if (gen !== storeGeneration || !shouldWatchStatus() || state.sessionId !== targetSessionId) {
      clearStatusWatchTimer()
      return
    }
    statusWatchInFlight = true
    try {
      await refreshSessionStatus(targetSessionId, { silent: true })
    } finally {
      statusWatchInFlight = false
      if (gen === storeGeneration) {
        scheduleStatusWatchIfNeeded()
      }
    }
  }

  function applySessionSnapshot(snapshot, { preserveSeq = true } = {}) {
    if (!snapshot) return
    const sameSession = state.sessionId === snapshot.sessionId
    const prevDetections = sameSession ? state.detections : []
    const incomingSeq = snapshot.lastSeq ?? 0
    const snapshotBehindActiveStream = sameSession
      && preserveSeq
      && isNagagiSessionActive(state.analysisStatus)
      && incomingSeq < state.lastSeq
    const nextDetections = Array.isArray(snapshot.detections)
      ? (snapshotBehindActiveStream
        ? mergeDetectionsPreservingNewer(state.detections, snapshot.detections)
        : snapshot.detections)
      : (sameSession ? state.detections : [])

    if (!sameSession) {
      seenSeqs.clear()
    }

    const nextLastSeq = preserveSeq && sameSession
      ? Math.max(state.lastSeq, snapshot.lastSeq ?? 0)
      : (snapshot.lastSeq ?? 0)

    const nextProgress = snapshot.progress != null
      ? snapshot.progress
      : (isNagagiSessionCompleted(snapshot.analysisStatus)
        ? 100
        : (sameSession ? state.progress : null))

    const nextRowErrors = sameSession ? { ...state.rowErrors } : {}
    if (sameSession) {
      for (const det of nextDetections) {
        if (det.recordStatus === 'EXITED' && nextRowErrors[det.detectionId]) {
          delete nextRowErrors[det.detectionId]
        }
      }
    }

    const isFailed = snapshot.analysisStatus === 'FAILED' || snapshot.analysisStatus === 'ERROR'
    setState({
      sessionId: snapshot.sessionId,
      analysisStatus: snapshot.analysisStatus,
      progress: nextProgress,
      lastSeq: nextLastSeq,
      mediaUrl: snapshot.mediaUrl || (sameSession ? state.mediaUrl : ''),
      detections: nextDetections,
      rowErrors: nextRowErrors,
      error: isFailed ? (snapshot.error || state.error || '분석 중 오류가 발생했습니다.') : null,
      errorKind: isFailed ? 'server' : null,
      lastSyncedAt: now(),
    })

    saveRecovery({ sessionId: snapshot.sessionId, lastSeq: nextLastSeq })

    if (sameSession && didAnyDetectionBecomeExited(prevDetections, nextDetections)) {
      onOccupancyChanged({
        source: 'nagagi-status-sync',
        sessionId: snapshot.sessionId,
      })
    }
  }

  function handleStreamEvent(rawEvent) {
    if (!rawEvent || typeof rawEvent !== 'object') return
    if (rawEvent.sessionId != null && String(rawEvent.sessionId) !== state.sessionId) {
      return
    }

    const rawSeq = rawEvent.seq != null ? Number(rawEvent.seq) : null
    if (rawSeq !== null && Number.isFinite(rawSeq)) {
      if (rawSeq <= state.lastSeq || seenSeqs.has(rawSeq)) {
        return
      }
      seenSeqs.add(rawSeq)
    }

    const nextLastSeq = rawSeq !== null && Number.isFinite(rawSeq)
      ? Math.max(state.lastSeq, rawSeq)
      : state.lastSeq

    const eventType = String(rawEvent.type ?? '').trim().toLowerCase()
    const data = rawEvent.data && typeof rawEvent.data === 'object' ? rawEvent.data : {}

    if (eventType === 'started') {
      const nextStatus = normalizeNagagiAnalysisStatus(data.analysisStatus || 'RUNNING')
      setState({
        analysisStatus: nextStatus,
        lastSeq: nextLastSeq,
        progress: data.progress != null && Number.isFinite(Number(data.progress))
          ? Math.max(0, Math.min(100, Number(data.progress)))
          : (state.progress ?? 0),
        error: null,
        errorKind: null,
      })
      saveRecovery({ lastSeq: nextLastSeq })
      return
    }

    if (eventType === 'progress') {
      const nextProgress = data.progress != null && Number.isFinite(Number(data.progress))
        ? Math.max(0, Math.min(100, Number(data.progress)))
        : state.progress
      const nextStatus = data.analysisStatus
        ? normalizeNagagiAnalysisStatus(data.analysisStatus)
        : (isNagagiSessionActive(state.analysisStatus) ? state.analysisStatus : 'RUNNING')
      setState({
        analysisStatus: nextStatus,
        progress: nextProgress,
        lastSeq: nextLastSeq,
      })
      saveRecovery({ lastSeq: nextLastSeq })
      return
    }

    if (eventType === 'detection_updated') {
      const candidate = data.detectionId != null ? data : data.detection
      const normalized = normalizeNagagiDetection(candidate)
      if (!normalized) {
        setState({ lastSeq: nextLastSeq })
        saveRecovery({ lastSeq: nextLastSeq })
        return
      }
      const prevDetections = state.detections
      const nextDetections = upsertDetection(prevDetections, normalized)
      const nextRowErrors = { ...state.rowErrors }
      if (normalized.recordStatus === 'EXITED' && nextRowErrors[normalized.detectionId]) {
        delete nextRowErrors[normalized.detectionId]
      }
      setState({
        detections: nextDetections,
        rowErrors: nextRowErrors,
        lastSeq: nextLastSeq,
      })
      saveRecovery({ lastSeq: nextLastSeq })

      if (didAnyDetectionBecomeExited(prevDetections, nextDetections)) {
        onOccupancyChanged({
          source: 'nagagi-event-sync',
          sessionId: state.sessionId,
          detectionId: normalized.detectionId,
        })
      }
      return
    }

    if (eventType === 'completed') {
      const nextStatus = normalizeNagagiAnalysisStatus(data.analysisStatus || 'COMPLETED')
      const nextProgress = data.progress != null && Number.isFinite(Number(data.progress))
        ? Math.max(0, Math.min(100, Number(data.progress)))
        : 100
      setState({
        analysisStatus: nextStatus,
        progress: nextProgress,
        lastSeq: nextLastSeq,
        streamConnected: false,
        reconnecting: false,
      })
      saveRecovery({ lastSeq: nextLastSeq })
      return
    }

    if (eventType === 'error') {
      const nextStatus = normalizeNagagiAnalysisStatus(data.analysisStatus || 'FAILED')
      const message = data.message || data.error || '분석 중 서버 오류가 발생했습니다.'
      setState({
        analysisStatus: nextStatus,
        lastSeq: nextLastSeq,
        error: String(message),
        errorKind: 'server',
        streamConnected: false,
        reconnecting: false,
      })
      saveRecovery({ lastSeq: nextLastSeq })
      return
    }

    setState({ lastSeq: nextLastSeq })
    saveRecovery({ lastSeq: nextLastSeq })
  }

  async function refreshSessionStatus(sessionId = state.sessionId, { silent = false } = {}) {
    if (!sessionId) return null
    const gen = storeGeneration
    try {
      const snapshot = await api.getSession(sessionId)
      if (gen !== storeGeneration) return null
      applySessionSnapshot(snapshot, { preserveSeq: true })
      if (isNagagiSessionTerminal(snapshot.analysisStatus)) {
        stopStreamInternal()
        scheduleStatusWatchIfNeeded()
      }
      return snapshot
    } catch (error) {
      if (gen !== storeGeneration || error?.name === 'AbortError') return null
      const kind = extractErrorKind(error)
      if (kind === 'session_expired') {
        stopStreamInternal()
        clearStatusWatchTimer()
        clearRecovery()
        setState({
          error: describeNagagiError(error),
          errorKind: 'session_expired',
        })
        return null
      }
      if (kind === 'auth_expired') {
        stopStreamInternal()
        clearStatusWatchTimer()
        setState({
          error: describeNagagiError(error),
          errorKind: 'auth_expired',
        })
        return null
      }
      if (!silent) {
        setState({
          error: describeNagagiError(error, '세션 상태를 불러오지 못했습니다.'),
          errorKind: kind,
        })
      }
      return null
    }
  }

  function ensureStream(sessionId) {
    if (!sessionId || !isNagagiSessionActive(state.analysisStatus)) return
    if (streamActive && streamSessionId === sessionId) {
      return
    }
    stopStreamInternal()
    streamSessionId = sessionId
    streamActive = true
    reconnectAttempts = 0
    void runStreamLoop(storeGeneration, sessionId)
  }

  async function runStreamLoop(gen, sessionId) {
    if (gen !== storeGeneration || !streamActive || streamSessionId !== sessionId) return

    const controller = new AbortController()
    streamController = controller
    setState({ streamConnected: true, reconnecting: false })

    let streamError = null
    try {
      await api.streamEvents(sessionId, {
        afterSeq: state.lastSeq,
        signal: controller.signal,
        onEvent: (event) => {
          if (gen !== storeGeneration || streamSessionId !== sessionId) return
          reconnectAttempts = 0
          handleStreamEvent(event)
        },
      })
    } catch (error) {
      streamError = error
    } finally {
      if (streamController === controller) {
        streamController = null
      }
    }

    if (gen !== storeGeneration || !streamActive || streamSessionId !== sessionId) {
      return
    }

    if (streamError?.name === 'AbortError') {
      setState({ streamConnected: false, reconnecting: false })
      return
    }

    if (streamError) {
      const kind = extractErrorKind(streamError)
      if (kind === 'auth_expired' || kind === 'session_expired') {
        streamActive = false
        streamSessionId = null
        if (kind === 'session_expired') {
          clearRecovery()
        }
        setState({
          streamConnected: false,
          reconnecting: false,
          error: describeNagagiError(streamError),
          errorKind: kind,
        })
        return
      }
    }

    if (isNagagiSessionTerminal(state.analysisStatus)) {
      streamActive = false
      streamSessionId = null
      setState({ streamConnected: false, reconnecting: false })
      if (isNagagiSessionCompleted(state.analysisStatus)) {
        await refreshSessionStatus(sessionId, { silent: true })
        scheduleStatusWatchIfNeeded()
      }
      return
    }

    // 스트림이 조기 종료되거나 통신 오류가 난 경우, 서버 상태를 먼저 확인하고 필요하면 afterSeq로 재연결
    const latestSnapshot = await refreshSessionStatus(sessionId, { silent: true })
    if (gen !== storeGeneration || !streamActive || streamSessionId !== sessionId) {
      return
    }
    if (latestSnapshot && isNagagiSessionTerminal(latestSnapshot.analysisStatus)) {
      streamActive = false
      streamSessionId = null
      setState({ streamConnected: false, reconnecting: false })
      scheduleStatusWatchIfNeeded()
      return
    }
    if (state.errorKind === 'auth_expired' || state.errorKind === 'session_expired') {
      streamActive = false
      streamSessionId = null
      setState({ streamConnected: false, reconnecting: false })
      return
    }

    if (reconnectAttempts >= maxReconnectAttempts) {
      streamActive = false
      streamSessionId = null
      setState({
        streamConnected: false,
        reconnecting: false,
        error: streamError
          ? describeNagagiError(streamError, '실시간 이벤트 연결이 끊어졌습니다.')
          : '실시간 이벤트 연결이 종료되었습니다. 페이지를 새로고침하거나 다시 확인해 주세요.',
        errorKind: streamError ? extractErrorKind(streamError) : 'network',
      })
      return
    }

    const delayMs = Math.min(reconnectMaxMs, reconnectBaseMs * (2 ** reconnectAttempts))
    reconnectAttempts += 1
    setState({ streamConnected: false, reconnecting: true })
    reconnectTimerId = setTimer(() => {
      reconnectTimerId = null
      void runStreamLoop(gen, sessionId)
    }, delayMs)
  }

  function switchScope(nextScopeKey) {
    storeGeneration += 1
    stopStreamInternal()
    clearStatusWatchTimer()
    activeUploadPromise = null
    activeSyncPromise = null
    activeSyncScopeKey = null
    seenSeqs.clear()
    playbackState = { playbackTimeMs: 0, paused: true }
    state = createInitialState(nextScopeKey)
    emit()
  }

  async function syncWithServer(scope = {}) {
    const nextScopeKey = buildScopeKey(scope)
    if (state.scopeKey && state.scopeKey !== nextScopeKey) {
      switchScope(nextScopeKey)
    } else if (!state.scopeKey) {
      state = { ...state, scopeKey: nextScopeKey }
    }

    // 업로드가 진행 중인 동안 페이지에 복귀하면 업로드를 덮어쓰지 않고 유지한다.
    if (state.uploading) {
      return state
    }

    if (activeSyncPromise && activeSyncScopeKey === nextScopeKey) {
      return activeSyncPromise
    }

    const gen = storeGeneration
    activeSyncScopeKey = nextScopeKey
    setState({ syncing: true })

    const promise = (async () => {
      try {
        if (state.sessionId) {
          const snapshot = await refreshSessionStatus(state.sessionId, { silent: false })
          if (gen !== storeGeneration) return state
          if (snapshot && isNagagiSessionActive(snapshot.analysisStatus)) {
            ensureStream(snapshot.sessionId)
          } else if (snapshot && isNagagiSessionCompleted(snapshot.analysisStatus)) {
            scheduleStatusWatchIfNeeded()
          }
          return state
        }

        const saved = readRecovery(nextScopeKey)
        const latest = await api.getLatestSession()
        if (gen !== storeGeneration) return state

        if (latest) {
          let fullSession = latest
          if (!Array.isArray(latest.detections)) {
            try {
              fullSession = await api.getSession(latest.sessionId)
            } catch (detailError) {
              if (gen !== storeGeneration) return state
              const detailKind = extractErrorKind(detailError)
              if (detailKind === 'auth_expired' || detailKind === 'session_expired') {
                if (detailKind === 'session_expired') clearRecovery(nextScopeKey)
                setState({
                  error: describeNagagiError(detailError),
                  errorKind: detailKind,
                })
                return state
              }
            }
          }
          if (gen !== storeGeneration) return state

          if (saved && saved.sessionId === fullSession.sessionId) {
            playbackState = {
              playbackTimeMs: saved.playbackTimeMs,
              paused: saved.paused,
            }
          } else {
            playbackState = { playbackTimeMs: 0, paused: true }
          }

          applySessionSnapshot(fullSession, { preserveSeq: false })
          if (isNagagiSessionActive(fullSession.analysisStatus)) {
            ensureStream(fullSession.sessionId)
          } else if (isNagagiSessionCompleted(fullSession.analysisStatus)) {
            scheduleStatusWatchIfNeeded()
          }
          return state
        }

        // latest가 204(없음)인데 저장된 세션 ID가 있다면 1회 조회해 복구 또는 만료 안내
        if (saved?.sessionId) {
          try {
            const recovered = await api.getSession(saved.sessionId)
            if (gen !== storeGeneration) return state
            playbackState = {
              playbackTimeMs: saved.playbackTimeMs,
              paused: saved.paused,
            }
            applySessionSnapshot(recovered, { preserveSeq: false })
            if (isNagagiSessionActive(recovered.analysisStatus)) {
              ensureStream(recovered.sessionId)
            } else if (isNagagiSessionCompleted(recovered.analysisStatus)) {
              scheduleStatusWatchIfNeeded()
            }
            return state
          } catch (recoverError) {
            if (gen !== storeGeneration) return state
            const kind = extractErrorKind(recoverError)
            if (kind === 'session_expired') {
              clearRecovery(nextScopeKey)
              setState({
                error: describeNagagiError(recoverError),
                errorKind: 'session_expired',
              })
              return state
            }
            setState({
              error: describeNagagiError(recoverError),
              errorKind: kind,
            })
            return state
          }
        }

        return state
      } catch (error) {
        if (gen !== storeGeneration || error?.name === 'AbortError') return state
        const kind = extractErrorKind(error)
        setState({
          error: describeNagagiError(error, '최근 나가기 세션을 확인하지 못했습니다.'),
          errorKind: kind,
        })
        return state
      } finally {
        if (activeSyncPromise === promise) {
          activeSyncPromise = null
          activeSyncScopeKey = null
        }
        if (gen === storeGeneration) {
          setState({ syncing: false })
        }
      }
    })()

    activeSyncPromise = promise
    return promise
  }

  async function startAnalysis(file) {
    if (!file) {
      setState({
        error: '분석할 출구 영상을 선택해 주세요.',
        errorKind: 'validation',
      })
      return null
    }
    if (state.uploading && activeUploadPromise) {
      return activeUploadPromise
    }
    if (isNagagiSessionActive(state.analysisStatus)) {
      return null
    }

    stopStreamInternal()
    clearStatusWatchTimer()
    seenSeqs.clear()
    playbackState = { playbackTimeMs: 0, paused: true }

    const gen = storeGeneration
    const requestId = api.createRequestId()

    setState({
      sessionId: null,
      analysisStatus: 'UPLOADING',
      progress: 0,
      lastSeq: 0,
      mediaUrl: '',
      detections: [],
      selectedFileName: file.name || '',
      selectedFileSize: Number(file.size) || 0,
      uploading: true,
      canceling: false,
      streamConnected: false,
      reconnecting: false,
      exitingIds: [],
      rowErrors: {},
      error: null,
      errorKind: null,
    })

    const promise = (async () => {
      try {
        const created = await api.createSession({ file, requestId })
        if (gen !== storeGeneration) return null

        setState({
          sessionId: created.sessionId,
          analysisStatus: created.analysisStatus,
          progress: created.progress ?? 0,
          lastSeq: created.lastSeq ?? 0,
          mediaUrl: created.mediaUrl,
          detections: Array.isArray(created.detections) ? created.detections : [],
          uploading: false,
          error: null,
          errorKind: null,
          lastSyncedAt: now(),
        })

        saveRecovery({
          sessionId: created.sessionId,
          lastSeq: created.lastSeq ?? 0,
          playbackTimeMs: 0,
          paused: true,
        })

        if (isNagagiSessionActive(created.analysisStatus)) {
          ensureStream(created.sessionId)
        } else if (isNagagiSessionCompleted(created.analysisStatus)) {
          await refreshSessionStatus(created.sessionId, { silent: true })
          scheduleStatusWatchIfNeeded()
        }
        return created
      } catch (error) {
        if (gen !== storeGeneration) return null
        const kind = extractErrorKind(error)
        setState({
          analysisStatus: 'FAILED',
          uploading: false,
          error: describeNagagiError(error, '영상을 업로드하지 못했습니다.'),
          errorKind: kind,
        })
        return null
      } finally {
        if (activeUploadPromise === promise) {
          activeUploadPromise = null
        }
      }
    })()

    activeUploadPromise = promise
    return promise
  }

  async function cancelAnalysis() {
    if (!state.sessionId || state.canceling || !isNagagiSessionActive(state.analysisStatus)) {
      return null
    }
    const targetSessionId = state.sessionId
    const gen = storeGeneration
    setState({ canceling: true, error: null, errorKind: null })

    try {
      const result = await api.cancelSession(targetSessionId)
      if (gen !== storeGeneration) return null
      stopStreamInternal()
      clearStatusWatchTimer()

      if (result) {
        applySessionSnapshot(result, { preserveSeq: true })
      } else {
        setState({
          analysisStatus: 'CANCELED',
          streamConnected: false,
          reconnecting: false,
        })
        await refreshSessionStatus(targetSessionId, { silent: true })
      }
      return state
    } catch (error) {
      if (gen !== storeGeneration) return null
      const kind = extractErrorKind(error)
      setState({
        error: describeNagagiError(error, '분석 중단을 처리하지 못했습니다.'),
        errorKind: kind,
      })
      return null
    } finally {
      if (gen === storeGeneration) {
        setState({ canceling: false })
      }
    }
  }

  async function exitDetection(detectionId) {
    if (!state.sessionId || !detectionId) return null
    const id = String(detectionId)
    if (state.exitingIds.includes(id)) {
      return null
    }

    const target = state.detections.find((item) => item.detectionId === id)
    if (!canExecuteNagagiExit(target)) {
      return null
    }

    const targetSessionId = state.sessionId
    const gen = storeGeneration
    const requestId = api.createRequestId()

    setState((prev) => {
      const nextRowErrors = { ...prev.rowErrors }
      delete nextRowErrors[id]
      return {
        exitingIds: [...prev.exitingIds, id],
        rowErrors: nextRowErrors,
      }
    })

    try {
      // 서버가 반환한 최신 detection 객체만 반영한다. (결제 상태를 임의로 PAID로 바꾸지 않는다.)
      const updated = await api.exitDetection(targetSessionId, id, { requestId })
      if (gen !== storeGeneration || state.sessionId !== targetSessionId) return null

      setState((prev) => ({
        detections: upsertDetection(prev.detections, updated),
      }))

      onOccupancyChanged({
        source: 'nagagi-admin-exit',
        sessionId: targetSessionId,
        detectionId: id,
        recordId: updated.recordId,
      })
      scheduleStatusWatchIfNeeded()
      return updated
    } catch (error) {
      if (gen !== storeGeneration || state.sessionId !== targetSessionId) return null
      const kind = extractErrorKind(error)
      const message = describeNagagiError(error, '출차 처리를 완료하지 못했습니다.')

      setState((prev) => ({
        rowErrors: { ...prev.rowErrors, [id]: message },
        ...(kind === 'auth_expired' || kind === 'session_expired'
          ? { error: message, errorKind: kind }
          : {}),
      }))

      if (error instanceof NagagiApiError && error.status === 409) {
        // 출차 중이 아닌 상태로 변경된 경우 서버 최신 상태로 동기화
        await refreshSessionStatus(targetSessionId, { silent: true })
      } else if (kind === 'session_expired') {
        clearRecovery()
      }
      return null
    } finally {
      if (gen === storeGeneration) {
        setState((prev) => ({
          exitingIds: prev.exitingIds.filter((item) => item !== id),
        }))
      }
    }
  }

  function attachPage(scope = {}) {
    mountedCount += 1
    void syncWithServer(scope)
    scheduleStatusWatchIfNeeded()
  }

  function detachPage() {
    // 페이지 unmount 시에는 UI 구독과 완료 후 상태 갱신 타이머만 정리한다.
    // 업로드, NDJSON 스트림, cancel API, store 초기화는 절대 실행하지 않는다.
    mountedCount = Math.max(0, mountedCount - 1)
    if (mountedCount === 0) {
      clearStatusWatchTimer()
    }
  }

  function recordPlaybackState({ playbackTimeMs, paused } = {}) {
    const nextTime = Number.isFinite(Number(playbackTimeMs))
      ? Math.max(0, Math.floor(Number(playbackTimeMs)))
      : playbackState.playbackTimeMs
    const nextPaused = typeof paused === 'boolean' ? paused : playbackState.paused
    playbackState = { playbackTimeMs: nextTime, paused: nextPaused }
    if (state.sessionId) {
      saveRecovery({ playbackTimeMs: nextTime, paused: nextPaused })
    }
  }

  function getPlaybackState() {
    return { ...playbackState }
  }

  function clearError() {
    setState({ error: null, errorKind: null })
  }

  function reset({ clearStorage = true } = {}) {
    const prevScopeKey = state.scopeKey
    storeGeneration += 1
    stopStreamInternal()
    clearStatusWatchTimer()
    activeUploadPromise = null
    activeSyncPromise = null
    activeSyncScopeKey = null
    seenSeqs.clear()
    playbackState = { playbackTimeMs: 0, paused: true }
    if (clearStorage) {
      clearRecovery(prevScopeKey)
    }
    state = createInitialState('')
    emit()
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    attachPage,
    detachPage,
    syncWithServer,
    refreshSessionStatus,
    startAnalysis,
    cancelAnalysis,
    exitDetection,
    recordPlaybackState,
    getPlaybackState,
    clearError,
    reset,
  }
}
