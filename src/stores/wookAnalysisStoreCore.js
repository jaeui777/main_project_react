// 분석하기 V2 전역 스토어 코어(순수 DI 팩토리).
// - 라우트보다 오래 살아 페이지 이동 후에도 업로드·구독·결과를 유지합니다.
// - 로그인 관리자+지점별 한 개의 작업/최근 결과만 유지하며, 로그아웃 시 정리합니다.
// - localStorage/IndexedDB에 분석 결과를 영구 보관하지 않습니다.

import {
  AnalysisApiError,
  assertCommittedSave,
  assertCanceledSession,
  cancelAnalysisSession,
  createAnalysisSession,
  describeApiError,
  followSession,
  getAnalysisSession,
  getAnalysisRecords,
  getLatestAnalysisSession,
  saveAnalysisVehicle,
} from '../api/wookAnalysisApiV2.js'
import {
  initialRun,
  isTerminalSessionStatus,
  normalizeZoneId,
  runReducer,
  validateV2AnalysisOptions,
} from '../pages/wookAnalysisStateV2.js'

function initialZoneSeats() {
  return { zoneId: null, status: 'idle', seats: [], error: '' }
}

function immutableSeats(seats) {
  const freeze = (value) => {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze)
      Object.freeze(value)
    }
    return value
  }
  return freeze(structuredClone(seats))
}

function initialSnapshotState() {
  return {
    scopeKey: null,
    selection: {
      floorId: '',
      zoneId: '',
      parkingEngine: 'geometry',
      vehicleRetentionSec: '',
      plateFrameStep: '',
      plateLostFrames: '',
      plateMaxOcrRuns: '',
    },
    files: { plate: { file: null, url: null }, parking: { file: null, url: null } },
    zoneSeats: initialZoneSeats(),
    run: initialRun(),
    sync: { loading: false, notice: '' },
    records: { sessionId: null, status: 'idle', items: [], error: '' },
    cancel: { pending: false, error: '', notice: '' },
    inputError: '',
    busy: false,
  }
}

export function createWookAnalysisStore(overrides = {}) {
  const deps = {
    createAnalysisSession,
    getLatestAnalysisSession,
    getAnalysisSession,
    followSession,
    saveAnalysisVehicle,
    getAnalysisRecords,
    cancelAnalysisSession,
    getParkingSeats: async () => [],
    notifyParkingOccupancyChanged: () => {},
    createObjectURL: (file) => (typeof URL !== 'undefined' && file ? URL.createObjectURL(file) : null),
    revokeObjectURL: (url) => { if (typeof URL !== 'undefined' && url) URL.revokeObjectURL(url) },
    ...overrides,
  }

  let state = initialSnapshotState()
  const listeners = new Set()

  let uploadController = null
  let streamController = null
  let streamSessionId = null
  let zoneSeatController = null
  let zoneSeatReqSeq = 0
  let syncPromise = null
  let syncScopeKey = null
  const savingVehicles = new Set()
  const cancelledSessions = new Set()
  let generation = 0
  let creation = null
  let cancelTarget = null
  let cancelPromise = null
  let recordsRequest = 0
  let dismissedSessionId = null

  const computeBusy = (run, cancel = state.cancel) => Boolean(creation || uploadController || cancelTarget || cancel.pending || (streamController && !run.finalStatus))
  const isCurrent = (token, sessionId) => token === generation && state.run.sessionId === sessionId && !cancelledSessions.has(sessionId)
  const isCancelledStatus = (status) => ['CANCELLED', 'CANCELED'].includes(String(status ?? '').toUpperCase())

  function emit() {
    for (const listener of listeners) listener()
  }

  function setState(updater) {
    const raw = typeof updater === 'function' ? updater(state) : updater
    if (raw === state) return
    const nextBusy = computeBusy(raw.run, raw.cancel)
    const next = raw.busy === nextBusy ? raw : { ...raw, busy: nextBusy }
    state = next
    emit()
  }

  function refreshBusy() {
    const nextBusy = computeBusy(state.run)
    if (state.busy !== nextBusy) {
      state = { ...state, busy: nextBusy }
      emit()
    }
  }

  function dispatchRun(action) {
    setState((prev) => ({ ...prev, run: runReducer(prev.run, action) }))
  }

  function stopStream() {
    if (streamController) {
      streamController.abort()
      streamController = null
    }
    streamSessionId = null
  }

  function stopUpload() {
    if (uploadController) {
      uploadController.abort()
      uploadController = null
    }
  }

  function stopZoneSeats() {
    if (zoneSeatController) {
      zoneSeatController.abort()
      zoneSeatController = null
    }
  }

  function revokeAllPreviews() {
    deps.revokeObjectURL(state.files.plate.url)
    deps.revokeObjectURL(state.files.parking.url)
  }

  function subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function getSnapshot() {
    return state
  }

  /** 로그아웃 또는 다른 관리자/지점 전환 시 모든 임시 상태·구독·미리보기 URL을 정리합니다. */
  function reset() {
    generation += 1
    recordsRequest += 1
    if (creation) {
      // 접수 중 요청은 응답을 받아 session_id로 취소해야 서버 작업이 고아로 남지 않습니다.
      creation.cancelRequested = true
      creation.cancelToken = null
      uploadController = null
    }
    creation = null
    cancelTarget = null
    cancelPromise = null
    stopUpload()
    stopStream()
    stopZoneSeats()
    savingVehicles.clear()
    syncPromise = null
    syncScopeKey = null
    dismissedSessionId = null
    revokeAllPreviews()
    state = initialSnapshotState()
    emit()
  }

  /** 완료·실패된 분석 결과를 명시적으로 초기화합니다. 실행 중인 작업의 서버 중지와 구분합니다. */
  function clearResults() {
    if (computeBusy(state.run, state.cancel)) return
    generation += 1
    recordsRequest += 1
    stopStream()
    savingVehicles.clear()
    if (state.run.sessionId) {
      dismissedSessionId = String(state.run.sessionId)
    }
    setState((prev) => ({
      ...prev,
      run: initialRun(),
      records: { sessionId: null, status: 'idle', items: [], error: '' },
      sync: { loading: false, notice: '' },
      cancel: { pending: false, error: '', notice: '' },
      inputError: '',
    }))
  }

  function setScope(adminId, branchId) {
    if (adminId == null || branchId == null) return
    const nextKey = `${adminId}:${branchId}`
    if (state.scopeKey && state.scopeKey !== nextKey) {
      reset()
    }
    if (state.scopeKey !== nextKey) {
      setState((prev) => ({ ...prev, scopeKey: nextKey }))
    }
  }

  function setSelection(patch) {
    setState((prev) => ({
      ...prev,
      selection: { ...prev.selection, ...patch },
      inputError: '',
    }))
  }

  function setVideoFile(kind, file) {
    const prevUrl = state.files[kind]?.url
    if (prevUrl) deps.revokeObjectURL(prevUrl)
    const url = file ? deps.createObjectURL(file) : null
    setState((prev) => ({
      ...prev,
      files: { ...prev.files, [kind]: { file: file ?? null, url } },
      inputError: '',
    }))
  }

  /**
   * 선택한 zoneId의 실제 주차면(/get_seats)을 조회합니다.
   * 빠른 구역 전환 시 이전 요청을 취소하고 요청 번호를 확인해 이전 응답이 새 선택을 덮지 못하게 합니다.
   */
  async function loadZoneSeats(zoneId, { force = false } = {}) {
    const normalized = normalizeZoneId(zoneId)
    if (!normalized) {
      stopZoneSeats()
      setState((prev) => ({ ...prev, zoneSeats: initialZoneSeats() }))
      return null
    }
    if (!force && state.zoneSeats.zoneId === normalized && state.zoneSeats.status === 'loading') {
      return null
    }

    stopZoneSeats()
    const reqId = ++zoneSeatReqSeq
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
      const data = await deps.getParkingSeats(Number(normalized) || normalized, controller.signal)
      if (controller.signal.aborted || reqId !== zoneSeatReqSeq) return null
      if (!Array.isArray(data)) throw new Error('주차면 목록 응답 형식이 올바르지 않습니다.')
      setState((prev) => ({
        ...prev,
        zoneSeats: { zoneId: normalized, status: 'loaded', seats: data, error: '' },
      }))
      return data
    } catch (error) {
      if (controller.signal.aborted || reqId !== zoneSeatReqSeq) return null
      setState((prev) => ({
        ...prev,
        zoneSeats: {
          zoneId: normalized,
          status: 'error',
          seats: prev.zoneSeats.zoneId === normalized ? prev.zoneSeats.seats : [],
          error: describeApiError(error),
        },
      }))
      return null
    } finally {
      if (zoneSeatController === controller) zoneSeatController = null
    }
  }

  /** DB 이력은 분석 결과와 분리하고, 취소·재시작 뒤 늦은 조회 응답을 버립니다. */
  async function loadRecords(sessionId = state.run.sessionId) {
    const token = generation
    if (!sessionId || !isCurrent(token, sessionId)) return null
    const req = ++recordsRequest
    setState((prev) => ({ ...prev, records: {
      sessionId, status: 'loading', items: prev.records.sessionId === sessionId ? prev.records.items : [], error: '',
    } }))
    try {
      const items = await deps.getAnalysisRecords(sessionId)
      if (!isCurrent(token, sessionId) || req !== recordsRequest) return null
      if (!Array.isArray(items)) throw new Error('주차 기록 응답의 records가 배열이 아닙니다.')
      setState((prev) => ({ ...prev, records: { sessionId, status: 'loaded', items, error: '' } }))
      return items
    } catch (error) {
      if (!isCurrent(token, sessionId) || req !== recordsRequest) return null
      setState((prev) => ({ ...prev, records: { ...prev.records, status: 'error', error: describeApiError(error) } }))
      return null
    }
  }

  async function cancelKnownSession(sessionId, token) {
    cancelledSessions.add(sessionId)
    try {
      const response = await deps.cancelAnalysisSession(sessionId)
      assertCanceledSession(response, sessionId)
      if (token !== generation) return null
      cancelTarget = null
      const notice = response.canceled === false || response.cancelled === false
        ? '서버에서 이미 종료된 분석입니다. 화면을 초기화했으며 저장된 주차기록은 유지됩니다.'
        : 'Spring에서 분석 중지를 확인했습니다. 이미 저장된 주차기록은 유지됩니다.'
      setState((prev) => ({ ...prev, cancel: { pending: false, error: '', notice } }))
      return response
    } catch (error) {
      if (token !== generation) return null
      cancelTarget = sessionId
      setState((prev) => ({ ...prev, cancel: { pending: false, error: `서버 분석 중지 실패: ${describeApiError(error)}`, notice: '' } }))
      return null
    }
  }

  /** 생성 응답을 기다려 session_id를 확보한 뒤 반드시 Spring cancel을 호출합니다. */
  async function cancelAnalysis() {
    if (cancelPromise) return cancelPromise
    if (!creation && !state.run.sessionId && !cancelTarget) return null
    const sessionId = cancelTarget || state.run.sessionId
    const token = ++generation
    recordsRequest += 1
    if (sessionId) cancelledSessions.add(sessionId)
    if (creation) {
      creation.cancelRequested = true
      creation.cancelToken = token
    }
    stopStream()
    savingVehicles.clear()
    cancelTarget = sessionId
    setState((prev) => ({
      ...prev, run: initialRun(), records: { sessionId: null, status: 'idle', items: [], error: '' },
      sync: { loading: false, notice: '' }, cancel: { pending: true, error: '', notice: sessionId ? '' : '세션 접수 응답을 기다린 뒤 서버에 중지를 요청합니다.' },
    }))
    const pending = sessionId
      ? cancelKnownSession(sessionId, token)
      : creation.done.then(() => null)
    cancelPromise = pending
    try { return await pending } finally {
      if (cancelPromise === pending) cancelPromise = null
      refreshBusy()
    }
  }

  /** 세션의 이벤트를 완료까지 구독합니다. 동일 세션에 중복 구독을 만들지 않습니다. */
  function ensureStreaming(sessionId, afterSeq = 0) {
    if (!sessionId || cancelledSessions.has(sessionId)) return null
    if (streamController && streamSessionId === sessionId) return null
    stopStream()

    const controller = new AbortController()
    streamController = controller
    streamSessionId = sessionId
    const token = generation
    const current = () => !controller.signal.aborted && isCurrent(token, sessionId)
    let matchSnapshotPromise = null
    let matchSnapshotRequested = false
    // 구버전 match_result에 탐지 참조가 없으면 기존 GET API의 명시적 연결 정보로 보강합니다.
    // 요청은 즉시 시작하고, 요청 중 추가 매칭은 다음 조회 한 번으로 합칩니다.
    function refreshMatchingSnapshot() {
      matchSnapshotRequested = true
      if (matchSnapshotPromise) return matchSnapshotPromise
      matchSnapshotPromise = (async () => {
        while (matchSnapshotRequested && current()) {
          matchSnapshotRequested = false
          try {
            const snap = await deps.getAnalysisSession(sessionId, { signal: controller.signal })
            if (current()) dispatchRun({ type: 'snapshot', data: snap })
          } catch (error) {
            if (current()) dispatchRun({ type: 'notice', message: `Spring 매칭 참조 조회 실패: ${describeApiError(error)}` })
          }
        }
      })().finally(() => { matchSnapshotPromise = null })
      return matchSnapshotPromise
    }
    refreshBusy()

    return (async () => {
      try {
        await deps.followSession(sessionId, {
          after: afterSeq,
          signal: controller.signal,
          onEvent: (event) => {
            if (!current()) return
            dispatchRun({ type: 'event', event })
            if (event.type === 'match_result' && !event.data?.detection_id) void refreshMatchingSnapshot()
            if (event.type === 'record_saved') void loadRecords(sessionId)
          },
          onInvalid: () => { if (current()) dispatchRun({ type: 'invalid' }) },
          onStatus: (status) => { if (current()) dispatchRun({
            type: 'connection',
            state: status.type,
            attempt: status.attempt,
            message: status.message,
            after: status.after,
          }) },
          onTruncated: async () => {
            const snap = await deps.getAnalysisSession(sessionId, { signal: controller.signal })
            if (!current()) return { finished: true, lastSeq: 0 }
            dispatchRun({ type: 'snapshot', data: snap })
            return {
              lastSeq: Number.isSafeInteger(snap.last_event_seq) ? snap.last_event_seq : state.run.lastSeq,
              finished: isTerminalSessionStatus(snap.status),
            }
          },
        })
        if (current()) {
          try {
            const finalSnap = await deps.getAnalysisSession(sessionId, { signal: controller.signal })
            if (current()) dispatchRun({ type: 'snapshot', data: finalSnap })
          } catch {
            // complete 이벤트로 이미 최종 상태를 반영했으므로 스냅샷 보강 실패는 치명적이지 않습니다.
          }
          if (current()) await loadRecords(sessionId)
        }
      } catch (error) {
        if (!current()) return
        if (error instanceof AnalysisApiError && error.code === 'ANALYSIS_SESSION_NOT_FOUND') {
          dispatchRun({
            type: 'reset',
            notice: '임시 분석 결과가 서버 재시작 또는 만료로 사라졌습니다. 새 분석을 시작해 주세요.',
          })
          return
        }
        dispatchRun({ type: 'failure', stage: 'stream', message: describeApiError(error), code: error.code })
      } finally {
        if (streamController === controller) {
          streamController = null
          streamSessionId = null
          refreshBusy()
        }
      }
    })()
  }

  /**
   * 진입·복귀 시 GET /sessions/latest?branchId=... 로 현재/최근 상태를 동기화합니다.
   * - 아직 접수되지 않은 로컬 업로드 진행 중에는 latest=204나 이전 결과로 덮어쓰지 않습니다.
   * - React 개발 모드(StrictMode)의 중복 effect 호출을 한 번으로 합칩니다.
   */
  async function syncWithServer({ adminId, branchId } = {}) {
    if (adminId == null || branchId == null) return null
    setScope(adminId, branchId)
    const key = `${adminId}:${branchId}`

    if (creation || uploadController || state.cancel.pending || cancelTarget) {
      return state.run
    }

    if (syncPromise && syncScopeKey === key) return syncPromise

    const token = generation
    syncScopeKey = key
    syncPromise = (async () => {
      setState((prev) => ({ ...prev, sync: { loading: true, notice: '' } }))
      try {
        const latest = await deps.getLatestAnalysisSession(branchId)
        if (state.scopeKey !== key || token !== generation || creation || uploadController) return state.run

        if (latest === null) {
          const hadSession = Boolean(state.run.sessionId)
          stopStream()
          dispatchRun({
            type: 'reset',
            notice: hadSession ? '서버에 유지 중인 임시 분석 결과가 없습니다. (서버 재시작 또는 만료)' : '',
          })
          recordsRequest += 1
          setState((prev) => ({ ...prev, sync: { loading: false, notice: '' }, records: { sessionId: null, status: 'idle', items: [], error: '' } }))
          return null
        }

        if (dismissedSessionId && String(latest.session_id) === dismissedSessionId && isTerminalSessionStatus(latest.status)) {
          setState((prev) => ({ ...prev, sync: { loading: false, notice: '' } }))
          return null
        }

        if (cancelledSessions.has(latest.session_id) || isCancelledStatus(latest.status)) {
          if (latest.session_id) cancelledSessions.add(latest.session_id)
          if (state.run.sessionId === latest.session_id) {
            generation += 1
            recordsRequest += 1
            stopStream()
            dispatchRun({ type: 'reset', notice: '서버에서 중지된 분석 세션입니다.' })
            setState((prev) => ({ ...prev, records: { sessionId: null, status: 'idle', items: [], error: '' } }))
          }
          setState((prev) => ({ ...prev, sync: { loading: false, notice: '' } }))
          return null
        }
        const prevSessionId = state.run.sessionId
        const prevInstanceId = state.run.serverInstanceId
        dispatchRun({ type: 'snapshot', data: latest })

        const nextRun = state.run
        const changed = prevSessionId !== nextRun.sessionId || (nextRun.serverInstanceId && prevInstanceId && prevInstanceId !== nextRun.serverInstanceId)
        if (changed) stopStream()
        if (changed) {
          generation += 1
          recordsRequest += 1
          setState((prev) => ({ ...prev, records: { sessionId: nextRun.sessionId, status: 'idle', items: [], error: '' } }))
        }

        if (!isTerminalSessionStatus(latest.status) && nextRun.sessionId) {
          void ensureStreaming(nextRun.sessionId, nextRun.lastSeq)
        }
        void loadRecords(nextRun.sessionId)
        setState((prev) => ({ ...prev, sync: { loading: false, notice: '' } }))
        return latest
      } catch (error) {
        if (state.scopeKey !== key || token !== generation) return null
        if (error instanceof AnalysisApiError && error.code === 'ENDPOINT_NOT_IMPLEMENTED') {
          let fallbackNotice = '최신 결과 조회(/sessions/latest) API가 서버에 아직 연결되지 않았습니다.'
          if (state.run.sessionId && !uploadController) {
            const fallbackId = state.run.sessionId
            try {
              const snap = await deps.getAnalysisSession(fallbackId)
              if (!isCurrent(token, fallbackId)) return null
              dispatchRun({ type: 'snapshot', data: snap })
              if (!isTerminalSessionStatus(snap.status)) void ensureStreaming(state.run.sessionId, state.run.lastSeq)
              void loadRecords(fallbackId)
              fallbackNotice = ''
            } catch (sessionErr) {
              if (!isCurrent(token, fallbackId)) return null
              if (sessionErr instanceof AnalysisApiError && sessionErr.code === 'ANALYSIS_SESSION_NOT_FOUND') {
                stopStream()
                dispatchRun({ type: 'reset', notice: '임시 분석 세션이 사라졌습니다. (서버 재시작 또는 만료)' })
                fallbackNotice = ''
              }
            }
          }
          setState((prev) => ({ ...prev, sync: { loading: false, notice: fallbackNotice } }))
          return null
        }
        setState((prev) => ({
          ...prev,
          sync: { loading: false, notice: `서버 연결 상태 확인 실패: ${describeApiError(error)}` },
        }))
        return null
      } finally {
        if (syncScopeKey === key) {
          syncPromise = null
          syncScopeKey = null
        }
      }
    })()

    return syncPromise
  }

  /**
   * 분석 시작: execution=parallel, persist=false.
   * 시작 시점의 입력 옵션(vehicleRetentionSec, plateFrameStep, plateLostFrames, plateMaxOcrRuns)을 고정해
   * 진행 중인 작업에는 이후 입력 변경이 영향을 주지 않게 합니다.
   * 업로드와 스트림은 전역 스토어에 묶이므로 페이지 이동 후에도 계속 진행됩니다.
   */
  async function startAnalysis({
    adminId,
    branchId,
    zoneId,
    parkingEngine,
    vehicleRetentionSec = state.selection.vehicleRetentionSec,
    plateFrameStep = state.selection.plateFrameStep,
    plateLostFrames = state.selection.plateLostFrames,
    plateMaxOcrRuns = state.selection.plateMaxOcrRuns,
  }) {
    const plateVideo = state.files.plate.file
    const parkingVideo = state.files.parking.file
    const normalizedZoneId = normalizeZoneId(zoneId)

    if (!plateVideo || !parkingVideo) {
      setState((prev) => ({ ...prev, inputError: '번호판 영상과 주차 영상을 모두 선택해 주세요.' }))
      return null
    }
    if (!normalizedZoneId) {
      setState((prev) => ({ ...prev, inputError: '등록된 층과 주차 구역을 선택해 주세요.' }))
      return null
    }
    if (computeBusy(state.run)) {
      return null
    }

    const validatedOptions = validateV2AnalysisOptions({
      vehicleRetentionSec,
      plateFrameStep,
      plateLostFrames,
      plateMaxOcrRuns,
    })
    if (!validatedOptions.valid) {
      setState((prev) => ({ ...prev, inputError: validatedOptions.errors[0] }))
      return null
    }
    const frozenOptionsPayload = { ...validatedOptions.payload }

    setScope(adminId, branchId)
    stopStream()
    dismissedSessionId = null

    const controller = new AbortController()
    uploadController = controller
    const token = ++generation
    let finishCreation
    const task = { cancelRequested: false, cancelToken: null, done: new Promise((resolve) => { finishCreation = resolve }) }
    creation = task
    recordsRequest += 1
    setState((prev) => ({ ...prev, inputError: '', cancel: { pending: false, error: '', notice: '' }, records: { sessionId: null, status: 'idle', items: [], error: '' } }))
    let lastPct = -1
    const current = () => !controller.signal.aborted && token === generation && !task.cancelRequested
    const cachedSeats = state.zoneSeats.zoneId === normalizedZoneId && state.zoneSeats.status === 'loaded' ? state.zoneSeats.seats : null

    dispatchRun({
      type: 'start',
      beforeSeats: cachedSeats ? immutableSeats(cachedSeats) : null,
      beforeZoneId: normalizedZoneId,
      config: {
        branchId,
        zoneId: normalizedZoneId,
        parkingEngine,
        execution: 'parallel',
        persist: false,
        submittedOptions: frozenOptionsPayload,
      },
    })

    try {
      if (!cachedSeats) {
        const seats = await loadZoneSeats(normalizedZoneId, { force: true })
        if (task.cancelRequested) {
          if (task.cancelToken === generation) {
            setState((prev) => ({ ...prev, cancel: { pending: false, error: '', notice: '세션 전송 전에 분석을 중지했습니다.' } }))
          }
          return null
        }
        if (!current()) return null
        if (!seats) throw new Error('분석 전 주차면 상태를 조회하지 못했습니다. 주차면을 다시 불러온 뒤 시작해 주세요.')
        setState((prev) => ({ ...prev, run: { ...prev.run, beforeSeats: immutableSeats(seats), beforeZoneId: normalizedZoneId } }))
      }
      const accepted = await deps.createAnalysisSession(
        {
          plateVideo,
          parkingVideo,
          zoneId: Number(normalizedZoneId) || normalizedZoneId,
          parkingEngine,
          execution: 'parallel',
          persist: false,
          ...frozenOptionsPayload,
        },
        {
          signal: controller.signal,
          onUploadProgress(loaded, total) {
            const pct = total ? Math.floor((loaded / total) * 100) : -1
            if (current() && pct !== lastPct) {
              lastPct = pct
              dispatchRun({ type: 'upload', loaded, total })
            }
          },
          onUploaded: () => { if (current()) dispatchRun({ type: 'uploaded' }) },
        },
      )
      if (task.cancelRequested) {
        await cancelKnownSession(accepted.sessionId, task.cancelToken)
        return null
      }
      if (!current()) return null
      if (uploadController === controller) uploadController = null

      dispatchRun({
        type: 'accepted',
        sessionId: accepted.sessionId,
        serverInstanceId: accepted.serverInstanceId,
        analysisOptions: accepted.analysisOptions ?? null,
        httpStatus: accepted.httpStatus,
      })
      void ensureStreaming(accepted.sessionId, 0)
      return accepted
    } catch (error) {
      if (uploadController === controller) uploadController = null
      if (controller.signal.aborted) return null

      if (task.cancelRequested) {
        if (error.data?.session_id) {
          await cancelKnownSession(String(error.data.session_id), task.cancelToken)
        } else if (task.cancelToken === generation) {
          setState((prev) => ({ ...prev, cancel: { pending: false, error: `세션 접수 응답을 확인하지 못해 서버 중지 여부를 확인할 수 없습니다: ${describeApiError(error)}`, notice: '' } }))
        }
        return null
      }
      if (!current()) return null

      if (error instanceof AnalysisApiError && error.code === 'SESSION_CONFLICT' && error.data?.session_id) {
        const existingId = String(error.data.session_id)
        if (cancelledSessions.has(existingId)) {
          cancelTarget = existingId
          setState((prev) => ({ ...prev, cancel: { pending: false, error: '이전 세션의 서버 중지를 다시 요청해 주세요.', notice: '' } }))
          return null
        }
        try {
          const snap = await deps.getAnalysisSession(existingId)
          if (!current() || isCancelledStatus(snap.status)) return null
          dispatchRun({ type: 'snapshot', data: snap })
          if (!isTerminalSessionStatus(snap.status)) void ensureStreaming(existingId, state.run.lastSeq)
          dispatchRun({ type: 'notice', message: '이미 진행 중인 분석 세션에 연결했습니다.' })
          return { sessionId: existingId, conflictRecovered: true }
        } catch {
          // 복구 실패 시 원래 오류 표시
        }
      }
      if (!current()) return null
      dispatchRun({ type: 'failure', stage: 'upload', message: describeApiError(error), code: error.code })
      return null
    } finally {
      if (uploadController === controller) uploadController = null
      if (creation === task) creation = null
      finishCreation()
      refreshBusy()
    }
  }

  /**
   * 차량 개별 저장: expected_version만 전송합니다.
   * - 성공 시 /get_seats 재조회 + 공통 점유 변경 알림으로 실제 DB OCCUPIED를 반영합니다.
   * - 409 충돌 시 최신 snapshot과 주차면을 재조회합니다.
   */
  async function saveVehicle(analysisVehicleId, expectedVersion) {
    const sessionId = state.run.sessionId
    const id = String(analysisVehicleId ?? '').trim()
    const token = generation
    const key = `${token}:${sessionId}:${id}`
    const row = state.run.vehicles[`v:${id}`]
    if (!sessionId || !id || !row || !isCurrent(token, sessionId) || savingVehicles.has(key)) return null
    if (['SAVED', 'UPDATED', 'LOG_ONLY'].includes(row.record?.save_status) && row.record.saved_version >= row.latestVersion) return null
    if (row.latestVersion !== expectedVersion || !Number.isSafeInteger(expectedVersion)) {
      dispatchRun({ type: 'vehicle_save_error', analysisVehicleId: id, message: '차량 버전이 변경되었습니다. 최신 버전으로 다시 저장해 주세요.' })
      return null
    }

    savingVehicles.add(key)
    dispatchRun({ type: 'vehicle_saving', analysisVehicleId: id })
    try {
      const result = await deps.saveAnalysisVehicle(sessionId, id, expectedVersion)
      if (!isCurrent(token, sessionId)) return null
      assertCommittedSave(result, { sessionId, analysisVehicleId: id, expectedVersion })
      dispatchRun({ type: 'vehicle_saved', analysisVehicleId: id, expectedVersion, payload: result })

      const targetZoneId = normalizeZoneId(result.zone_id ?? state.run.zoneId ?? state.selection.zoneId)
      await Promise.allSettled([
        loadRecords(sessionId),
        result.save_status !== 'LOG_ONLY' && targetZoneId && state.zoneSeats.zoneId === targetZoneId
          ? loadZoneSeats(targetZoneId, { force: true }) : Promise.resolve(),
      ])
      if (!isCurrent(token, sessionId)) return null
      if (result.save_status !== 'LOG_ONLY') {
        deps.notifyParkingOccupancyChanged({
          zoneId: targetZoneId,
          seatId: result.seat?.seat_id ?? null,
          recordId: result.record_id ?? null,
        })
      }
      return result
    } catch (error) {
      if (!isCurrent(token, sessionId)) return null
      if (error instanceof AnalysisApiError && error.code === 'ANALYSIS_SESSION_NOT_FOUND') {
        stopStream()
        dispatchRun({
          type: 'reset',
          notice: '임시 분석 세션이 사라져 저장할 수 없습니다. (서버 재시작 또는 만료)',
        })
        return null
      }
      dispatchRun({ type: 'vehicle_save_error', analysisVehicleId: id, message: describeApiError(error) })
      if (error instanceof AnalysisApiError && error.code === 'SAVE_CONFLICT') {
        await Promise.allSettled([
          deps.getAnalysisSession(sessionId).then((snap) => { if (isCurrent(token, sessionId)) dispatchRun({ type: 'snapshot', data: snap }) }),
          state.zoneSeats.zoneId ? loadZoneSeats(state.zoneSeats.zoneId, { force: true }) : Promise.resolve(),
          loadRecords(sessionId),
        ])
      }
      return null
    } finally {
      savingVehicles.delete(key)
    }
  }

  return {
    subscribe,
    getSnapshot,
    reset,
    clearResults,
    setScope,
    setSelection,
    setVideoFile,
    loadZoneSeats,
    loadRecords,
    syncWithServer,
    startAnalysis,
    cancelAnalysis,
    saveVehicle,
  }
}
