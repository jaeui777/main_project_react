// 주차하기 단독 분석 전역 스토어 코어 (순수 DI 팩토리)
// - 페이지 컴포넌트보다 오래 살아 페이지 이동 후에도 업로드·폴링·결과·수동 입력·저장 상태를 유지합니다.
// - 번호판 매칭 분석 스토어와 완전히 분리되어 입력·영상·세션·결과·로그가 섞이지 않습니다.
// - 영상 File 객체나 분석 결과를 localStorage에 저장하지 않습니다.

import {
  createParkingOnlySession,
  describeParkingOnlyError,
  getLatestParkingOnlySession,
  getParkingOnlyFloors,
  getParkingOnlySeats,
  getParkingOnlySession,
  getParkingOnlyZones,
  ParkingOnlyApiError,
  saveParkingOnlyResult,
} from '../api/wookParkingOnlyApi.js'
import {
  DEFAULT_BRANCH_ID,
  DEFAULT_PARKING_ENGINE,
  evaluateParkingOnlyRowSave,
  normalizeLocalEntryTime,
  normalizeParkingOnlyAnalysisOptions,
  parseVehicleRetentionSec,
  POLL_INTERVAL_MS,
  resolveParkingOnlyFloorId,
  sortParkingOnlyFloors,
  syncRowStatesWithResults,
} from '../pages/wookParkingOnlyState.js'

const EMPTY_FLOORS = { branchId: null, status: 'idle', items: [], error: '' }
const EMPTY_ZONES = { branchId: null, floorId: null, status: 'idle', items: [], error: '' }
const EMPTY_SEATS = {
  branchId: null,
  floorId: null,
  zoneId: null,
  status: 'idle',
  seats: [],
  occupiedSeatIds: [],
  occupiedRecords: [],
  error: '',
}

function isTerminalStatus(status) {
  const upper = String(status ?? '').toUpperCase()
  return upper === 'COMPLETED' || upper === 'FAILED'
}

function phaseFromSessionStatus(status) {
  const upper = String(status ?? '').toUpperCase()
  if (upper === 'COMPLETED') return 'completed'
  if (upper === 'FAILED') return 'failed'
  return 'running'
}

function initialSnapshotState() {
  return {
    scopeKey: null,
    selection: {
      branchId: DEFAULT_BRANCH_ID,
      floorId: '',
      zoneId: '',
      parkingEngine: DEFAULT_PARKING_ENGINE,
      vehicleRetentionSecInput: '',
    },
    video: { file: null, url: '' },
    floorsState: { ...EMPTY_FLOORS },
    zonesState: { ...EMPTY_ZONES },
    seatsState: { ...EMPTY_SEATS },
    phase: 'idle', // idle | uploading | running | completed | failed | upload_failed
    uploadProgress: null,
    submittedOptions: null,
    session: null,
    rowStates: {},
    sync: { loading: false, notice: '' },
    inputError: '',
    sessionError: '',
  }
}

export function createWookParkingOnlyStore(overrides = {}) {
  const deps = {
    getParkingOnlyFloors,
    getParkingOnlyZones,
    getParkingOnlySeats,
    createParkingOnlySession,
    getLatestParkingOnlySession,
    getParkingOnlySession,
    saveParkingOnlyResult,
    onOccupancyChanged: () => {},
    pollIntervalMs: POLL_INTERVAL_MS,
    createObjectURL: (file) => (typeof URL !== 'undefined' && file ? URL.createObjectURL(file) : ''),
    revokeObjectURL: (url) => { if (typeof URL !== 'undefined' && url) URL.revokeObjectURL(url) },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id),
    ...overrides,
  }

  let state = initialSnapshotState()
  const listeners = new Set()

  let runToken = 0
  let floorsSeq = 0
  let zonesSeq = 0
  let seatsSeq = 0

  let floorsController = null
  let zonesController = null
  let seatsController = null
  let uploadController = null
  let pollController = null
  let pollTimer = null
  let pollingSessionId = null
  let starting = false

  let syncPromise = null
  let syncKey = null
  let dismissedSessionId = null
  const savingIds = new Set()

  const isRunningState = (s = state) => s.phase === 'uploading' || s.phase === 'running' || starting

  function emit() {
    for (const listener of listeners) listener()
  }

  function setState(updater) {
    const next = typeof updater === 'function' ? updater(state) : updater
    if (next === state) return
    state = next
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

  function stopUpload() {
    if (uploadController) {
      uploadController.abort()
      uploadController = null
    }
    starting = false
  }

  function stopLocationRequests() {
    floorsController?.abort()
    floorsController = null
    zonesController?.abort()
    zonesController = null
    seatsController?.abort()
    seatsController = null
  }

  function revokePreview() {
    if (state.video.url) {
      deps.revokeObjectURL(state.video.url)
    }
  }

  /** 로그아웃 또는 관리자·지점 범위 변경 시 모든 진행 작업·미리보기·상태를 정리합니다. */
  function reset() {
    runToken += 1
    floorsSeq += 1
    zonesSeq += 1
    seatsSeq += 1
    stopUpload()
    stopPolling()
    stopLocationRequests()
    savingIds.clear()
    syncPromise = null
    syncKey = null
    dismissedSessionId = null
    revokePreview()
    state = initialSnapshotState()
    emit()
  }

  function setScope(adminId, adminBranchId) {
    if (adminId == null && adminBranchId == null) return
    const nextKey = `${adminId ?? ''}:${adminBranchId ?? ''}`
    if (state.scopeKey && state.scopeKey !== nextKey) {
      reset()
    }
    if (state.scopeKey !== nextKey) {
      setState((prev) => ({ ...prev, scopeKey: nextKey }))
    }
  }

  async function loadFloors(branchId, { preferredFloorId = null, force = false } = {}) {
    const targetBranch = String(branchId ?? '').trim()
    if (!targetBranch) {
      floorsController?.abort()
      floorsController = null
      floorsSeq += 1
      setState((prev) => ({ ...prev, floorsState: { ...EMPTY_FLOORS } }))
      return []
    }
    if (
      !force
      && state.floorsState.branchId === targetBranch
      && (state.floorsState.status === 'loaded' || state.floorsState.status === 'loading')
    ) {
      return state.floorsState.items
    }

    floorsController?.abort()
    const controller = new AbortController()
    floorsController = controller
    const reqId = ++floorsSeq

    setState((prev) => ({
      ...prev,
      floorsState: { branchId: targetBranch, status: 'loading', items: [], error: '' },
    }))

    try {
      const items = await deps.getParkingOnlyFloors(targetBranch, { signal: controller.signal })
      if (controller.signal.aborted || reqId !== floorsSeq) return []
      const sorted = sortParkingOnlyFloors(items)
      const currentFloor = preferredFloorId ?? state.selection.floorId
      const resolvedFloor = resolveParkingOnlyFloorId(sorted, currentFloor)
      const floorChanged = resolvedFloor !== state.selection.floorId

      setState((prev) => ({
        ...prev,
        floorsState: { branchId: targetBranch, status: 'loaded', items: sorted, error: '' },
        selection: floorChanged
          ? { ...prev.selection, floorId: resolvedFloor, zoneId: '' }
          : prev.selection,
        zonesState: floorChanged ? { ...EMPTY_ZONES } : prev.zonesState,
        seatsState: floorChanged ? { ...EMPTY_SEATS } : prev.seatsState,
      }))

      if (resolvedFloor) {
        void loadZones(targetBranch, resolvedFloor)
      }
      return sorted
    } catch (error) {
      if (controller.signal.aborted || reqId !== floorsSeq) return []
      setState((prev) => ({
        ...prev,
        floorsState: { branchId: targetBranch, status: 'error', items: [], error: describeParkingOnlyError(error) },
      }))
      return []
    } finally {
      if (floorsController === controller) floorsController = null
    }
  }

  async function loadZones(branchId, floorId, { force = false } = {}) {
    const targetBranch = String(branchId ?? '').trim()
    const targetFloor = String(floorId ?? '').trim()
    if (!targetBranch || !targetFloor) {
      zonesController?.abort()
      zonesController = null
      zonesSeq += 1
      setState((prev) => ({ ...prev, zonesState: { ...EMPTY_ZONES } }))
      return []
    }
    if (
      !force
      && state.zonesState.branchId === targetBranch
      && state.zonesState.floorId === targetFloor
      && (state.zonesState.status === 'loaded' || state.zonesState.status === 'loading')
    ) {
      return state.zonesState.items
    }

    zonesController?.abort()
    const controller = new AbortController()
    zonesController = controller
    const reqId = ++zonesSeq

    setState((prev) => ({
      ...prev,
      zonesState: { branchId: targetBranch, floorId: targetFloor, status: 'loading', items: [], error: '' },
    }))

    try {
      const items = await deps.getParkingOnlyZones(targetBranch, targetFloor, { signal: controller.signal })
      if (controller.signal.aborted || reqId !== zonesSeq) return []
      setState((prev) => ({
        ...prev,
        zonesState: { branchId: targetBranch, floorId: targetFloor, status: 'loaded', items, error: '' },
      }))
      return items
    } catch (error) {
      if (controller.signal.aborted || reqId !== zonesSeq) return []
      setState((prev) => ({
        ...prev,
        zonesState: {
          branchId: targetBranch,
          floorId: targetFloor,
          status: 'error',
          items: [],
          error: describeParkingOnlyError(error),
        },
      }))
      return []
    } finally {
      if (zonesController === controller) zonesController = null
    }
  }

  async function loadSeats(branchId, floorId, zoneId, { keepExisting = false, force = false } = {}) {
    const targetBranch = String(branchId ?? '').trim()
    const targetFloor = String(floorId ?? '').trim()
    const targetZone = String(zoneId ?? '').trim()
    if (!targetBranch || !targetFloor || !targetZone) {
      seatsController?.abort()
      seatsController = null
      seatsSeq += 1
      setState((prev) => ({ ...prev, seatsState: { ...EMPTY_SEATS } }))
      return null
    }
    if (
      !force
      && !keepExisting
      && state.seatsState.branchId === targetBranch
      && state.seatsState.floorId === targetFloor
      && state.seatsState.zoneId === targetZone
      && (state.seatsState.status === 'loaded' || state.seatsState.status === 'loading')
    ) {
      return state.seatsState
    }

    seatsController?.abort()
    const controller = new AbortController()
    seatsController = controller
    const reqId = ++seatsSeq

    setState((prev) => ({
      ...prev,
      seatsState: keepExisting
        ? { ...prev.seatsState, branchId: targetBranch, floorId: targetFloor, zoneId: targetZone, status: 'loading', error: '' }
        : { ...EMPTY_SEATS, branchId: targetBranch, floorId: targetFloor, zoneId: targetZone, status: 'loading' },
    }))

    try {
      const data = await deps.getParkingOnlySeats(targetBranch, targetFloor, targetZone, { signal: controller.signal })
      if (controller.signal.aborted || reqId !== seatsSeq) return null
      setState((prev) => ({
        ...prev,
        seatsState: {
          branchId: targetBranch,
          floorId: targetFloor,
          zoneId: targetZone,
          status: 'loaded',
          seats: data.seats,
          occupiedSeatIds: data.occupiedSeatIds,
          occupiedRecords: data.occupiedRecords,
          error: '',
        },
      }))
      return data
    } catch (error) {
      if (controller.signal.aborted || reqId !== seatsSeq) return null
      setState((prev) => ({
        ...prev,
        seatsState: {
          branchId: targetBranch,
          floorId: targetFloor,
          zoneId: targetZone,
          status: 'error',
          seats: keepExisting ? prev.seatsState.seats : [],
          occupiedSeatIds: keepExisting ? prev.seatsState.occupiedSeatIds : [],
          occupiedRecords: keepExisting ? prev.seatsState.occupiedRecords : [],
          error: describeParkingOnlyError(error),
        },
      }))
      return null
    } finally {
      if (seatsController === controller) seatsController = null
    }
  }

  /** 페이지 진입·복귀 시 기존 선택 위치의 목록이 아직 로드되지 않은 경우만 보완 조회합니다. */
  function ensureLocationLoaded() {
    const { branchId, floorId, zoneId } = state.selection
    if (branchId && (state.floorsState.branchId !== branchId || state.floorsState.status === 'idle')) {
      void loadFloors(branchId)
    }
    if (branchId && floorId && (state.zonesState.branchId !== branchId || state.zonesState.floorId !== floorId || state.zonesState.status === 'idle')) {
      void loadZones(branchId, floorId)
    }
    if (branchId && floorId && zoneId && (
      state.seatsState.branchId !== branchId
      || state.seatsState.floorId !== floorId
      || state.seatsState.zoneId !== zoneId
      || state.seatsState.status === 'idle'
    )) {
      void loadSeats(branchId, floorId, zoneId)
    }
  }

  function clearAnalysisStateOnly({ dismissCurrent = false } = {}) {
    runToken += 1
    stopPolling()
    savingIds.clear()
    if (dismissCurrent && state.session?.sessionId) {
      dismissedSessionId = String(state.session.sessionId)
    }
    setState((prev) => ({
      ...prev,
      phase: 'idle',
      uploadProgress: null,
      submittedOptions: null,
      session: null,
      rowStates: {},
      inputError: '',
      sessionError: '',
      sync: { loading: false, notice: '' },
    }))
  }

  function setBranchId(nextBranchId) {
    if (isRunningState()) return
    const next = String(nextBranchId ?? '')
    if (next === state.selection.branchId) return
    clearAnalysisStateOnly()
    seatsController?.abort()
    zonesController?.abort()
    seatsSeq += 1
    zonesSeq += 1
    setState((prev) => ({
      ...prev,
      selection: { ...prev.selection, branchId: next, floorId: '', zoneId: '' },
      floorsState: { ...EMPTY_FLOORS },
      zonesState: { ...EMPTY_ZONES },
      seatsState: { ...EMPTY_SEATS },
    }))
    if (next) void loadFloors(next, { force: true })
  }

  function setFloorId(nextFloorId) {
    if (isRunningState()) return
    const next = String(nextFloorId ?? '')
    if (next === state.selection.floorId) return
    clearAnalysisStateOnly()
    seatsController?.abort()
    seatsSeq += 1
    setState((prev) => ({
      ...prev,
      selection: { ...prev.selection, floorId: next, zoneId: '' },
      zonesState: { ...EMPTY_ZONES },
      seatsState: { ...EMPTY_SEATS },
    }))
    if (state.selection.branchId && next) {
      void loadZones(state.selection.branchId, next, { force: true })
    }
  }

  function setZoneId(nextZoneId) {
    if (isRunningState()) return
    const next = String(nextZoneId ?? '')
    if (next === state.selection.zoneId) return
    clearAnalysisStateOnly()
    setState((prev) => ({
      ...prev,
      selection: { ...prev.selection, zoneId: next },
      seatsState: { ...EMPTY_SEATS },
    }))
    if (state.selection.branchId && state.selection.floorId && next) {
      void loadSeats(state.selection.branchId, state.selection.floorId, next, { force: true })
    }
  }

  function setParkingEngine(engine) {
    if (isRunningState()) return
    setState((prev) => ({
      ...prev,
      selection: { ...prev.selection, parkingEngine: engine },
      inputError: '',
    }))
  }

  /** 다음 분석에 적용될 차량 객체 유지 시간 입력을 갱신합니다. 진행 중인 작업에는 영향을 주지 않습니다. */
  function setVehicleRetentionSecInput(value) {
    setState((prev) => ({
      ...prev,
      selection: { ...prev.selection, vehicleRetentionSecInput: String(value ?? '') },
      inputError: '',
    }))
  }

  function setVideoFile(file) {
    if (isRunningState()) return
    revokePreview()
    const url = file ? deps.createObjectURL(file) : ''
    setState((prev) => ({
      ...prev,
      video: { file: file ?? null, url },
      inputError: '',
    }))
  }

  /** 업로드 중 명시적 중지 (페이지 이동과 구분) */
  function cancelUpload() {
    if (state.phase !== 'uploading' && !starting) return
    runToken += 1
    stopUpload()
    stopPolling()
    setState((prev) => ({
      ...prev,
      phase: 'idle',
      uploadProgress: null,
      submittedOptions: null,
      sessionError: '',
      sync: { loading: false, notice: '영상 업로드를 중지했습니다.' },
    }))
  }

  /** 완료·실패 후 명시적 결과 초기화 (진행 중 작업 중지와 구분) */
  function clearResults() {
    if (isRunningState()) return
    clearAnalysisStateOnly({ dismissCurrent: true })
  }

  /** 동일 세션에 중복 폴링을 만들지 않고 완료/실패까지 상태를 조회합니다. */
  function ensurePolling(sessionId, token = runToken) {
    const targetId = String(sessionId ?? '').trim()
    if (!targetId) return
    if (pollingSessionId === targetId && (pollTimer !== null || pollController)) return

    stopPolling()
    pollingSessionId = targetId

    async function tick() {
      pollTimer = null
      if (token !== runToken || pollingSessionId !== targetId) return
      const controller = new AbortController()
      pollController = controller

      try {
        const data = await deps.getParkingOnlySession(targetId, { signal: controller.signal })
        if (controller.signal.aborted || token !== runToken || pollingSessionId !== targetId) return

        const status = String(data?.status ?? '').toUpperCase()
        const normalizedOptions = normalizeParkingOnlyAnalysisOptions(data?.analysisOptions)
        setState((prev) => ({
          ...prev,
          session: {
            ...data,
            parkingEngine: data?.parkingEngine ?? prev.session?.parkingEngine ?? prev.submittedOptions?.parkingEngine ?? prev.selection.parkingEngine,
            analysisOptions: normalizedOptions ?? prev.session?.analysisOptions ?? null,
          },
          phase: phaseFromSessionStatus(status),
          sessionError: '',
          rowStates: status === 'COMPLETED'
            ? syncRowStatesWithResults(prev.rowStates, data?.results ?? [])
            : prev.rowStates,
        }))

        if (isTerminalStatus(status)) {
          pollingSessionId = null
          return
        }

        pollTimer = deps.setTimer(() => {
          void tick()
        }, deps.pollIntervalMs)
      } catch (error) {
        if (controller.signal.aborted || token !== runToken || pollingSessionId !== targetId) return
        pollingSessionId = null
        if (error instanceof ParkingOnlyApiError && error.status === 404) {
          setState((prev) => ({
            ...prev,
            phase: 'failed',
            sessionError: '분석 세션이 서버 재시작 또는 만료로 사라졌습니다.',
          }))
          return
        }
        setState((prev) => ({
          ...prev,
          phase: 'failed',
          sessionError: describeParkingOnlyError(error),
        }))
      } finally {
        if (pollController === controller) pollController = null
      }
    }

    pollTimer = deps.setTimer(() => {
      void tick()
    }, deps.pollIntervalMs)
  }

  /** 서버 스냅샷을 현재 스토어에 병합·복원합니다. 같은 세션이면 기존 수동 입력/저장 상태를 유지합니다. */
  function applyServerSession(serverSession) {
    if (!serverSession?.sessionId) return
    const incomingId = String(serverSession.sessionId)
    const sameSession = state.session?.sessionId === incomingId
    const status = String(serverSession.status ?? '').toUpperCase()
    const nextPhase = phaseFromSessionStatus(status)
    const normalizedOptions = normalizeParkingOnlyAnalysisOptions(serverSession.analysisOptions)

    const nextBranch = serverSession.branchId != null ? String(serverSession.branchId) : state.selection.branchId
    const nextFloor = serverSession.floorId != null ? String(serverSession.floorId) : state.selection.floorId
    const nextZone = serverSession.zoneId != null ? String(serverSession.zoneId) : state.selection.zoneId
    const nextEngine = serverSession.parkingEngine ?? state.selection.parkingEngine

    const baseRowStates = sameSession ? state.rowStates : {}
    const nextRowStates = Array.isArray(serverSession.results)
      ? syncRowStatesWithResults(baseRowStates, serverSession.results)
      : baseRowStates

    const locationChanged = (
      nextBranch !== state.selection.branchId
      || nextFloor !== state.selection.floorId
      || nextZone !== state.selection.zoneId
    )

    setState((prev) => ({
      ...prev,
      phase: nextPhase,
      uploadProgress: 100,
      sessionError: '',
      session: {
        ...serverSession,
        parkingEngine: nextEngine,
        analysisOptions: normalizedOptions ?? (sameSession ? prev.session?.analysisOptions ?? null : null),
      },
      rowStates: nextRowStates,
      selection: sameSession
        ? prev.selection
        : {
            ...prev.selection,
            branchId: nextBranch,
            floorId: nextFloor,
            zoneId: nextZone,
            parkingEngine: nextEngine,
          },
      sync: { loading: false, notice: '' },
    }))

    if (!sameSession && locationChanged) {
      if (nextBranch) void loadFloors(nextBranch, { preferredFloorId: nextFloor })
      if (nextBranch && nextFloor) void loadZones(nextBranch, nextFloor)
      if (nextBranch && nextFloor && nextZone) void loadSeats(nextBranch, nextFloor, nextZone)
    }

    if (isTerminalStatus(status)) {
      stopPolling()
    } else {
      ensurePolling(incomingId, runToken)
    }
  }

  /**
   * 페이지 진입·복귀 시 서버의 현재/최근 세션과 대조합니다.
   * - 로컬 업로드 진행 중에는 204나 이전 세션으로 덮어쓰지 않습니다.
   * - 동일 실행 중 세션에 대해 중복 폴링을 생성하지 않습니다.
   * - 완료 후 복귀 시 수동 입력값과 저장 상태를 유지하며 자동 저장을 호출하지 않습니다.
   */
  async function syncWithServer({ adminId = null, adminBranchId = null, branchId = null } = {}) {
    if (adminId != null || adminBranchId != null) {
      setScope(adminId, adminBranchId)
    }

    const targetBranch = String(branchId ?? state.selection.branchId ?? '').trim()
    if (!targetBranch) return null

    if (state.phase === 'uploading' || starting || uploadController) {
      return state.session
    }

    const key = `${state.scopeKey ?? ''}:${targetBranch}`
    if (syncPromise && syncKey === key) return syncPromise

    const token = runToken
    syncKey = key
    syncPromise = (async () => {
      setState((prev) => ({ ...prev, sync: { loading: true, notice: prev.sync.notice } }))
      try {
        const latest = await deps.getLatestParkingOnlySession(targetBranch)
        if (token !== runToken || starting || uploadController || state.phase === 'uploading') {
          return state.session
        }

        if (latest === null) {
          const hadSession = Boolean(state.session?.sessionId)
          stopPolling()
          setState((prev) => ({
            ...prev,
            phase: hadSession ? 'idle' : prev.phase,
            session: hadSession ? null : prev.session,
            rowStates: hadSession ? {} : prev.rowStates,
            submittedOptions: hadSession ? null : prev.submittedOptions,
            sync: {
              loading: false,
              notice: hadSession ? '서버에 유지 중인 최근 주차 분석 세션이 없습니다. (서버 재시작 또는 만료)' : '',
            },
          }))
          return null
        }

        if (dismissedSessionId && String(latest.sessionId) === dismissedSessionId && isTerminalStatus(latest.status)) {
          setState((prev) => ({ ...prev, sync: { loading: false, notice: '' } }))
          return null
        }

        applyServerSession(latest)
        return latest
      } catch (error) {
        if (token !== runToken) return null
        if (error instanceof ParkingOnlyApiError && error.code === 'ENDPOINT_NOT_IMPLEMENTED') {
          if (state.session?.sessionId) {
            const localId = state.session.sessionId
            try {
              const refreshed = await deps.getParkingOnlySession(localId)
              if (token !== runToken) return null
              applyServerSession(refreshed)
              return refreshed
            } catch (sessionErr) {
              if (token !== runToken) return null
              if (sessionErr instanceof ParkingOnlyApiError && sessionErr.status === 404) {
                stopPolling()
                setState((prev) => ({
                  ...prev,
                  phase: 'idle',
                  session: null,
                  rowStates: {},
                  submittedOptions: null,
                  sync: { loading: false, notice: '임시 주차 분석 세션이 사라졌습니다. (서버 재시작 또는 만료)' },
                }))
                return null
              }
            }
          }
          setState((prev) => ({
            ...prev,
            sync: {
              loading: false,
              notice: '최근 세션 조회(/api/admin/wook-parking-only/sessions/latest) API가 서버에 아직 연결되지 않았습니다.',
            },
          }))
          return null
        }

        setState((prev) => ({
          ...prev,
          sync: { loading: false, notice: `최근 분석 상태 확인 실패: ${describeParkingOnlyError(error)}` },
        }))
        return null
      } finally {
        if (syncKey === key) {
          syncPromise = null
          syncKey = null
        }
      }
    })()

    return syncPromise
  }

  /**
   * 주차 분석 시작.
   * - 시작 시점의 입력(지점/층/구역/엔진/vehicleRetentionSec)을 고정해 진행 중 입력 변경의 영향을 차단합니다.
   * - 업로드와 폴링은 스토어가 관리하므로 페이지 이동 시 중단되지 않습니다.
   */
  async function startAnalysis({ adminId = null, adminBranchId = null } = {}) {
    if (isRunningState()) return null

    if (adminId != null || adminBranchId != null) {
      setScope(adminId, adminBranchId)
    }

    const { branchId, floorId, zoneId, parkingEngine, vehicleRetentionSecInput } = state.selection
    const videoFile = state.video.file

    if (!branchId || !floorId || !zoneId) {
      setState((prev) => ({ ...prev, inputError: '지점, 층, 주차구역을 모두 선택해 주세요.' }))
      return null
    }
    if (!videoFile) {
      setState((prev) => ({ ...prev, inputError: '주차 영상을 선택해 주세요.' }))
      return null
    }

    const retention = parseVehicleRetentionSec(vehicleRetentionSecInput)
    if (!retention.valid) {
      setState((prev) => ({ ...prev, inputError: retention.error }))
      return null
    }

    stopPolling()
    stopUpload()
    dismissedSessionId = null
    savingIds.clear()

    const token = ++runToken
    starting = true
    const controller = new AbortController()
    uploadController = controller

    const frozenRequest = {
      branchId,
      floorId,
      zoneId,
      parkingEngine,
      parkingVideo: videoFile,
      ...(retention.omit ? {} : { vehicleRetentionSec: retention.value }),
    }
    const frozenOptions = {
      parkingEngine,
      vehicleRetentionSec: retention.omit ? null : retention.value,
    }

    setState((prev) => ({
      ...prev,
      inputError: '',
      sessionError: '',
      session: null,
      rowStates: {},
      uploadProgress: 0,
      submittedOptions: frozenOptions,
      phase: 'uploading',
      sync: { loading: false, notice: '' },
    }))

    try {
      const created = await deps.createParkingOnlySession(frozenRequest, {
        signal: controller.signal,
        onUploadProgress: (pct) => {
          if (token === runToken && !controller.signal.aborted) {
            setState((prev) => (prev.uploadProgress === pct ? prev : { ...prev, uploadProgress: pct }))
          }
        },
      })
      if (controller.signal.aborted || token !== runToken) return null

      if (uploadController === controller) uploadController = null
      starting = false

      const status = String(created.status || 'RUNNING').toUpperCase()
      const normalizedOptions = normalizeParkingOnlyAnalysisOptions(created.analysisOptions)

      setState((prev) => ({
        ...prev,
        phase: phaseFromSessionStatus(status),
        uploadProgress: 100,
        session: {
          sessionId: created.sessionId,
          branchId: Number(branchId),
          floorId: Number(floorId),
          zoneId: Number(zoneId),
          parkingEngine,
          analysisOptions: normalizedOptions,
          status,
          stage: created.stage || 'RECEIVED',
          message: created.message || 'Spring 분석 세션이 접수되었습니다.',
          progress: typeof created.progress === 'number' ? created.progress : null,
          results: Array.isArray(created.results) ? created.results : [],
          analysisLogs: Array.isArray(created.analysisLogs) ? created.analysisLogs : [],
          error: created.error ?? null,
        },
        rowStates: status === 'COMPLETED'
          ? syncRowStatesWithResults({}, created.results ?? [])
          : {},
      }))

      if (!isTerminalStatus(status)) {
        ensurePolling(created.sessionId, token)
      }
      return created
    } catch (error) {
      if (uploadController === controller) uploadController = null
      starting = false
      if (controller.signal.aborted || token !== runToken) return null
      setState((prev) => ({
        ...prev,
        phase: 'upload_failed',
        sessionError: describeParkingOnlyError(error),
      }))
      return null
    }
  }

  function changeRowField(analysisVehicleId, field, value) {
    setState((prev) => {
      const current = prev.rowStates[analysisVehicleId] ?? {
        plateNumber: '',
        entryTime: '',
        saving: false,
        error: '',
        errorCode: '',
        record: null,
      }
      return {
        ...prev,
        rowStates: {
          ...prev.rowStates,
          [analysisVehicleId]: {
            ...current,
            [field]: value,
            error: '',
            errorCode: '',
          },
        },
      }
    })
  }

  async function saveRow(result) {
    const id = result?.analysisVehicleId
    const sessionId = state.session?.sessionId
    if (!sessionId || !id) return null
    if (savingIds.has(id)) return null

    const currentRow = state.rowStates[id] ?? {
      plateNumber: '',
      entryTime: '',
      saving: false,
      error: '',
      errorCode: '',
      record: null,
    }
    const evalState = evaluateParkingOnlyRowSave({
      result,
      rowState: currentRow,
      seats: state.seatsState.seats,
      occupiedSeatIds: state.seatsState.occupiedSeatIds,
      rowStates: state.rowStates,
    })
    if (!evalState.canSave) return null

    const plateNumber = currentRow.plateNumber.trim()
    if (!plateNumber) {
      setState((prev) => ({
        ...prev,
        rowStates: {
          ...prev.rowStates,
          [id]: { ...(prev.rowStates[id] ?? currentRow), error: '번호판을 입력해 주세요.', errorCode: 'VALIDATION' },
        },
      }))
      return null
    }

    const normalizedEntryTime = normalizeLocalEntryTime(currentRow.entryTime)
    if (!normalizedEntryTime) {
      setState((prev) => ({
        ...prev,
        rowStates: {
          ...prev.rowStates,
          [id]: { ...(prev.rowStates[id] ?? currentRow), error: '입차 시각을 정확히 입력해 주세요.', errorCode: 'VALIDATION' },
        },
      }))
      return null
    }

    const token = runToken
    const targetBranch = state.selection.branchId
    const targetFloor = state.selection.floorId
    const targetZone = state.selection.zoneId

    savingIds.add(id)
    setState((prev) => ({
      ...prev,
      rowStates: {
        ...prev.rowStates,
        [id]: {
          ...(prev.rowStates[id] ?? currentRow),
          saving: true,
          error: '',
          errorCode: '',
        },
      },
    }))

    try {
      const savedRecord = await deps.saveParkingOnlyResult(
        sessionId,
        id,
        { plateNumber, entryTime: normalizedEntryTime },
      )
      if (token !== runToken) return null

      setState((prev) => ({
        ...prev,
        rowStates: {
          ...prev.rowStates,
          [id]: {
            ...(prev.rowStates[id] ?? currentRow),
            saving: false,
            error: '',
            errorCode: '',
            record: savedRecord,
          },
        },
      }))

      void loadSeats(targetBranch, targetFloor, targetZone, { keepExisting: true, force: true })
      deps.onOccupancyChanged({
        branchId: targetBranch,
        floorId: targetFloor,
        zoneId: targetZone,
        seatId: savedRecord?.seatId ?? result?.seatId ?? null,
        recordId: savedRecord?.recordId ?? null,
      })
      return savedRecord
    } catch (error) {
      if (token !== runToken) return null
      const code = error instanceof ParkingOnlyApiError ? error.code : 'ERROR'
      const message = describeParkingOnlyError(error)

      setState((prev) => ({
        ...prev,
        rowStates: {
          ...prev.rowStates,
          [id]: {
            ...(prev.rowStates[id] ?? currentRow),
            saving: false,
            error: message,
            errorCode: code,
          },
        },
      }))

      if (code === 'SEAT_OCCUPIED') {
        void loadSeats(targetBranch, targetFloor, targetZone, { keepExisting: true, force: true })
      }
      return null
    } finally {
      savingIds.delete(id)
    }
  }

  return {
    subscribe,
    getSnapshot,
    reset,
    setScope,
    ensureLocationLoaded,
    loadFloors,
    loadZones,
    loadSeats,
    setBranchId,
    setFloorId,
    setZoneId,
    setParkingEngine,
    setVehicleRetentionSecInput,
    setVideoFile,
    syncWithServer,
    startAnalysis,
    cancelUpload,
    clearResults,
    changeRowField,
    saveRow,
  }
}
