// 실시간 분석 전용 전역 스토어 코어 (순수 DI 팩토리).
// - 기존 분석하기 V2 / 주차하기 스토어와 완전히 분리된 독립 스토어입니다.
// - 다른 메뉴로 이동해도 서버 분석과 상태 폴링을 유지하며, 명시적 ‘분석 중지’에서만 cancel API를 호출합니다.
// - 복귀·새로고침 시 서버 latest/status/timeline/media API로 진행 상태·영상·타임라인·저장 상태를 복원합니다.
// - 계정(adminId)·지점(branchId)·session_id 단위로 상태를 격리해 혼입을 차단합니다.
// - 재생 중 전체 프레임 데이터를 React state에 반복 복사하지 않고 불변 timeline 인스턴스를 별도 보관합니다.

import {
  cancelLiveAnalysisSession,
  createLiveAnalysisExport,
  createLiveAnalysisSession,
  describeLiveApiError,
  downloadLiveAnalysisExportMp4,
  getLatestLiveAnalysisSession,
  getLiveAnalysisExport,
  getLiveAnalysisSession,
  getLiveAnalysisTimeline,
  saveLiveAnalysisVehicle,
  WOOK_LIVE_POLL_INTERVAL_MS,
  WookLiveAnalysisApiError,
} from '../api/wookLiveAnalysisApi.js'
import {
  createWookLiveTimeline,
  normalizeLocalEntryTimeInput,
} from '../pages/wookLiveAnalysisBuffer.js'

const ACTIVE_SESSION_STATUSES = new Set(['ACCEPTED', 'QUEUED', 'RUNNING', 'ANALYZING'])
const ACTIVE_EXPORT_STATUSES = new Set(['QUEUED', 'RENDERING'])
const PLAYBACK_STORAGE_PREFIX = 'wook-live-analysis-playback:'

function defaultTriggerDownload(blob, filename) {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return
  }
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = filename
  link.rel = 'noopener'
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => {
    URL.revokeObjectURL(objectUrl)
  }, 1000)
}

function initialExportState() {
  return {
    sessionId: null,
    exportId: null,
    status: 'IDLE', // IDLE | REQUESTING | QUEUED | RENDERING | READY | FAILED | EXPIRED
    progress: null,
    downloadUrl: null,
    errorCode: null,
    errorMessage: '',
    downloading: false,
    downloadError: '',
  }
}

function defaultUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
}

function defaultStorage() {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

function initialZoneSeats() {
  return { zoneId: null, status: 'idle', seats: [], error: '' }
}

function initialSnapshotState() {
  return {
    scopeKey: null,
    selection: { floorId: '', zoneId: '' },
    files: { plate: null, parking: null },
    zoneSeats: initialZoneSeats(),
    phase: 'idle', // idle | uploading | running | loading_playback | ready | canceled | expired | error
    session: null,
    timelineSessionId: null,
    timelineDurationMs: 0,
    timelineFrameCount: 0,
    timelineEventCount: 0,
    rowDrafts: {},
    exportState: initialExportState(),
    sync: { loading: false, notice: '' },
    cancel: { pending: false, error: '' },
    inputError: '',
    errorCode: null,
    errorMessage: '',
    busy: false,
  }
}

function isActiveStatus(status) {
  return ACTIVE_SESSION_STATUSES.has(String(status ?? '').toUpperCase())
}

function formatEntryTimeForInput(raw) {
  if (!raw) return ''
  const text = String(raw).trim()
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)/.exec(text)
  return match ? match[1] : ''
}

function syncRowDrafts(prevDrafts, resultRows, { sameSession }) {
  const base = sameSession ? prevDrafts : {}
  const next = {}
  for (const row of resultRows ?? []) {
    const id = row.analysisVehicleId
    if (!id) continue
    const existing = base[id]
    const record = row.record

    const defaultPlate = record?.plateNumber ?? row.plate ?? ''
    const defaultSeatId = record?.seatId != null
      ? String(record.seatId)
      : row.seatIds.length === 1
        ? String(row.seatIds[0])
        : ''
    const defaultEntryTime = record?.entryTime ? formatEntryTimeForInput(record.entryTime) : ''

    if (!existing) {
      next[id] = {
        plateNumber: defaultPlate,
        seatId: defaultSeatId,
        entryTime: defaultEntryTime,
        dirtyPlate: false,
        dirtySeat: false,
        dirtyEntryTime: false,
        saving: false,
        error: '',
        errorCode: '',
      }
    } else {
      next[id] = {
        ...existing,
        plateNumber: record?.plateNumber ?? (existing.dirtyPlate ? existing.plateNumber : (existing.plateNumber || defaultPlate)),
        seatId: record?.seatId != null
          ? String(record.seatId)
          : (existing.dirtySeat ? existing.seatId : (existing.seatId || defaultSeatId)),
        entryTime: record?.entryTime
          ? formatEntryTimeForInput(record.entryTime)
          : (existing.dirtyEntryTime ? existing.entryTime : (existing.entryTime || defaultEntryTime)),
      }
    }
  }
  return next
}

export function createWookLiveAnalysisStore(overrides = {}) {
  const deps = {
    createLiveAnalysisSession,
    getLatestLiveAnalysisSession,
    getLiveAnalysisSession,
    getLiveAnalysisTimeline,
    saveLiveAnalysisVehicle,
    cancelLiveAnalysisSession,
    createLiveAnalysisExport,
    getLiveAnalysisExport,
    downloadLiveAnalysisExportMp4,
    triggerBrowserDownload: defaultTriggerDownload,
    getParkingSeats: async () => [],
    onOccupancyChanged: () => {},
    pollIntervalMs: WOOK_LIVE_POLL_INTERVAL_MS,
    exportPollIntervalMs: WOOK_LIVE_POLL_INTERVAL_MS,
    createRequestId: defaultUuid,
    storage: defaultStorage(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id),
    ...overrides,
  }

  let state = initialSnapshotState()
  const listeners = new Set()

  // 대량 프레임·이벤트가 담긴 불변 timeline 인스턴스는 React state 밖에서 보관합니다.
  let timelineInstance = null
  const playbackCache = new Map() // `${scopeKey}:${sessionId}` -> { timeMs, paused, ended }

  let generation = 0
  let uploadController = null
  let pendingCreation = null
  let pollController = null
  let pollTimer = null
  let pollingSessionId = null
  let timelineController = null
  let timelineLoadingSessionId = null
  let zoneSeatController = null
  let zoneSeatSeq = 0
  let syncPromise = null
  let syncScopeKey = null
  let exportCreateController = null
  let exportPollController = null
  let exportPollTimer = null
  let exportPollingKey = null
  let exportPollingAllowed = true
  let exportDownloading = false
  const savingIds = new Set()

  function emit() {
    for (const listener of listeners) listener()
  }

  function computeBusy(s) {
    return Boolean(
      pendingCreation
      || uploadController
      || s.cancel.pending
      || s.phase === 'uploading'
      || s.phase === 'running'
      || s.phase === 'loading_playback',
    )
  }

  function setState(updater) {
    const raw = typeof updater === 'function' ? updater(state) : updater
    if (raw === state) return
    const nextBusy = computeBusy(raw)
    state = raw.busy === nextBusy ? raw : { ...raw, busy: nextBusy }
    emit()
  }

  function subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function getSnapshot() {
    return state
  }

  function stopPolling() {
    if (pollTimer !== null) {
      deps.clearTimer(pollTimer)
      pollTimer = null
    }
    if (pollController) {
      pollController.abort()
      pollController = null
    }
    pollingSessionId = null
  }

  function stopTimelineFetch() {
    if (timelineController) {
      timelineController.abort()
      timelineController = null
    }
    timelineLoadingSessionId = null
  }

  function stopZoneSeats() {
    if (zoneSeatController) {
      zoneSeatController.abort()
      zoneSeatController = null
    }
  }

  /**
   * 분석 영상 생성 상태 폴링만 정리합니다.
   * 페이지 이탈 시 호출되며 기존 분석 작업이나 서버 생성 작업은 취소하지 않습니다.
   */
  function stopExportPolling({ disallowAutoStart = true } = {}) {
    if (disallowAutoStart) exportPollingAllowed = false
    if (exportPollTimer !== null) {
      deps.clearTimer(exportPollTimer)
      exportPollTimer = null
    }
    if (exportPollController) {
      exportPollController.abort()
      exportPollController = null
    }
    exportPollingKey = null
  }

  function stopExportRequests() {
    stopExportPolling({ disallowAutoStart: false })
    if (exportCreateController) {
      exportCreateController.abort()
      exportCreateController = null
    }
    exportDownloading = false
  }

  function playbackKey(sessionId, scope = state.scopeKey) {
    if (!sessionId) return null
    return `${scope ?? 'anon'}:${String(sessionId).trim()}`
  }

  /**
   * 재생 위치와 일시정지 상태를 세션 단위로 기록합니다.
   * 프레임 루프 중 React 페이지 리렌더를 막기 위해 emit()을 호출하지 않습니다.
   */
  function recordPlaybackState(sessionId, patch) {
    const key = playbackKey(sessionId)
    if (!key) return
    const prev = playbackCache.get(key) ?? { timeMs: 0, paused: true, ended: false }
    const next = {
      timeMs: typeof patch?.timeMs === 'number' && Number.isFinite(patch.timeMs) && patch.timeMs >= 0
        ? patch.timeMs
        : prev.timeMs,
      paused: typeof patch?.paused === 'boolean' ? patch.paused : prev.paused,
      ended: typeof patch?.ended === 'boolean' ? patch.ended : prev.ended,
    }
    playbackCache.set(key, next)
    if (deps.storage) {
      try {
        deps.storage.setItem(`${PLAYBACK_STORAGE_PREFIX}${key}`, JSON.stringify(next))
      } catch {
        // 스토리지 용량·보안 정책 오류는 재생 동작에 영향을 주지 않습니다.
      }
    }
  }

  function getPlaybackState(sessionId) {
    const key = playbackKey(sessionId)
    if (!key) return { timeMs: 0, paused: true, ended: false }
    if (playbackCache.has(key)) {
      return { ...playbackCache.get(key) }
    }
    if (deps.storage) {
      try {
        const raw = deps.storage.getItem(`${PLAYBACK_STORAGE_PREFIX}${key}`)
        if (raw) {
          const parsed = JSON.parse(raw)
          const restored = {
            timeMs: typeof parsed?.timeMs === 'number' && Number.isFinite(parsed.timeMs) && parsed.timeMs >= 0
              ? parsed.timeMs
              : 0,
            paused: typeof parsed?.paused === 'boolean' ? parsed.paused : true,
            ended: typeof parsed?.ended === 'boolean' ? parsed.ended : false,
          }
          playbackCache.set(key, restored)
          return { ...restored }
        }
      } catch {
        // 파싱 실패 시 기본값 반환
      }
    }
    return { timeMs: 0, paused: true, ended: false }
  }

  function clearPlaybackState(sessionId) {
    const key = playbackKey(sessionId)
    if (!key) return
    playbackCache.delete(key)
    if (deps.storage) {
      try {
        deps.storage.removeItem(`${PLAYBACK_STORAGE_PREFIX}${key}`)
      } catch {
        // 무시
      }
    }
  }

  function getTimeline(sessionId = state.session?.sessionId) {
    if (!sessionId || !timelineInstance) return null
    return timelineInstance.sessionId === String(sessionId).trim() ? timelineInstance : null
  }

  function reset() {
    generation += 1
    if (pendingCreation) {
      pendingCreation.cancelRequested = true
      pendingCreation = null
    }
    if (uploadController) {
      uploadController.abort()
      uploadController = null
    }
    stopPolling()
    stopTimelineFetch()
    stopZoneSeats()
    stopExportRequests()
    exportPollingAllowed = true
    savingIds.clear()
    playbackCache.clear()
    syncPromise = null
    syncScopeKey = null
    timelineInstance = null
    state = initialSnapshotState()
    emit()
  }

  function setScope(adminId, branchId) {
    if (adminId == null || branchId == null) return null
    const nextKey = `${String(adminId).trim()}:${String(branchId).trim()}`
    if (state.scopeKey && state.scopeKey !== nextKey) {
      reset()
    }
    if (state.scopeKey !== nextKey) {
      setState((prev) => ({ ...prev, scopeKey: nextKey }))
    }
    return nextKey
  }

  function setSelection(patch) {
    setState((prev) => ({
      ...prev,
      selection: { ...prev.selection, ...patch },
      inputError: '',
    }))
  }

  function setVideoFile(kind, file) {
    if (kind !== 'plate' && kind !== 'parking') return
    setState((prev) => ({
      ...prev,
      files: { ...prev.files, [kind]: file ?? null },
      inputError: '',
    }))
  }

  function updateRowDraft(analysisVehicleId, field, value) {
    if (!analysisVehicleId) return
    setState((prev) => {
      const current = prev.rowDrafts[analysisVehicleId] ?? {
        plateNumber: '',
        seatId: '',
        entryTime: '',
        dirtyPlate: false,
        dirtySeat: false,
        dirtyEntryTime: false,
        saving: false,
        error: '',
        errorCode: '',
      }
      const nextDraft = { ...current, [field]: value, error: '', errorCode: '' }
      if (field === 'plateNumber') nextDraft.dirtyPlate = true
      if (field === 'seatId') nextDraft.dirtySeat = true
      if (field === 'entryTime') nextDraft.dirtyEntryTime = true
      return {
        ...prev,
        rowDrafts: { ...prev.rowDrafts, [analysisVehicleId]: nextDraft },
      }
    })
  }

  async function loadZoneSeats(zoneId, { force = false } = {}) {
    const normalized = zoneId != null && String(zoneId).trim() !== '' ? String(zoneId).trim() : null
    if (!normalized) {
      stopZoneSeats()
      setState((prev) => ({ ...prev, zoneSeats: initialZoneSeats() }))
      return null
    }
    if (!force && state.zoneSeats.zoneId === normalized && (state.zoneSeats.status === 'loading' || state.zoneSeats.status === 'loaded')) {
      return state.zoneSeats.seats
    }

    stopZoneSeats()
    const seq = ++zoneSeatSeq
    const controller = new AbortController()
    zoneSeatController = controller

    setState((prev) => ({
      ...prev,
      zoneSeats: {
        zoneId: normalized,
        status: 'loading',
        seats: prev.zoneSeats.zoneId === normalized ? prev.zoneSeats.seats : [],
        error: '',
      },
    }))

    try {
      const items = await deps.getParkingSeats(Number(normalized) || normalized, controller.signal)
      if (controller.signal.aborted || seq !== zoneSeatSeq) return null
      if (!Array.isArray(items)) throw new Error('주차면 목록 형식이 올바르지 않습니다.')
      setState((prev) => ({
        ...prev,
        zoneSeats: { zoneId: normalized, status: 'loaded', seats: items, error: '' },
      }))
      return items
    } catch (error) {
      if (controller.signal.aborted || seq !== zoneSeatSeq) return null
      setState((prev) => ({
        ...prev,
        zoneSeats: {
          zoneId: normalized,
          status: 'error',
          seats: prev.zoneSeats.zoneId === normalized ? prev.zoneSeats.seats : [],
          error: describeLiveApiError(error),
        },
      }))
      return null
    } finally {
      if (zoneSeatController === controller) zoneSeatController = null
    }
  }

  async function loadTimelineForCompletedSession(session, token) {
    const sid = session.sessionId
    if (!sid) return null
    if (timelineInstance && timelineInstance.sessionId === sid) {
      if (session.mediaUrl) {
        setState((prev) => ({
          ...prev,
          phase: 'ready',
          timelineSessionId: sid,
          timelineDurationMs: timelineInstance.durationMs || session.durationMs || 0,
          timelineFrameCount: timelineInstance.frameCount,
          timelineEventCount: timelineInstance.eventCount,
          errorCode: null,
          errorMessage: '',
        }))
      } else {
        setState((prev) => ({
          ...prev,
          phase: 'error',
          errorCode: 'MISSING_MEDIA_URL',
          errorMessage: '분석은 완료되었지만 원본 재생 영상 경로(media_url)가 없습니다.',
        }))
      }
      return timelineInstance
    }

    if (timelineLoadingSessionId === sid && timelineController) {
      return null
    }

    if (!session.mediaUrl) {
      setState((prev) => ({
        ...prev,
        phase: 'error',
        errorCode: 'MISSING_MEDIA_URL',
        errorMessage: '분석은 완료되었지만 원본 재생 영상 경로(media_url)가 없습니다.',
      }))
      return null
    }

    stopTimelineFetch()
    const controller = new AbortController()
    timelineController = controller
    timelineLoadingSessionId = sid

    setState((prev) => ({
      ...prev,
      phase: 'loading_playback',
      errorCode: null,
      errorMessage: '',
    }))

    try {
      const rawTimeline = await deps.getLiveAnalysisTimeline(sid, {
        timelineUrl: session.timelineUrl,
        signal: controller.signal,
      })
      if (controller.signal.aborted || token !== generation || state.session?.sessionId !== sid) {
        return null
      }
      const built = createWookLiveTimeline({
        ...rawTimeline,
        session_id: rawTimeline.session_id ?? sid,
        duration_ms: rawTimeline.duration_ms ?? session.durationMs ?? null,
      })
      timelineInstance = built
      setState((prev) => ({
        ...prev,
        phase: 'ready',
        timelineSessionId: sid,
        timelineDurationMs: built.durationMs || session.durationMs || 0,
        timelineFrameCount: built.frameCount,
        timelineEventCount: built.eventCount,
        errorCode: null,
        errorMessage: '',
      }))
      return built
    } catch (error) {
      if (controller.signal.aborted || token !== generation || state.session?.sessionId !== sid) {
        return null
      }
      const expired = Boolean(error instanceof WookLiveAnalysisApiError && error.expired)
      setState((prev) => ({
        ...prev,
        phase: expired ? 'expired' : 'error',
        errorCode: error?.code ?? 'TIMELINE_ERROR',
        errorMessage: describeLiveApiError(error),
      }))
      return null
    } finally {
      if (timelineController === controller) {
        timelineController = null
        timelineLoadingSessionId = null
      }
    }
  }

  function applySessionSnapshot(session, token, { expectedBranchId = null } = {}) {
    if (token !== generation) return
    if (expectedBranchId != null && session.branchId != null && String(session.branchId) !== String(expectedBranchId)) {
      return
    }

    const sameSession = state.session?.sessionId === session.sessionId
    if (!sameSession) {
      timelineInstance = null
      stopTimelineFetch()
      stopExportRequests()
    }

    const nextSelection = {
      floorId: session.floorId ?? state.selection.floorId,
      zoneId: session.zoneId ?? state.selection.zoneId,
    }
    const nextDrafts = syncRowDrafts(state.rowDrafts, session.resultRows, { sameSession })

    let nextPhase = 'running'
    let nextErrorCode = null
    let nextErrorMessage = ''

    if (session.status === 'COMPLETED') {
      const hasTimeline = Boolean(timelineInstance && timelineInstance.sessionId === session.sessionId)
      nextPhase = hasTimeline && session.mediaUrl ? 'ready' : 'loading_playback'
    } else if (session.status === 'CANCELED') {
      nextPhase = 'canceled'
    } else if (session.status === 'EXPIRED') {
      nextPhase = 'expired'
      nextErrorCode = session.error?.code ?? 'SESSION_EXPIRED'
      nextErrorMessage = session.error?.message ?? '세션 보관 기간이 만료되었습니다. 새 분석을 시작해 주세요.'
    } else if (session.status === 'FAILED') {
      nextPhase = 'error'
      nextErrorCode = session.error?.code ?? 'ANALYSIS_FAILED'
      nextErrorMessage = session.error?.message ?? '서버 분석 중 오류가 발생했습니다.'
    }

    setState((prev) => ({
      ...prev,
      selection: nextSelection,
      session,
      phase: nextPhase,
      timelineSessionId: sameSession ? prev.timelineSessionId : null,
      timelineDurationMs: sameSession ? prev.timelineDurationMs : (session.durationMs ?? 0),
      timelineFrameCount: sameSession ? prev.timelineFrameCount : 0,
      timelineEventCount: sameSession ? prev.timelineEventCount : 0,
      rowDrafts: nextDrafts,
      exportState: sameSession ? prev.exportState : initialExportState(),
      errorCode: nextErrorCode,
      errorMessage: nextErrorMessage,
      cancel: { pending: false, error: '' },
    }))

    if (session.zoneId) {
      void loadZoneSeats(session.zoneId)
    }

    if (session.status === 'COMPLETED') {
      stopPolling()
      void loadTimelineForCompletedSession(session, token)
    } else if (!isActiveStatus(session.status)) {
      stopPolling()
    }
  }

  function ensurePolling(sessionId, token, expectedBranchId = null) {
    if (!sessionId || token !== generation) return
    if (pollingSessionId === sessionId && (pollController || pollTimer !== null)) return
    stopPolling()
    pollingSessionId = sessionId

    const pollOnce = async () => {
      if (token !== generation || pollingSessionId !== sessionId) return
      pollTimer = null
      const controller = new AbortController()
      pollController = controller

      try {
        const snapshot = await deps.getLiveAnalysisSession(sessionId, { signal: controller.signal })
        if (pollController === controller) pollController = null
        if (controller.signal.aborted || token !== generation || pollingSessionId !== sessionId) return
        if (snapshot.sessionId !== sessionId) return

        applySessionSnapshot(snapshot, token, { expectedBranchId })

        if (isActiveStatus(snapshot.status) && token === generation && pollingSessionId === sessionId) {
          pollTimer = deps.setTimer(() => {
            void pollOnce()
          }, deps.pollIntervalMs)
        }
      } catch (error) {
        if (pollController === controller) pollController = null
        if (controller.signal.aborted || token !== generation || pollingSessionId !== sessionId) return
        stopPolling()
        const expired = Boolean(error instanceof WookLiveAnalysisApiError && error.expired)
        setState((prev) => ({
          ...prev,
          phase: expired ? 'expired' : 'error',
          errorCode: error?.code ?? 'POLL_ERROR',
          errorMessage: describeLiveApiError(error),
        }))
      }
    }

    void pollOnce()
  }

  /**
   * 화면 진입·복귀·새로고침 시 서버의 최근 세션을 복원합니다.
   * - 진행 중인 로컬 업로드나 중지 요청은 덮어쓰지 않습니다.
   * - 계정·지점이 바뀌면 이전 상태를 완전히 비우고 새로 동기화합니다.
   */
  async function syncWithServer({ adminId, branchId } = {}) {
    if (adminId == null || branchId == null) return null
    const key = setScope(adminId, branchId)
    if (!key) return null

    if (pendingCreation || uploadController || state.cancel.pending) {
      return state.session
    }

    if (syncPromise && syncScopeKey === key) return syncPromise

    const token = generation
    syncScopeKey = key
    const job = (async () => {
      setState((prev) => ({ ...prev, sync: { loading: true, notice: '' } }))
      try {
        const latest = await deps.getLatestLiveAnalysisSession(branchId)
        if (state.scopeKey !== key || token !== generation || pendingCreation || uploadController || state.cancel.pending) {
          return state.session
        }

        if (latest === null) {
          const hadSession = Boolean(state.session)
          stopPolling()
          stopTimelineFetch()
          stopExportRequests()
          timelineInstance = null
          setState((prev) => ({
            ...prev,
            phase: 'idle',
            session: null,
            timelineSessionId: null,
            timelineDurationMs: 0,
            timelineFrameCount: 0,
            timelineEventCount: 0,
            rowDrafts: {},
            exportState: initialExportState(),
            errorCode: null,
            errorMessage: '',
            sync: {
              loading: false,
              notice: hadSession ? '서버 보관 기간이 만료되었거나 최근 실시간 분석 세션이 없습니다.' : '',
            },
          }))
          return null
        }

        if (latest.branchId != null && String(latest.branchId) !== String(branchId)) {
          setState((prev) => ({ ...prev, sync: { loading: false, notice: '' } }))
          return null
        }

        setState((prev) => ({ ...prev, sync: { loading: false, notice: '' } }))
        applySessionSnapshot(latest, token, { expectedBranchId: branchId })

        if (isActiveStatus(latest.status) && token === generation) {
          ensurePolling(latest.sessionId, token, branchId)
        }
        return latest
      } catch (error) {
        if (state.scopeKey !== key || token !== generation) return null
        const expired = Boolean(error instanceof WookLiveAnalysisApiError && error.expired)
        if (expired) {
          stopPolling()
          stopTimelineFetch()
          timelineInstance = null
        }
        setState((prev) => ({
          ...prev,
          phase: expired ? 'expired' : prev.phase,
          errorCode: expired ? (error.code ?? 'SESSION_EXPIRED') : prev.errorCode,
          errorMessage: expired ? describeLiveApiError(error) : prev.errorMessage,
          sync: { loading: false, notice: expired ? '' : `최근 세션 복원 실패: ${describeLiveApiError(error)}` },
        }))
        return null
      } finally {
        if (syncPromise === job) {
          syncPromise = null
          syncScopeKey = null
        }
      }
    })()

    syncPromise = job
    return job
  }

  /**
   * 두 영상으로 새 실시간 분석 세션을 시작합니다.
   * 분석 완료(COMPLETED) + 타임라인 로드 전까지 재생을 활성화하지 않습니다.
   */
  async function startAnalysis({ adminId, branchId, floorId, zoneId } = {}) {
    if (computeBusy(state)) return null
    const targetFloorId = floorId ?? state.selection.floorId
    const targetZoneId = zoneId ?? state.selection.zoneId
    const plateVideo = state.files.plate
    const parkingVideo = state.files.parking

    if (!targetFloorId || !targetZoneId) {
      setState((prev) => ({ ...prev, inputError: '층과 주차구역을 선택해 주세요.' }))
      return null
    }
    if (!plateVideo || !parkingVideo) {
      setState((prev) => ({ ...prev, inputError: '번호판 영상과 주차 영상을 모두 선택해 주세요.' }))
      return null
    }

    if (adminId != null && branchId != null) {
      setScope(adminId, branchId)
    }

    stopPolling()
    stopTimelineFetch()
    stopExportRequests()
    timelineInstance = null
    savingIds.clear()

    const token = ++generation
    const controller = new AbortController()
    uploadController = controller
    const creationRecord = { token, cancelRequested: false }
    pendingCreation = creationRecord

    setState((prev) => ({
      ...prev,
      selection: { floorId: String(targetFloorId), zoneId: String(targetZoneId) },
      phase: 'uploading',
      session: null,
      timelineSessionId: null,
      timelineDurationMs: 0,
      timelineFrameCount: 0,
      timelineEventCount: 0,
      rowDrafts: {},
      exportState: initialExportState(),
      inputError: '',
      errorCode: null,
      errorMessage: '',
      cancel: { pending: false, error: '' },
      sync: { loading: false, notice: '' },
    }))

    try {
      const created = await deps.createLiveAnalysisSession(
        { plateVideo, parkingVideo, zoneId: targetZoneId },
        { signal: controller.signal },
      )
      if (uploadController === controller) uploadController = null
      if (pendingCreation === creationRecord) pendingCreation = null

      if (creationRecord.cancelRequested || token !== generation) {
        void deps.cancelLiveAnalysisSession(created.sessionId).catch(() => {})
        return null
      }

      clearPlaybackState(created.sessionId)
      const initialSession = {
        sessionId: created.sessionId,
        status: created.status,
        stage: 'PLATE',
        branchId: branchId != null ? String(branchId) : null,
        floorId: String(targetFloorId),
        zoneId: String(targetZoneId),
        durationMs: null,
        processedFrames: null,
        totalFrames: null,
        processedUntilMs: null,
        progress: null,
        message: null,
        plateQueueTotal: null,
        plateQueueConsumed: null,
        mediaUrl: null,
        timelineUrl: null,
        resultRows: [],
        error: null,
      }

      setState((prev) => ({
        ...prev,
        phase: 'running',
        session: initialSession,
        errorCode: null,
        errorMessage: '',
      }))

      ensurePolling(created.sessionId, token, branchId)
      return created
    } catch (error) {
      if (uploadController === controller) uploadController = null
      if (pendingCreation === creationRecord) pendingCreation = null
      if (creationRecord.cancelRequested || token !== generation || controller.signal.aborted) {
        return null
      }
      setState((prev) => ({
        ...prev,
        phase: 'error',
        errorCode: error?.code ?? 'UPLOAD_ERROR',
        errorMessage: describeLiveApiError(error),
      }))
      return null
    }
  }

  /**
   * 명시적 ‘분석 중지’ 버튼에서만 호출합니다.
   * 페이지 이동(unmount)에서는 절대 호출하지 않습니다.
   */
  async function cancelAnalysis() {
    if (state.cancel.pending) return null
    const sessionId = state.session?.sessionId ?? null
    const hadUpload = Boolean(pendingCreation || uploadController)
    if (!sessionId && !hadUpload) return null

    const stopToken = ++generation
    stopPolling()
    stopTimelineFetch()

    if (pendingCreation) {
      pendingCreation.cancelRequested = true
    }
    if (uploadController) {
      uploadController.abort()
      uploadController = null
    }

    if (!sessionId) {
      setState((prev) => ({
        ...prev,
        phase: 'canceled',
        cancel: { pending: false, error: '' },
        errorCode: null,
        errorMessage: '',
      }))
      return { canceled: true, hadSession: false }
    }

    setState((prev) => ({
      ...prev,
      cancel: { pending: true, error: '' },
    }))

    try {
      await deps.cancelLiveAnalysisSession(sessionId)
      if (stopToken !== generation) return null
      setState((prev) => ({
        ...prev,
        phase: 'canceled',
        session: prev.session ? { ...prev.session, status: 'CANCELED' } : null,
        cancel: { pending: false, error: '' },
        errorCode: null,
        errorMessage: '',
      }))
      return { canceled: true, hadSession: true, sessionId }
    } catch (error) {
      if (stopToken !== generation) return null
      setState((prev) => ({
        ...prev,
        cancel: { pending: false, error: `분석 중지 요청 실패: ${describeLiveApiError(error)}` },
      }))
      return { canceled: false, hadSession: true, sessionId, error }
    }
  }

  /**
   * 행별 수동 저장.
   * - 완료 전 저장 차단, 요청 중 중복 클릭 차단, Spring 판정 및 expected_version 준수.
   * - 사용자 입력값은 원본 resultRow(plate/seatNos/confidence)를 덮어쓰지 않습니다.
   */
  async function saveVehicleRow(analysisVehicleId) {
    const session = state.session
    if (!session || session.status !== 'COMPLETED') return null
    const row = session.resultRows.find((item) => item.analysisVehicleId === analysisVehicleId)
    if (!row) return null
    if (row.record || row.saveStatus === 'SAVED' || row.saveStatus === 'UPDATED') return null
    if (row.canSave === false) return null
    if (savingIds.has(analysisVehicleId)) return null

    const draft = state.rowDrafts[analysisVehicleId] ?? {
      plateNumber: row.plate ?? '',
      seatId: row.seatIds.length === 1 ? String(row.seatIds[0]) : '',
      entryTime: '',
    }

    const plateNumber = String(draft.plateNumber ?? '').trim()
    const seatId = String(draft.seatId ?? '').trim()
    const normalizedEntryTime = normalizeLocalEntryTimeInput(draft.entryTime)

    let validationError = ''
    if (!plateNumber) validationError = '번호판을 확인해 입력해 주세요.'
    else if (!seatId) validationError = '실제 주차면을 선택해 주세요.'
    else if (!normalizedEntryTime) validationError = '실제 입차 날짜와 시각을 입력해 주세요.'

    if (validationError) {
      setState((prev) => ({
        ...prev,
        rowDrafts: {
          ...prev.rowDrafts,
          [analysisVehicleId]: {
            ...(prev.rowDrafts[analysisVehicleId] ?? draft),
            error: validationError,
            errorCode: 'INVALID_INPUT',
          },
        },
      }))
      return null
    }

    const token = generation
    const sessionId = session.sessionId
    savingIds.add(analysisVehicleId)
    setState((prev) => ({
      ...prev,
      rowDrafts: {
        ...prev.rowDrafts,
        [analysisVehicleId]: {
          ...(prev.rowDrafts[analysisVehicleId] ?? draft),
          saving: true,
          error: '',
          errorCode: '',
        },
      },
    }))

    try {
      const saved = await deps.saveLiveAnalysisVehicle(sessionId, analysisVehicleId, {
        requestId: deps.createRequestId(),
        expectedVersion: row.version,
        plateNumber,
        seatId: Number(seatId),
        entryTime: normalizedEntryTime,
      })

      if (token !== generation || state.session?.sessionId !== sessionId) return null

      setState((prev) => {
        if (!prev.session || prev.session.sessionId !== sessionId) return prev
        const nextRows = prev.session.resultRows.map((item) => (
          item.analysisVehicleId === analysisVehicleId
            ? {
                ...item,
                version: saved.version,
                saveStatus: 'SAVED',
                record: saved.record,
              }
            : item
        ))
        return {
          ...prev,
          session: { ...prev.session, resultRows: nextRows },
          rowDrafts: {
            ...prev.rowDrafts,
            [analysisVehicleId]: {
              ...(prev.rowDrafts[analysisVehicleId] ?? draft),
              plateNumber: saved.record.plateNumber ?? plateNumber,
              seatId: saved.record.seatId != null ? String(saved.record.seatId) : seatId,
              entryTime: saved.record.entryTime ? formatEntryTimeForInput(saved.record.entryTime) : normalizedEntryTime,
              saving: false,
              error: '',
              errorCode: '',
            },
          },
        }
      })
      if (session.zoneId) {
        void loadZoneSeats(session.zoneId, { force: true })
      }
      deps.onOccupancyChanged({
        zoneId: session.zoneId ?? null,
        seatId: saved.record.seatId ?? Number(seatId),
        recordId: saved.record.recordId ?? null,
      })
      return saved
    } catch (error) {
      if (token !== generation || state.session?.sessionId !== sessionId) return null
      setState((prev) => ({
        ...prev,
        rowDrafts: {
          ...prev.rowDrafts,
          [analysisVehicleId]: {
            ...(prev.rowDrafts[analysisVehicleId] ?? draft),
            saving: false,
            error: describeLiveApiError(error),
            errorCode: error?.code ?? 'SAVE_ERROR',
          },
        },
      }))

      // 409 버전/점유 충돌 시 최신 세션 상태와 주차면을 재조회해 version·저장 상태·점유 상태를 동기화합니다.
      if (error instanceof WookLiveAnalysisApiError && error.status === 409) {
        try {
          const refreshed = await deps.getLiveAnalysisSession(sessionId)
          if (token === generation && state.session?.sessionId === sessionId) {
            const conflictMessage = describeLiveApiError(error)
            setState((prev) => {
              const synced = syncRowDrafts(prev.rowDrafts, refreshed.resultRows, { sameSession: true })
              if (synced[analysisVehicleId]) {
                synced[analysisVehicleId] = {
                  ...synced[analysisVehicleId],
                  saving: false,
                  error: conflictMessage,
                  errorCode: error?.code ?? 'CONFLICT',
                }
              }
              return {
                ...prev,
                session: refreshed,
                rowDrafts: synced,
              }
            })
            if (refreshed.zoneId ?? session.zoneId) {
              void loadZoneSeats(refreshed.zoneId ?? session.zoneId, { force: true })
            }
          }
        } catch {
          // 재조회 실패는 원래 409 오류 메시지를 가리지 않습니다.
        }
      }
      return null
    } finally {
      savingIds.delete(analysisVehicleId)
    }
  }

  /**
   * 분석 영상 생성 상태의 비중첩 폴링.
   * 직전 조회가 끝난 뒤에만 다음 타이머를 예약합니다.
   */
  function ensureExportPolling(sessionId, exportId, token) {
    if (!sessionId || !exportId || token !== generation || !exportPollingAllowed) return
    const key = `${sessionId}:${exportId}`
    if (exportPollingKey === key && (exportPollController || exportPollTimer !== null)) return
    stopExportPolling({ disallowAutoStart: false })
    exportPollingKey = key

    const pollOnce = async () => {
      if (token !== generation || exportPollingKey !== key || state.session?.sessionId !== sessionId) return
      exportPollTimer = null
      const controller = new AbortController()
      exportPollController = controller

      try {
        const result = await deps.getLiveAnalysisExport(sessionId, exportId, { signal: controller.signal })
        if (exportPollController === controller) exportPollController = null
        if (controller.signal.aborted || token !== generation || exportPollingKey !== key || state.session?.sessionId !== sessionId) {
          return
        }

        setState((prev) => ({
          ...prev,
          exportState: {
            ...prev.exportState,
            sessionId,
            exportId: result.exportId,
            status: result.status,
            progress: result.progress,
            downloadUrl: result.downloadUrl,
            errorCode: result.error?.code ?? null,
            errorMessage: result.error?.message
              ?? (result.status === 'EXPIRED'
                ? '분석 영상 보관 기간이 만료되었습니다. 다시 생성해 주세요.'
                : result.status === 'FAILED'
                  ? '분석 영상 생성에 실패했습니다.'
                  : ''),
          },
        }))

        if (ACTIVE_EXPORT_STATUSES.has(result.status) && token === generation && exportPollingKey === key) {
          exportPollTimer = deps.setTimer(() => {
            void pollOnce()
          }, deps.exportPollIntervalMs)
        } else {
          exportPollingKey = null
        }
      } catch (error) {
        if (exportPollController === controller) exportPollController = null
        if (controller.signal.aborted || token !== generation || exportPollingKey !== key || state.session?.sessionId !== sessionId) {
          return
        }
        stopExportPolling()
        const expired = Boolean(error instanceof WookLiveAnalysisApiError && error.expired)
        setState((prev) => ({
          ...prev,
          exportState: {
            ...prev.exportState,
            status: expired ? 'EXPIRED' : 'FAILED',
            downloadUrl: null,
            errorCode: error?.code ?? 'EXPORT_POLL_ERROR',
            errorMessage: describeLiveApiError(error),
          },
        }))
      }
    }

    exportPollTimer = deps.setTimer(() => {
      void pollOnce()
    }, deps.exportPollIntervalMs)
  }

  /**
   * 화면 복귀 시 진행 중이던 분석 영상 생성(QUEUED/RENDERING)이 있으면 중복 생성 없이 폴링만 재개합니다.
   */
  function resumeExportPolling() {
    exportPollingAllowed = true
    const sid = state.session?.sessionId
    const exp = state.exportState
    if (!sid || !exp?.exportId || exp.sessionId !== sid) return
    if (!ACTIVE_EXPORT_STATUSES.has(exp.status)) return
    ensureExportPolling(sid, exp.exportId, generation)
  }

  /**
   * 전체 분석 완료 후 사용자가 ‘분석 영상 생성’ 버튼을 명시적으로 눌렀을 때만 호출합니다.
   * - 완료 전 또는 이미 생성 요청·진행 중이면 중복 요청을 차단합니다.
   */
  async function requestAnalysisExport() {
    const session = state.session
    const sid = session?.sessionId
    if (!sid || session.status !== 'COMPLETED') return null
    if (exportCreateController) return null
    if (
      state.exportState.sessionId === sid
      && ['REQUESTING', 'QUEUED', 'RENDERING'].includes(state.exportState.status)
    ) {
      return null
    }

    stopExportPolling({ disallowAutoStart: false })
    exportPollingAllowed = true
    const token = generation
    const controller = new AbortController()
    exportCreateController = controller

    setState((prev) => ({
      ...prev,
      exportState: {
        sessionId: sid,
        exportId: null,
        status: 'REQUESTING',
        progress: null,
        downloadUrl: null,
        errorCode: null,
        errorMessage: '',
        downloading: false,
        downloadError: '',
      },
    }))

    try {
      const created = await deps.createLiveAnalysisExport(sid, { signal: controller.signal })
      if (exportCreateController === controller) exportCreateController = null
      if (controller.signal.aborted || token !== generation || state.session?.sessionId !== sid) {
        return null
      }

      setState((prev) => ({
        ...prev,
        exportState: {
          sessionId: sid,
          exportId: created.exportId,
          status: created.status,
          progress: created.progress,
          downloadUrl: created.downloadUrl,
          errorCode: created.error?.code ?? null,
          errorMessage: created.error?.message ?? '',
          downloading: false,
          downloadError: '',
        },
      }))

      if (ACTIVE_EXPORT_STATUSES.has(created.status)) {
        ensureExportPolling(sid, created.exportId, token)
      }
      return created
    } catch (error) {
      if (exportCreateController === controller) exportCreateController = null
      if (controller.signal.aborted || token !== generation || state.session?.sessionId !== sid) {
        return null
      }
      const expired = Boolean(error instanceof WookLiveAnalysisApiError && error.expired)
      setState((prev) => ({
        ...prev,
        exportState: {
          sessionId: sid,
          exportId: null,
          status: expired ? 'EXPIRED' : 'FAILED',
          progress: null,
          downloadUrl: null,
          errorCode: error?.code ?? 'EXPORT_CREATE_ERROR',
          errorMessage: describeLiveApiError(error),
          downloading: false,
          downloadError: '',
        },
      }))
      return null
    }
  }

  /**
   * 생성 완료(READY)된 서버 MP4를 다운로드합니다.
   * - 원본 영상이 아닌 export download 엔드포인트만 호출하며, 주차 저장 API는 호출하지 않습니다.
   */
  async function downloadAnalysisExport() {
    const sid = state.session?.sessionId
    const exp = state.exportState
    if (!sid || !exp || exp.sessionId !== sid || exp.status !== 'READY' || !exp.exportId || !exp.downloadUrl) {
      return null
    }
    if (exportDownloading) return null

    const token = generation
    exportDownloading = true
    setState((prev) => ({
      ...prev,
      exportState: { ...prev.exportState, downloading: true, downloadError: '' },
    }))

    try {
      const { blob, filename } = await deps.downloadLiveAnalysisExportMp4(sid, exp.exportId, {
        downloadUrl: exp.downloadUrl,
      })
      if (token !== generation || state.session?.sessionId !== sid) return null
      deps.triggerBrowserDownload(blob, filename)
      setState((prev) => ({
        ...prev,
        exportState: { ...prev.exportState, downloading: false, downloadError: '' },
      }))
      return { filename, size: blob.size }
    } catch (error) {
      if (token !== generation || state.session?.sessionId !== sid) return null
      const expired = Boolean(error instanceof WookLiveAnalysisApiError && error.expired)
      setState((prev) => ({
        ...prev,
        exportState: {
          ...prev.exportState,
          status: expired ? 'EXPIRED' : prev.exportState.status,
          downloadUrl: expired ? null : prev.exportState.downloadUrl,
          errorCode: expired ? (error?.code ?? 'EXPORT_EXPIRED') : prev.exportState.errorCode,
          errorMessage: expired ? describeLiveApiError(error) : prev.exportState.errorMessage,
          downloading: false,
          downloadError: expired ? '' : describeLiveApiError(error),
        },
      }))
      return null
    } finally {
      exportDownloading = false
    }
  }

  return {
    subscribe,
    getSnapshot,
    getTimeline,
    getPlaybackState,
    recordPlaybackState,
    setSelection,
    setVideoFile,
    updateRowDraft,
    loadZoneSeats,
    syncWithServer,
    startAnalysis,
    cancelAnalysis,
    saveVehicleRow,
    requestAnalysisExport,
    downloadAnalysisExport,
    stopExportPolling,
    resumeExportPolling,
    reset,
  }
}
