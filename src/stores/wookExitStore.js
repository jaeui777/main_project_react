// 출차하기 분석 전용 전역 스토어 및 타임라인 엔진.
// - 기존 실시간 분석 / V2 / 주차하기 스토어와 완전히 분리된 독립 스토어입니다.
// - 분석 중(ANALYZING)에도 수신된 실제 tracking_frame과 이벤트를 비파괴적으로 누적하여
//   원본 영상 + Canvas로 시각적인 실시간 분석을 제공하며, 분석 앞선 미래 장면을 표시하지 않습니다.
// - 분석 완료(COMPLETED) 후에는 서버의 불변 /timeline으로 교체해 앞뒤 탐색·되감기·재재생을 지원하며,
//   재생이나 탐색 때문에 DB 저장 API를 다시 호출하지 않습니다.
// - 되돌리기(undo)는 분석이 완전히 종료되고 서버 can_undo=true인 개별 로그 1건만 허용하며,
//   원본 로그를 삭제하지 않고 '되돌림 완료'로 구분하고 불변 분석 영상 타임라인은 그대로 유지합니다.
// - 페이지 이동(unmount) 시 서버 cancel을 호출하지 않으며, 복귀 시 전용 스토어와 latest/status API로 복원합니다.

import {
  WOOK_EXIT_API_BASE_PATH,
  WOOK_EXIT_INITIAL_MISMATCH_MESSAGE,
  WOOK_EXIT_POLL_INTERVAL_MS,
  WookExitApiError,
  createWookExitExport,
  createWookExitSession,
  describeWookExitError,
  downloadWookExitExportMp4,
  getLatestWookExitSession,
  getWookExitExport,
  getWookExitSession,
  getWookExitTimeline,
  isInitialMismatchSignal,
  normalizeWookExitInitialSnapshot,
  normalizeWookExitLayout,
  normalizeWookExitLogRow,
  normalizeWookExitMetrics,
  normalizeWookExitValidationDetails,
  resolveWookExitUrl,
  streamWookExitEvents,
  undoWookExitEvent,
  wookExitApiUrl,
} from '../api/wookExitApi.js'
import {
  computeContainRect,
  mapNormalizedBboxToCanvas,
  mapNormalizedPointToCanvas,
  syncCanvasBackingSize,
} from '../pages/wookLiveOverlayRenderer.js'

export const WOOK_EXIT_TIMELINE_CONFIG = Object.freeze({
  MAX_FRAME_HOLD_MS: 1000,    // 마지막 관측 프레임 유지 상한 (긴 미분석 구간 잔상·임의 박스 방지)
  CHECKPOINT_STRIDE: 32,      // 이벤트 체크포인트 간격
  SEEK_STEP_MS: 5000,         // 5초 앞/뒤 이동 단위
  UI_SYNC_INTERVAL_MS: 120,   // 경량 재생 HUD 갱신 주기
  LIVE_PAUSE_MARGIN_MS: 80,   // 실시간 분석 중 분석 선단 도달 시 일시정지 여유
  LIVE_RESUME_BUFFER_MS: 350, // 실시간 분석 중 자동 재개 최소 버퍼
})

const ACTIVE_SESSION_STATUSES = new Set(['VALIDATING', 'ANALYZING'])
const TERMINAL_SESSION_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELED'])
const ACTIVE_EXPORT_STATUSES = new Set(['QUEUED', 'RENDERING'])
const PLAYBACK_STORAGE_PREFIX = 'wook-exit-playback:'
const MAX_STREAM_RECONNECTS = 6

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

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function isValidTimeMs(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function normalizeId(value) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text.length > 0 ? text : null
}

function normalizeBbox(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return null
  const coords = bbox.map(Number)
  if (coords.some((n) => !Number.isFinite(n))) return null
  const [x1, y1, x2, y2] = coords
  if (x2 <= x1 || y2 <= y1) return null
  return Object.freeze([x1, y1, x2, y2])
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

export function isActiveWookExitStatus(status) {
  return ACTIVE_SESSION_STATUSES.has(String(status ?? '').toUpperCase())
}

export function isTerminalWookExitStatus(status) {
  return TERMINAL_SESSION_STATUSES.has(String(status ?? '').toUpperCase())
}

/* ───────────── 비파괴 / 불변 출차 타임라인 엔진 ───────────── */

function normalizeTrack(raw) {
  if (!isObject(raw)) return null
  const bbox = normalizeBbox(raw.bbox)
  if (!bbox) return null
  return Object.freeze({
    trackId: normalizeId(raw.track_id ?? raw.trackId),
    analysisVehicleId: normalizeId(raw.analysis_vehicle_id ?? raw.analysisVehicleId),
    vehicleId: normalizeId(raw.vehicle_id ?? raw.vehicleId),
    recordId: normalizeId(raw.record_id ?? raw.recordId),
    plateNumber: normalizeId(raw.plate_number ?? raw.plateNumber ?? raw.plate),
    originSeatId: normalizeId(raw.origin_seat_id ?? raw.originSeatId ?? raw.seat_id ?? raw.seatId),
    originSeatNo: normalizeId(raw.origin_seat_no ?? raw.originSeatNo ?? raw.seat_no ?? raw.seatNo),
    bbox,
    observed: raw.observed !== false,
    metrics: normalizeWookExitMetrics(raw),
  })
}

function normalizeFrame(raw, orderIndex) {
  if (!isObject(raw)) return null
  const payload = isObject(raw.data) ? raw.data : raw
  const ptsMs = isValidTimeMs(payload.pts_ms)
    ? payload.pts_ms
    : isValidTimeMs(payload.ptsMs)
      ? payload.ptsMs
      : isValidTimeMs(raw.video_time_ms)
        ? raw.video_time_ms
        : isValidTimeMs(raw.videoTimeMs)
          ? raw.videoTimeMs
          : null
  if (ptsMs === null) return null

  const tracks = Array.isArray(payload.tracks)
    ? Object.freeze(payload.tracks.map(normalizeTrack).filter(Boolean))
    : Object.freeze([])
  const sourceWidth = Number(payload.source_width ?? payload.sourceWidth)
  const sourceHeight = Number(payload.source_height ?? payload.sourceHeight)

  return Object.freeze({
    frameIndex: Number.isSafeInteger(payload.frame_index ?? payload.frameIndex)
      ? (payload.frame_index ?? payload.frameIndex)
      : orderIndex,
    ptsMs,
    sourceWidth: Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : null,
    sourceHeight: Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : null,
    tracks,
    order: orderIndex,
  })
}

const TIMELINE_EVENT_TYPES = new Set([
  'seat_departed',
  'seat_state_saved',
  'seat_state_save_failed',
  'track_disappeared',
])

function normalizeTimelineEvent(raw, orderIndex) {
  if (!isObject(raw)) return null
  const type = normalizeId(raw.type)
  if (!type || !TIMELINE_EVENT_TYPES.has(type)) return null

  const data = isObject(raw.data) ? raw.data : {}
  const videoTimeMs = isValidTimeMs(raw.video_time_ms)
    ? raw.video_time_ms
    : isValidTimeMs(raw.videoTimeMs)
      ? raw.videoTimeMs
      : isValidTimeMs(data.departed_video_time_ms)
        ? data.departed_video_time_ms
        : isValidTimeMs(data.video_time_ms)
          ? data.video_time_ms
          : isValidTimeMs(data.pts_ms)
            ? data.pts_ms
            : 0
  const eventSeq = Number.isSafeInteger(raw.event_seq ?? raw.eventSeq)
    ? (raw.event_seq ?? raw.eventSeq)
    : orderIndex + 1

  return Object.freeze({
    eventSeq,
    type,
    videoTimeMs,
    data,
    order: orderIndex,
  })
}

function findLastIndexAtOrBefore(list, targetMs, getTime) {
  let lo = 0
  let hi = list.length - 1
  let best = -1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (getTime(list[mid]) <= targetMs) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

function vehicleLookupKey(item) {
  return item?.analysisVehicleId
    ? `av:${item.analysisVehicleId}`
    : item?.trackId
      ? `tr:${item.trackId}`
      : item?.vehicleId
        ? `vh:${item.vehicleId}`
        : item?.originSeatId
          ? `seat:${item.originSeatId}`
          : null
}

function cloneEventState(source) {
  const vehicles = new Map()
  for (const [k, v] of source.vehicles.entries()) {
    vehicles.set(k, { ...v })
  }
  const seats = new Map()
  for (const [k, v] of source.seats.entries()) {
    seats.set(k, { ...v })
  }
  return { vehicles, seats }
}

/**
 * 실시간 분석 중 비파괴 누적(finalized=false) 및 완료 후 불변 재생(finalized=true)을 모두 지원하는 타임라인.
 * - 과거 프레임이나 이벤트를 소비하며 삭제하지 않습니다.
 * - queryAt(playbackTimeMs)는 playbackTimeMs 이하의 프레임·이벤트만 반영해 미래 판정이 앞서 노출되지 않게 합니다.
 * - 되돌리기(seat_undo_saved)는 이 타임라인에 반영하지 않아 원래 분석 영상 결과를 그대로 유지합니다.
 */
export function createWookExitTimeline(rawData = {}, customConfig = {}) {
  const config = { ...WOOK_EXIT_TIMELINE_CONFIG, ...customConfig }
  const raw = isObject(rawData) ? rawData : {}

  const sessionId = normalizeId(raw.session_id ?? raw.sessionId)
  const finalized = Boolean(raw.finalized)
  let initialSnapshot = normalizeWookExitInitialSnapshot(raw.initial_snapshot ?? raw.initialSnapshot)
  let layout = normalizeWookExitLayout(raw.layout, initialSnapshot?.seats) ?? initialSnapshot?.layout ?? null

  const frames = []
  const frameKeys = new Set()
  const events = []
  const eventSeqs = new Set()

  let declaredDurationMs = isValidTimeMs(raw.duration_ms ?? raw.durationMs)
    ? (raw.duration_ms ?? raw.durationMs)
    : 0
  let analyzedUntilMs = 0
  let revision = 0

  // 초기 차량·면 인덱스
  let byAnalysisVehicleId = new Map()
  let byTrackId = new Map()
  let byVehicleId = new Map()
  let bySeatId = new Map()
  let baseState = { vehicles: new Map(), seats: new Map() }

  let checkpoints = []
  let checkpointsDirty = true
  let cachedEventIndex = -1
  let cachedState = cloneEventState(baseState)

  function rebuildInitialIndexes() {
    byAnalysisVehicleId = new Map()
    byTrackId = new Map()
    byVehicleId = new Map()
    bySeatId = new Map()

    const vehicles = new Map()
    const seats = new Map()

    if (initialSnapshot?.seats) {
      for (const seat of initialSnapshot.seats) {
        seats.set(seat.seatId, {
          seatId: seat.seatId,
          seatNo: seat.seatNo,
          active: seat.active !== false,
          dbStatusAtTime: seat.occupancyStatus ?? 'EMPTY',
          departurePending: false,
          saveFailed: false,
          plateNumber: seat.plateNumber ?? null,
        })
      }
    }

    if (initialSnapshot?.vehicles) {
      for (const v of initialSnapshot.vehicles) {
        const key = vehicleLookupKey(v)
        if (!key) continue
        const info = {
          key,
          analysisVehicleId: v.analysisVehicleId,
          trackId: v.trackId,
          vehicleId: v.vehicleId,
          recordId: v.recordId,
          plateNumber: v.plateNumber,
          originSeatId: v.originSeatId,
          originSeatNo: v.originSeatNo,
          metrics: v.metrics,
        }
        if (v.analysisVehicleId) byAnalysisVehicleId.set(v.analysisVehicleId, info)
        if (v.trackId) byTrackId.set(v.trackId, info)
        if (v.vehicleId) byVehicleId.set(v.vehicleId, info)
        if (v.originSeatId) bySeatId.set(v.originSeatId, info)

        vehicles.set(key, {
          status: 'PARKED',
          plateNumber: v.plateNumber,
          originSeatId: v.originSeatId,
          originSeatNo: v.originSeatNo,
          departedVideoTimeMs: null,
          savedAt: null,
          failureReason: null,
          disappeared: false,
          metrics: v.metrics,
        })

        if (v.originSeatId && !seats.has(v.originSeatId)) {
          seats.set(v.originSeatId, {
            seatId: v.originSeatId,
            seatNo: v.originSeatNo ?? v.originSeatId,
            active: true,
            dbStatusAtTime: 'OCCUPIED',
            departurePending: false,
            saveFailed: false,
            plateNumber: v.plateNumber ?? null,
          })
        } else if (v.originSeatId && seats.has(v.originSeatId)) {
          const existingSeat = seats.get(v.originSeatId)
          if (!existingSeat.plateNumber && v.plateNumber) {
            existingSeat.plateNumber = v.plateNumber
          }
          existingSeat.dbStatusAtTime = 'OCCUPIED'
        }
      }
    }

    baseState = { vehicles, seats }
    checkpointsDirty = true
    cachedEventIndex = -1
    cachedState = cloneEventState(baseState)
  }

  function resolveInitialVehicle(ref) {
    if (!ref) return null
    const av = normalizeId(ref.analysisVehicleId ?? ref.analysis_vehicle_id)
    if (av && byAnalysisVehicleId.has(av)) return byAnalysisVehicleId.get(av)
    const tr = normalizeId(ref.trackId ?? ref.track_id)
    if (tr && byTrackId.has(tr)) return byTrackId.get(tr)
    const vh = normalizeId(ref.vehicleId ?? ref.vehicle_id)
    if (vh && byVehicleId.has(vh)) return byVehicleId.get(vh)
    const seatId = normalizeId(ref.originSeatId ?? ref.origin_seat_id ?? ref.seatId ?? ref.seat_id)
    if (seatId && bySeatId.has(seatId)) return bySeatId.get(seatId)
    return null
  }

  function applyEventToState(event, working) {
    const { type, data, videoTimeMs } = event
    const initial = resolveInitialVehicle(data)
    const key = initial?.key ?? vehicleLookupKey({
      analysisVehicleId: normalizeId(data.analysis_vehicle_id ?? data.analysisVehicleId),
      trackId: normalizeId(data.track_id ?? data.trackId),
      vehicleId: normalizeId(data.vehicle_id ?? data.vehicleId),
      originSeatId: normalizeId(data.origin_seat_id ?? data.originSeatId ?? data.seat_id ?? data.seatId),
    })

    const seatId = normalizeId(data.origin_seat_id ?? data.originSeatId ?? data.seat_id ?? data.seatId)
      ?? initial?.originSeatId
      ?? null
    const seatNo = normalizeId(data.origin_seat_no ?? data.originSeatNo ?? data.seat_no ?? data.seatNo)
      ?? initial?.originSeatNo
      ?? (seatId ? layout?.seatNoById?.get(seatId) ?? null : null)
    const plateNumber = normalizeId(data.plate_number ?? data.plateNumber ?? data.plate)
      ?? initial?.plateNumber
      ?? null

    if (key) {
      const prev = working.vehicles.get(key) ?? {
        status: 'PARKED',
        plateNumber,
        originSeatId: seatId,
        originSeatNo: seatNo,
        departedVideoTimeMs: null,
        savedAt: null,
        failureReason: null,
        disappeared: false,
        metrics: initial?.metrics ?? null,
      }
      const next = {
        ...prev,
        plateNumber: plateNumber ?? prev.plateNumber,
        originSeatId: seatId ?? prev.originSeatId,
        originSeatNo: seatNo ?? prev.originSeatNo,
        metrics: normalizeWookExitMetrics(data, prev.metrics) ?? prev.metrics,
      }

      if (type === 'seat_departed') {
        if (next.status !== 'EXITING') {
          next.status = 'DEPARTED_SAVING'
        }
        next.departedVideoTimeMs = isValidTimeMs(data.departed_video_time_ms ?? data.departedVideoTimeMs)
          ? (data.departed_video_time_ms ?? data.departedVideoTimeMs)
          : videoTimeMs
      } else if (type === 'seat_state_saved') {
        next.status = 'EXITING'
        next.savedAt = normalizeId(data.saved_at ?? data.savedAt ?? data.applied_at ?? data.appliedAt)
        next.failureReason = null
      } else if (type === 'seat_state_save_failed') {
        next.status = 'SAVE_FAILED'
        next.failureReason = normalizeId(data.reason ?? data.error_message ?? data.errorMessage ?? data.message)
      } else if (type === 'track_disappeared') {
        next.disappeared = true
      }

      working.vehicles.set(key, next)
    }

    if (seatId) {
      const prevSeat = working.seats.get(seatId) ?? {
        seatId,
        seatNo: seatNo ?? seatId,
        active: true,
        dbStatusAtTime: 'OCCUPIED',
        departurePending: false,
        saveFailed: false,
        plateNumber,
      }
      const nextSeat = { ...prevSeat }
      if (type === 'seat_departed') {
        // Python 이탈 감지 시점에는 DB 빈자리를 단정하지 않고 이탈 감지·저장 중만 표시
        if (nextSeat.dbStatusAtTime !== 'EMPTY') {
          nextSeat.departurePending = true
          nextSeat.saveFailed = false
        }
      } else if (type === 'seat_state_saved') {
        nextSeat.dbStatusAtTime = 'EMPTY'
        nextSeat.departurePending = false
        nextSeat.saveFailed = false
      } else if (type === 'seat_state_save_failed') {
        // 저장 실패 시 빈자리로 확정하지 않음
        nextSeat.departurePending = false
        nextSeat.saveFailed = true
      }
      working.seats.set(seatId, nextSeat)
    }
  }

  function ensureCheckpoints() {
    if (!checkpointsDirty) return
    const stride = Math.max(1, config.CHECKPOINT_STRIDE)
    checkpoints = []
    const working = cloneEventState(baseState)
    for (let i = 0; i < events.length; i += 1) {
      applyEventToState(events[i], working)
      if ((i + 1) % stride === 0) {
        checkpoints.push({ eventIndex: i, snapshot: cloneEventState(working) })
      }
    }
    checkpointsDirty = false
    cachedEventIndex = -1
    cachedState = cloneEventState(baseState)
  }

  function stateAtEventIndex(targetIndex) {
    ensureCheckpoints()
    if (targetIndex < 0) {
      if (cachedEventIndex !== -1) {
        cachedEventIndex = -1
        cachedState = cloneEventState(baseState)
      }
      return cachedState
    }
    if (targetIndex === cachedEventIndex) return cachedState

    const stride = Math.max(1, config.CHECKPOINT_STRIDE)
    if (targetIndex > cachedEventIndex && (targetIndex - cachedEventIndex) < stride) {
      for (let i = cachedEventIndex + 1; i <= targetIndex; i += 1) {
        applyEventToState(events[i], cachedState)
      }
      cachedEventIndex = targetIndex
      return cachedState
    }

    const cpSlot = Math.floor((targetIndex + 1) / stride) - 1
    let startIndex
    if (cpSlot >= 0 && cpSlot < checkpoints.length) {
      const cp = checkpoints[cpSlot]
      cachedState = cloneEventState(cp.snapshot)
      startIndex = cp.eventIndex + 1
    } else {
      cachedState = cloneEventState(baseState)
      startIndex = 0
    }
    for (let i = startIndex; i <= targetIndex; i += 1) {
      applyEventToState(events[i], cachedState)
    }
    cachedEventIndex = targetIndex
    return cachedState
  }

  function insertFrameSorted(frame) {
    const key = `${frame.ptsMs}:${frame.frameIndex}`
    if (frameKeys.has(key)) return false
    frameKeys.add(key)
    if (frames.length === 0 || frames[frames.length - 1].ptsMs <= frame.ptsMs) {
      frames.push(frame)
    } else {
      const idx = findLastIndexAtOrBefore(frames, frame.ptsMs, (f) => f.ptsMs)
      frames.splice(idx + 1, 0, frame)
    }
    if (frame.ptsMs > analyzedUntilMs) {
      analyzedUntilMs = frame.ptsMs
    }
    revision += 1
    return true
  }

  function insertEventSorted(event) {
    if (eventSeqs.has(event.eventSeq)) return false
    eventSeqs.add(event.eventSeq)
    if (events.length === 0 || events[events.length - 1].videoTimeMs <= event.videoTimeMs) {
      events.push(event)
    } else {
      const idx = findLastIndexAtOrBefore(events, event.videoTimeMs, (e) => e.videoTimeMs)
      events.splice(idx + 1, 0, event)
    }
    checkpointsDirty = true
    revision += 1
    return true
  }

  rebuildInitialIndexes()

  // 초기 프레임·이벤트 로드
  if (Array.isArray(raw.frames)) {
    raw.frames.forEach((item, idx) => {
      const normalized = normalizeFrame(item, idx)
      if (normalized) insertFrameSorted(normalized)
    })
  }
  if (Array.isArray(raw.events)) {
    raw.events.forEach((item, idx) => {
      const normalized = normalizeTimelineEvent(item, idx)
      if (normalized) insertEventSorted(normalized)
    })
  }

  const lastFrameMs = frames.length > 0 ? frames[frames.length - 1].ptsMs : 0
  const lastEventMs = events.length > 0 ? events[events.length - 1].videoTimeMs : 0
  if (finalized) {
    declaredDurationMs = Math.max(declaredDurationMs, lastFrameMs, lastEventMs)
    analyzedUntilMs = declaredDurationMs
    Object.freeze(frames)
    Object.freeze(events)
  }

  function updateInitialSnapshot(nextSnapshot) {
    if (finalized) return false
    const normalized = normalizeWookExitInitialSnapshot(nextSnapshot)
    if (!normalized) return false
    initialSnapshot = normalized
    if (normalized.layout) layout = normalized.layout
    rebuildInitialIndexes()
    revision += 1
    return true
  }

  function appendFrame(rawFrame) {
    if (finalized) return false
    const normalized = normalizeFrame(rawFrame, frames.length)
    if (!normalized) return false
    return insertFrameSorted(normalized)
  }

  function appendEvent(rawEvent) {
    if (finalized) return false
    const normalized = normalizeTimelineEvent(rawEvent, events.length)
    if (!normalized) return false
    return insertEventSorted(normalized)
  }

  function setDurationMs(ms) {
    if (finalized) return
    if (isValidTimeMs(ms) && ms > declaredDurationMs) {
      declaredDurationMs = ms
    }
  }

  function queryAt(rawTimeMs) {
    const playbackTimeMs = isValidTimeMs(rawTimeMs) ? rawTimeMs : 0
    const frameIdx = findLastIndexAtOrBefore(frames, playbackTimeMs, (f) => f.ptsMs)
    const candidateFrame = frameIdx >= 0 ? frames[frameIdx] : null

    const frameFresh = candidateFrame !== null
      && playbackTimeMs >= candidateFrame.ptsMs
      && (playbackTimeMs - candidateFrame.ptsMs) <= config.MAX_FRAME_HOLD_MS

    const eventIdx = findLastIndexAtOrBefore(events, playbackTimeMs, (e) => e.videoTimeMs)
    const eventState = stateAtEventIndex(eventIdx)

    const activeTracks = []
    if (frameFresh) {
      for (const track of candidateFrame.tracks) {
        if (!track.observed) continue
        const initial = resolveInitialVehicle(track)
        const key = initial?.key ?? vehicleLookupKey(track)
        const vState = key ? eventState.vehicles.get(key) ?? null : null

        const plateNumber = vState?.plateNumber ?? track.plateNumber ?? initial?.plateNumber ?? null
        const originSeatId = vState?.originSeatId ?? track.originSeatId ?? initial?.originSeatId ?? null
        const originSeatNo = vState?.originSeatNo
          ?? track.originSeatNo
          ?? initial?.originSeatNo
          ?? (originSeatId ? layout?.seatNoById?.get(originSeatId) ?? null : null)

        // 초기 검증 통과 후 기본 상태는 '주차됨(PARKED)'
        const visualStatus = vState?.status ?? 'PARKED'
        const statusLabel = visualStatus === 'EXITING'
          ? '출차 중'
          : visualStatus === 'DEPARTED_SAVING'
            ? '이탈 감지 · 저장 중'
            : visualStatus === 'SAVE_FAILED'
              ? '저장 실패'
              : '주차됨'

        const resolvedTrackId = track.trackId ?? initial?.trackId ?? null
        const trackTag = resolvedTrackId ? `추적 #${resolvedTrackId}` : null
        // 추적 ID와 연결된 DB 차량번호를 함께 구분 표시하며, 차량번호를 추적 ID 자체로 사용하지 않습니다.
        const primaryLabel = plateNumber && trackTag
          ? `${trackTag} · ${plateNumber}`
          : plateNumber
            ?? trackTag
            ?? (track.analysisVehicleId ? `분석 ${track.analysisVehicleId}` : '차량')
        const displayLabel = originSeatNo
          ? `${primaryLabel} · ${originSeatNo} · ${statusLabel}`
          : `${primaryLabel} · ${statusLabel}`

        const metrics = normalizeWookExitMetrics(
          track.metrics,
          normalizeWookExitMetrics(vState?.metrics, initial?.metrics),
        )

        activeTracks.push({
          trackId: resolvedTrackId,
          analysisVehicleId: track.analysisVehicleId ?? initial?.analysisVehicleId ?? null,
          vehicleId: track.vehicleId ?? initial?.vehicleId ?? null,
          recordId: track.recordId ?? initial?.recordId ?? null,
          bbox: track.bbox,
          plateNumber,
          originSeatId,
          originSeatNo,
          visualStatus,
          statusLabel,
          primaryLabel,
          displayLabel,
          metrics,
        })
      }
    }

    return {
      playbackTimeMs,
      frame: frameFresh ? candidateFrame : null,
      layout,
      tracks: activeTracks,
      seatStates: eventState.seats,
    }
  }

  return {
    sessionId,
    finalized,
    config,
    get durationMs() {
      return Math.max(declaredDurationMs, analyzedUntilMs)
    },
    get analyzedUntilMs() {
      return finalized ? Math.max(declaredDurationMs, analyzedUntilMs) : analyzedUntilMs
    },
    get frameCount() {
      return frames.length
    },
    get eventCount() {
      return events.length
    },
    get revision() {
      return revision
    },
    get layout() {
      return layout
    },
    get initialSnapshot() {
      return initialSnapshot
    },
    updateInitialSnapshot,
    appendFrame,
    appendEvent,
    setDurationMs,
    queryAt,
  }
}

/* ───────────── 주차면 점유 상태 · 되돌리기 판정 · 상태 요약 유틸 ───────────── */

/**
 * 현재 구역의 주차면별 DB 점유 상태 + 관리자 사용금지(읽기 전용) + 이탈/저장 진행 상태를 조합합니다.
 * - 관리자 사용금지(active=false)와 물리적 빈자리(EMPTY)를 혼동하지 않습니다.
 * - Python seat_departed(SAVING)나 저장 실패(FAILED)에서는 DB 빈자리(EMPTY)로 확정하지 않습니다.
 */
export { buildCurrentSeatStates as buildWookExitSeatStates } from '../utils/parkingCurrentState.js'

/**
 * 첫 화면 검증 통과 후 추적 ID와 연결된 DB 차량번호·vehicleId·recordId·주차면 목록을 구성합니다.
 * - 차량번호를 추적 ID로 대체하지 않고 서버가 부여한 trackId만 추적 ID로 표시합니다.
 */
export function buildWookExitTrackedVehicles({ initialSnapshot = null, logs = [], phase = 'idle' } = {}) {
  const byKey = new Map()
  const order = []

  const keyFor = (item) => {
    if (item?.analysisVehicleId) return `av:${item.analysisVehicleId}`
    if (item?.trackId) return `tr:${item.trackId}`
    if (item?.recordId) return `rec:${item.recordId}`
    if (item?.vehicleId) return `vh:${item.vehicleId}`
    if (item?.originSeatId) return `seat:${item.originSeatId}`
    return null
  }

  for (const v of initialSnapshot?.vehicles ?? []) {
    const key = keyFor(v)
    if (!key) continue
    if (!byKey.has(key)) {
      order.push(key)
      byKey.set(key, {
        key,
        trackId: v.trackId ?? null,
        analysisVehicleId: v.analysisVehicleId ?? null,
        plateNumber: v.plateNumber ?? null,
        vehicleId: v.vehicleId ?? null,
        recordId: v.recordId ?? null,
        originSeatId: v.originSeatId ?? null,
        originSeatNo: v.originSeatNo ?? null,
        metrics: v.metrics ?? null,
        applyStatus: 'PARKED',
        disappeared: false,
      })
    }
  }

  for (const log of Array.isArray(logs) ? logs : []) {
    const matchKey = [...byKey.keys()].find((k) => {
      const existing = byKey.get(k)
      if (log.analysisVehicleId && existing.analysisVehicleId === log.analysisVehicleId) return true
      if (log.trackId && existing.trackId === log.trackId) return true
      if (log.recordId && existing.recordId === log.recordId) return true
      if (log.originSeatId && existing.originSeatId === log.originSeatId && log.vehicleId && existing.vehicleId === log.vehicleId) return true
      return false
    }) ?? keyFor(log)
    if (!matchKey) continue

    const prev = byKey.get(matchKey) ?? {
      key: matchKey,
      trackId: null,
      analysisVehicleId: null,
      plateNumber: null,
      vehicleId: null,
      recordId: null,
      originSeatId: null,
      originSeatNo: null,
      metrics: null,
      applyStatus: 'PARKED',
      disappeared: false,
    }
    if (!byKey.has(matchKey)) order.push(matchKey)
    byKey.set(matchKey, {
      ...prev,
      trackId: log.trackId ?? prev.trackId,
      analysisVehicleId: log.analysisVehicleId ?? prev.analysisVehicleId,
      plateNumber: log.plateNumber ?? prev.plateNumber,
      vehicleId: log.vehicleId ?? prev.vehicleId,
      recordId: log.recordId ?? prev.recordId,
      originSeatId: log.originSeatId ?? prev.originSeatId,
      originSeatNo: log.originSeatNo ?? prev.originSeatNo,
      metrics: normalizeWookExitMetrics(log.metrics, prev.metrics) ?? prev.metrics,
      applyStatus: log.applyStatus ?? prev.applyStatus,
      disappeared: Boolean(log.disappeared || prev.disappeared),
    })
  }

  return order.map((k) => {
    const item = byKey.get(k)
    let statusLabel = phase === 'analyzing' ? '추적 중 · 주차됨' : '주차됨'
    let statusTone = 'run'
    if (item.applyStatus === 'SAVING') {
      statusLabel = '이탈 감지 · 저장 중'
      statusTone = 'warn'
    } else if (item.applyStatus === 'SAVED') {
      statusLabel = '출차 중 (저장 완료)'
      statusTone = 'ok'
    } else if (item.applyStatus === 'FAILED') {
      statusLabel = '저장 실패'
      statusTone = 'bad'
    } else if (item.applyStatus === 'UNDONE') {
      statusLabel = '되돌림 완료 (주차됨)'
      statusTone = 'muted'
    } else if (item.disappeared) {
      statusLabel = '화면 이탈'
      statusTone = 'muted'
    }
    return {
      ...item,
      statusLabel,
      statusTone,
    }
  })
}

/**
 * 로그별 되돌리기 가능 여부와 차단 사유를 계산합니다.
 * - 분석이 완전히 종료(COMPLETED/FAILED/CANCELED)되기 전에는 항상 차단합니다.
 * - 종료 후에도 서버의 can_undo 판정(strict true)을 따릅니다.
 */
export function canUndoWookExitLog(log, sessionStatus, undoingEventIds = null) {
  if (!log) return { allowed: false, reason: '' }

  if (log.applyStatus === 'UNDONE') {
    return { allowed: false, reason: '되돌림 완료' }
  }
  if (!isTerminalWookExitStatus(sessionStatus)) {
    return {
      allowed: false,
      reason: log.undoBlockReason || '분석이 완전히 종료된 후 되돌릴 수 있습니다.',
    }
  }
  if (log.applyStatus === 'SAVING') {
    return { allowed: false, reason: '서버 저장이 완료되지 않았습니다.' }
  }
  if (log.applyStatus === 'FAILED') {
    return { allowed: false, reason: log.undoBlockReason || '저장 실패 항목은 되돌릴 수 없습니다.' }
  }
  if (log.applyStatus !== 'SAVED') {
    return { allowed: false, reason: log.undoBlockReason || '되돌릴 출차 저장 기록이 없습니다.' }
  }
  if (log.canUndo !== true) {
    return {
      allowed: false,
      reason: log.undoBlockReason || '현재 서버 상태에서는 되돌릴 수 없습니다.',
    }
  }
  if (!log.eventId || log.version == null) {
    return { allowed: false, reason: '이벤트 ID 또는 버전 정보가 없습니다.' }
  }
  if (undoingEventIds && undoingEventIds.has(log.eventId)) {
    return { allowed: false, reason: '되돌리기 요청 처리 중…' }
  }
  return { allowed: true, reason: '' }
}

export function deriveWookExitStatus({ phase, session = null, errorMessage = '', validationMismatch = false }) {
  const matchedVehicleCount = session?.initialSnapshot?.vehicles?.length ?? 0

  if (phase === 'validation_failed' || validationMismatch) {
    return {
      label: '첫 화면 불일치',
      tone: 'bad',
      detail: WOOK_EXIT_INITIAL_MISMATCH_MESSAGE,
      progressText: '',
      stagePercent: null,
      validationStatus: 'mismatch',
      validationLabel: '첫 화면 불일치',
      trackingStatus: 'stopped',
      trackingLabel: '중단됨',
    }
  }
  if (phase === 'expired') {
    return {
      label: '보관 만료',
      tone: 'warn',
      detail: errorMessage || '세션 보관 기간이 만료되었습니다. 새 출차 분석을 시작해 주세요.',
      progressText: '',
      stagePercent: null,
      validationStatus: 'idle',
      validationLabel: '만료됨',
      trackingStatus: 'stopped',
      trackingLabel: '만료됨',
    }
  }
  if (phase === 'uploading') {
    return {
      label: '영상 업로드 중',
      tone: 'run',
      detail: '출차 영상을 서버로 전송하고 있습니다.',
      progressText: '',
      stagePercent: null,
      validationStatus: 'validating',
      validationLabel: '업로드 · 검증 준비 중',
      trackingStatus: 'idle',
      trackingLabel: '대기',
    }
  }
  if (phase === 'validating') {
    return {
      label: '첫 화면 검증 중',
      tone: 'run',
      detail: '선택 구역의 현재 DB 점유 정보와 출차 영상 첫 프레임의 차량 배치를 비교하고 있습니다.',
      progressText: '',
      stagePercent: null,
      validationStatus: 'validating',
      validationLabel: '첫 화면 검증 중',
      trackingStatus: 'idle',
      trackingLabel: '검증 대기',
    }
  }
  if (phase === 'analyzing') {
    const processed = session?.processedFrames
    const total = session?.totalFrames
    let progressText = ''
    let stagePercent = null
    if (typeof processed === 'number' && typeof total === 'number' && total > 0) {
      stagePercent = Math.min(100, Math.max(0, Math.round((processed / total) * 100)))
      progressText = `${processed.toLocaleString('ko-KR')} / ${total.toLocaleString('ko-KR')} 프레임 (${stagePercent}%)`
    } else if (typeof processed === 'number' && processed > 0) {
      progressText = `${processed.toLocaleString('ko-KR')} 프레임 처리됨`
    } else if (typeof session?.processedUntilMs === 'number' && session.processedUntilMs > 0) {
      progressText = `${(session.processedUntilMs / 1000).toFixed(1)}초 구간 분석됨`
    }
    return {
      label: '첫 화면 일치 · 추적 중',
      tone: 'run',
      detail: session?.message || '첫 화면과 현재 DB가 일치해 차량별 추적 ID를 부여하고 실시간으로 출차를 추적하고 있습니다.',
      progressText,
      stagePercent,
      validationStatus: 'matched',
      validationLabel: matchedVehicleCount > 0 ? `첫 화면 일치 (${matchedVehicleCount}대 연결)` : '첫 화면 일치',
      trackingStatus: 'tracking',
      trackingLabel: '추적 중',
    }
  }
  if (phase === 'ready') {
    return {
      label: '분석 완료',
      tone: 'ok',
      detail: '출차 분석이 완료되었습니다. 저장된 불변 타임라인으로 재생·탐색하거나 개별 로그를 되돌릴 수 있습니다.',
      progressText: '',
      stagePercent: null,
      validationStatus: 'matched',
      validationLabel: matchedVehicleCount > 0 ? `첫 화면 일치 (${matchedVehicleCount}대 연결)` : '첫 화면 일치',
      trackingStatus: 'completed',
      trackingLabel: '추적 완료',
    }
  }
  if (phase === 'canceled') {
    return {
      label: '취소됨',
      tone: 'muted',
      detail: '출차 분석이 취소되어 종료되었습니다.',
      progressText: '',
      stagePercent: null,
      validationStatus: session?.initialSnapshot?.valid ? 'matched' : 'idle',
      validationLabel: session?.initialSnapshot?.valid ? '첫 화면 일치' : '취소됨',
      trackingStatus: 'stopped',
      trackingLabel: '취소됨',
    }
  }
  if (phase === 'error') {
    return {
      label: '오류',
      tone: 'bad',
      detail: errorMessage || session?.error?.message || '출차 분석 중 오류가 발생했습니다.',
      progressText: '',
      stagePercent: null,
      validationStatus: session?.initialSnapshot?.valid ? 'matched' : 'idle',
      validationLabel: session?.initialSnapshot?.valid ? '첫 화면 일치' : '오류',
      trackingStatus: 'stopped',
      trackingLabel: '중단됨',
    }
  }
  return {
    label: '대기',
    tone: 'muted',
    detail: '층·주차구역과 출차 영상 1개를 선택한 뒤 분석 시작을 눌러 주세요.',
    progressText: '',
    stagePercent: null,
    validationStatus: 'idle',
    validationLabel: '대기',
    trackingStatus: 'idle',
    trackingLabel: '대기',
  }
}

/* ───────────── 로그 병합 헬퍼 ───────────── */

function matchLogIndex(logs, incoming) {
  return logs.findIndex((item) => {
    if (incoming.eventId && item.eventId && incoming.eventId === item.eventId) return true
    if (incoming.analysisVehicleId && item.analysisVehicleId && incoming.analysisVehicleId === item.analysisVehicleId) {
      if (!incoming.eventId || !item.eventId) return true
    }
    if (incoming.originSeatId && item.originSeatId && incoming.originSeatId === item.originSeatId) {
      if (incoming.vehicleId && item.vehicleId && incoming.vehicleId === item.vehicleId && (!incoming.eventId || !item.eventId)) {
        return true
      }
    }
    return false
  })
}

function mergeLogEntry(logs, patch) {
  const normalized = normalizeWookExitLogRow(patch)
  if (!normalized) return logs
  const idx = matchLogIndex(logs, normalized)
  if (idx === -1) {
    return [...logs, normalized]
  }
  const prev = logs[idx]
  const merged = {
    ...prev,
    ...normalized,
    rowKey: normalized.eventId ? `ev:${normalized.eventId}` : prev.rowKey,
    eventId: normalized.eventId ?? prev.eventId,
    version: normalized.version ?? prev.version,
    analysisVehicleId: normalized.analysisVehicleId ?? prev.analysisVehicleId,
    trackId: normalized.trackId ?? prev.trackId,
    vehicleId: normalized.vehicleId ?? prev.vehicleId,
    recordId: normalized.recordId ?? prev.recordId,
    plateNumber: normalized.plateNumber ?? prev.plateNumber,
    originSeatId: normalized.originSeatId ?? prev.originSeatId,
    originSeatNo: normalized.originSeatNo ?? prev.originSeatNo,
    departedVideoTimeMs: normalized.departedVideoTimeMs ?? prev.departedVideoTimeMs,
    savedAt: normalized.savedAt ?? prev.savedAt,
    undoneAt: normalized.undoneAt ?? prev.undoneAt,
    recordStatus: normalized.recordStatus ?? prev.recordStatus,
    seatStatus: normalized.seatStatus ?? prev.seatStatus,
    exitTime: normalized.exitTime !== undefined ? normalized.exitTime : prev.exitTime,
    applyStatus: normalized.applyStatus ?? prev.applyStatus,
    failureReason: normalized.applyStatus === 'SAVED' || normalized.applyStatus === 'UNDONE'
      ? null
      : (normalized.failureReason ?? prev.failureReason),
    canUndo: normalized.canUndo !== null ? normalized.canUndo : prev.canUndo,
    undoBlockReason: normalized.undoBlockReason ?? prev.undoBlockReason,
    metrics: normalizeWookExitMetrics(normalized.metrics, prev.metrics) ?? prev.metrics,
    disappeared: normalized.disappeared || prev.disappeared,
  }
  const next = logs.slice()
  next[idx] = merged
  return next
}

/* ───────────── 출차하기 전용 전역 스토어 팩토리 ───────────── */

function initialZoneSeats() {
  return { zoneId: null, status: 'idle', seats: [], error: '' }
}

function initialState() {
  return {
    scopeKey: null,
    selection: { floorId: '', zoneId: '' },
    file: null,
    zoneSeats: initialZoneSeats(),
    phase: 'idle', // idle | uploading | validating | analyzing | ready | validation_failed | canceled | expired | error
    session: null,
    logs: [],
    timelineSessionId: null,
    timelineFinalized: false,
    timelineRevision: 0,
    analyzedUntilMs: 0,
    timelineDurationMs: 0,
    undoStateByEventId: {}, // { [eventId]: { pending: boolean, error: string } }
    exportState: initialExportState(),
    sync: { loading: false, notice: '' },
    inputError: '',
    validationMismatch: false,
    validationDetails: null,
    errorCode: null,
    errorMessage: '',
    busy: false,
  }
}

export function createWookExitStore(overrides = {}) {
  const deps = {
    createWookExitSession,
    getLatestWookExitSession,
    getWookExitSession,
    streamWookExitEvents,
    getWookExitTimeline,
    undoWookExitEvent,
    createWookExitExport,
    getWookExitExport,
    downloadWookExitExportMp4,
    triggerBrowserDownload: defaultTriggerDownload,
    getParkingSeats: async () => [],
    onOccupancyChanged: () => {},
    pollIntervalMs: WOOK_EXIT_POLL_INTERVAL_MS,
    exportPollIntervalMs: WOOK_EXIT_POLL_INTERVAL_MS,
    reconnectDelayMs: 600,
    createRequestId: defaultUuid,
    storage: defaultStorage(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id),
    ...overrides,
  }

  let state = initialState()
  const listeners = new Set()

  // 비파괴/불변 타임라인 인스턴스는 대량 프레임을 React state에 복사하지 않도록 별도 보관합니다.
  let timelineInstance = null
  const playbackCache = new Map() // `${scopeKey}:${sessionId}` -> { timeMs, paused, ended }

  let generation = 0
  let uploadController = null
  let followController = null
  let followTimer = null
  let followingSessionId = null
  let lastEventSeq = 0
  let timelineController = null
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
  const undoingEventIds = new Set()

  function configure(nextDeps = {}) {
    Object.assign(deps, nextDeps)
  }

  function emit() {
    for (const listener of listeners) listener()
  }

  function computeBusy(s) {
    return Boolean(
      uploadController
      || s.phase === 'uploading'
      || s.phase === 'validating'
      || s.phase === 'analyzing',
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

  function stopFollowing() {
    if (followTimer !== null) {
      deps.clearTimer(followTimer)
      followTimer = null
    }
    if (followController) {
      followController.abort()
      followController = null
    }
    followingSessionId = null
  }

  function stopTimelineFetch() {
    if (timelineController) {
      timelineController.abort()
      timelineController = null
    }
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

  function recordPlaybackState(sessionId, patch) {
    const key = playbackKey(sessionId)
    if (!key) return
    const prev = playbackCache.get(key) ?? { timeMs: 0, paused: true, ended: false }
    const next = {
      timeMs: isValidTimeMs(patch?.timeMs) ? patch.timeMs : prev.timeMs,
      paused: typeof patch?.paused === 'boolean' ? patch.paused : prev.paused,
      ended: typeof patch?.ended === 'boolean' ? patch.ended : prev.ended,
    }
    playbackCache.set(key, next)
    if (deps.storage) {
      try {
        deps.storage.setItem(`${PLAYBACK_STORAGE_PREFIX}${key}`, JSON.stringify(next))
      } catch {
        // 스토리지 제한 오류는 재생 동작에 영향을 주지 않습니다.
      }
    }
  }

  function getPlaybackState(sessionId) {
    const key = playbackKey(sessionId)
    if (!key) return { timeMs: 0, paused: true, ended: false }
    if (playbackCache.has(key)) return { ...playbackCache.get(key) }
    if (deps.storage) {
      try {
        const raw = deps.storage.getItem(`${PLAYBACK_STORAGE_PREFIX}${key}`)
        if (raw) {
          const parsed = JSON.parse(raw)
          const restored = {
            timeMs: isValidTimeMs(parsed?.timeMs) ? parsed.timeMs : 0,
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

  function ensureLiveTimeline(sessionId, initialSnapshot = null, durationMs = 0) {
    if (timelineInstance && timelineInstance.sessionId === sessionId) {
      if (initialSnapshot && !timelineInstance.finalized) {
        timelineInstance.updateInitialSnapshot(initialSnapshot)
      }
      if (durationMs > 0 && !timelineInstance.finalized) {
        timelineInstance.setDurationMs(durationMs)
      }
      return timelineInstance
    }
    timelineInstance = createWookExitTimeline({
      session_id: sessionId,
      initial_snapshot: initialSnapshot,
      duration_ms: durationMs,
      finalized: false,
    })
    return timelineInstance
  }

  function reset() {
    generation += 1
    if (uploadController) {
      uploadController.abort()
      uploadController = null
    }
    stopFollowing()
    stopTimelineFetch()
    stopZoneSeats()
    stopExportRequests()
    exportPollingAllowed = true
    undoingEventIds.clear()
    playbackCache.clear()
    lastEventSeq = 0
    syncPromise = null
    syncScopeKey = null
    timelineInstance = null
    state = initialState()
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

  function setVideoFile(file) {
    setState((prev) => ({
      ...prev,
      file: file ?? null,
      inputError: '',
    }))
  }

  async function loadZoneSeats(zoneId, { force = false, getParkingSeats: customGetter = null } = {}) {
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
    const getter = customGetter ?? deps.getParkingSeats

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
      const items = await getter(Number(normalized) || normalized, controller.signal)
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
          error: describeWookExitError(error),
        },
      }))
      return null
    } finally {
      if (zoneSeatController === controller) zoneSeatController = null
    }
  }

  async function loadServerTimeline(session, token, { finalize = false } = {}) {
    const sid = session?.sessionId
    if (!sid || session.validationMismatch) return null

    if (finalize && timelineInstance && timelineInstance.sessionId === sid && timelineInstance.finalized) {
      return timelineInstance
    }

    stopTimelineFetch()
    const controller = new AbortController()
    timelineController = controller

    try {
      const rawTimeline = await deps.getWookExitTimeline(sid, {
        timelineUrl: session.timelineUrl,
        signal: controller.signal,
      })
      if (controller.signal.aborted || token !== generation || state.session?.sessionId !== sid) {
        return null
      }
      const built = createWookExitTimeline({
        ...rawTimeline,
        session_id: rawTimeline.session_id ?? sid,
        initial_snapshot: rawTimeline.initial_snapshot ?? rawTimeline.initialSnapshot ?? session.initialSnapshot ?? state.session?.initialSnapshot,
        duration_ms: rawTimeline.duration_ms ?? rawTimeline.durationMs ?? session.durationMs ?? 0,
        finalized: finalize,
      })
      timelineInstance = built
      setState((prev) => ({
        ...prev,
        timelineSessionId: sid,
        timelineFinalized: built.finalized,
        timelineRevision: prev.timelineRevision + 1,
        analyzedUntilMs: built.analyzedUntilMs,
        timelineDurationMs: built.durationMs || prev.timelineDurationMs,
      }))
      return built
    } catch (error) {
      if (controller.signal.aborted || token !== generation || state.session?.sessionId !== sid) {
        return null
      }
      if (error instanceof WookExitApiError && error.expired) {
        setState((prev) => ({
          ...prev,
          phase: 'expired',
          errorCode: error.code ?? 'SESSION_EXPIRED',
          errorMessage: describeWookExitError(error),
        }))
      }
      return null
    } finally {
      if (timelineController === controller) timelineController = null
    }
  }

  function applySessionSnapshot(session, token, { expectedBranchId = null, fetchTimelineIfDone = true } = {}) {
    if (token !== generation) return
    if (expectedBranchId != null && session.branchId != null && String(session.branchId) !== String(expectedBranchId)) {
      return
    }

    const sameSession = state.session?.sessionId === session.sessionId
    if (!sameSession) {
      timelineInstance = null
      lastEventSeq = 0
      stopTimelineFetch()
      stopExportRequests()
      undoingEventIds.clear()
    }

    if (session.lastEventSeq > lastEventSeq) {
      lastEventSeq = session.lastEventSeq
    }

    const nextSelection = {
      floorId: session.floorId ?? state.selection.floorId,
      zoneId: session.zoneId ?? state.selection.zoneId,
    }

    let nextPhase = 'validating'
    let nextErrorCode = null
    let nextErrorMessage = ''

    if (session.validationMismatch) {
      nextPhase = 'validation_failed'
      nextErrorCode = session.error?.code ?? 'INITIAL_MISMATCH'
      nextErrorMessage = WOOK_EXIT_INITIAL_MISMATCH_MESSAGE
      stopFollowing()
      stopTimelineFetch()
      timelineInstance = null
    } else if (session.status === 'VALIDATING') {
      nextPhase = 'validating'
    } else if (session.status === 'ANALYZING') {
      nextPhase = 'analyzing'
      ensureLiveTimeline(session.sessionId, session.initialSnapshot, session.durationMs ?? 0)
    } else if (session.status === 'COMPLETED') {
      nextPhase = 'ready'
      if (!timelineInstance || timelineInstance.sessionId !== session.sessionId) {
        ensureLiveTimeline(session.sessionId, session.initialSnapshot, session.durationMs ?? 0)
      }
    } else if (session.status === 'CANCELED') {
      nextPhase = 'canceled'
    } else if (session.status === 'EXPIRED') {
      nextPhase = 'expired'
      nextErrorCode = session.error?.code ?? 'SESSION_EXPIRED'
      nextErrorMessage = session.error?.message ?? '세션 보관 기간이 만료되었습니다.'
    } else if (session.status === 'FAILED') {
      nextPhase = 'error'
      nextErrorCode = session.error?.code ?? 'ANALYSIS_FAILED'
      nextErrorMessage = session.error?.message ?? '출차 분석 중 오류가 발생했습니다.'
    }

    const mergedSession = sameSession && state.session
      ? {
          ...state.session,
          ...session,
          initialSnapshot: session.initialSnapshot ?? state.session.initialSnapshot,
          mediaUrl: session.validationMismatch ? null : (session.mediaUrl ?? state.session.mediaUrl),
          timelineUrl: session.validationMismatch ? null : (session.timelineUrl ?? state.session.timelineUrl),
        }
      : session

    // 서버 logs가 도착하면 서버를 authoritative 소스로 사용하되, 아직 빈 배열이고 같은 세션의 라이브 로그가 있으면 유지
    const nextLogs = session.logs.length > 0 || !sameSession || isTerminalWookExitStatus(session.status)
      ? session.logs
      : state.logs

    setState((prev) => ({
      ...prev,
      selection: nextSelection,
      session: mergedSession,
      logs: nextLogs,
      phase: nextPhase,
      timelineSessionId: timelineInstance?.sessionId ?? null,
      timelineFinalized: Boolean(timelineInstance?.finalized),
      analyzedUntilMs: timelineInstance ? timelineInstance.analyzedUntilMs : (sameSession ? prev.analyzedUntilMs : 0),
      timelineDurationMs: Math.max(
        timelineInstance?.durationMs ?? 0,
        mergedSession.durationMs ?? 0,
        sameSession ? prev.timelineDurationMs : 0,
      ),
      validationMismatch: Boolean(session.validationMismatch),
      validationDetails: session.validationMismatch
        ? (session.validationDetails ?? (sameSession ? prev.validationDetails : null))
        : null,
      errorCode: nextErrorCode,
      errorMessage: nextErrorMessage,
      undoStateByEventId: sameSession ? prev.undoStateByEventId : {},
      exportState: sameSession ? prev.exportState : initialExportState(),
    }))

    if (mergedSession.zoneId) {
      void loadZoneSeats(mergedSession.zoneId, { force: true })
    }

    if (fetchTimelineIfDone && !session.validationMismatch && session.status === 'COMPLETED') {
      stopFollowing()
      void loadServerTimeline(mergedSession, token, { finalize: true })
    } else if (!session.validationMismatch && isTerminalWookExitStatus(session.status)) {
      stopFollowing()
      if (mergedSession.timelineUrl) {
        void loadServerTimeline(mergedSession, token, { finalize: true })
      }
    }
  }

  function handleStreamEvent(sessionId, event, token) {
    if (token !== generation || state.session?.sessionId !== sessionId) return true
    if (event.session_id !== sessionId) return false
    if (event.event_seq <= lastEventSeq) return false
    lastEventSeq = event.event_seq

    const { type, data, video_time_ms: videoTimeMs } = event

    if (type === 'initial_validated') {
      const mismatch = isInitialMismatchSignal(data.code, data.message, data)
      if (mismatch) {
        const details = normalizeWookExitValidationDetails(data, data.message)
        timelineInstance = null
        setState((prev) => ({
          ...prev,
          phase: 'validation_failed',
          validationMismatch: true,
          validationDetails: details,
          errorCode: normalizeId(data.code) ?? 'INITIAL_MISMATCH',
          errorMessage: WOOK_EXIT_INITIAL_MISMATCH_MESSAGE,
          session: prev.session
            ? {
                ...prev.session,
                status: 'FAILED',
                mediaUrl: null,
                validationMismatch: true,
                validationDetails: details,
                error: { code: normalizeId(data.code) ?? 'INITIAL_MISMATCH', message: WOOK_EXIT_INITIAL_MISMATCH_MESSAGE },
              }
            : prev.session,
        }))
        return true
      }

      const snapshot = normalizeWookExitInitialSnapshot(data)
      const encodedId = encodeURIComponent(sessionId)
      const eventMediaUrl = resolveWookExitUrl(data.media_url ?? data.mediaUrl)
      const mediaUrl = eventMediaUrl ?? state.session?.mediaUrl ?? wookExitApiUrl(`/sessions/${encodedId}/media`)
      const eventDurationMs = isValidTimeMs(data.duration_ms ?? data.durationMs)
        ? (data.duration_ms ?? data.durationMs)
        : (state.session?.durationMs ?? 0)
      const tl = ensureLiveTimeline(sessionId, snapshot, eventDurationMs)

      setState((prev) => ({
        ...prev,
        phase: 'analyzing',
        validationMismatch: false,
        validationDetails: null,
        errorCode: null,
        errorMessage: '',
        timelineSessionId: sessionId,
        timelineFinalized: false,
        timelineRevision: prev.timelineRevision + 1,
        analyzedUntilMs: tl.analyzedUntilMs,
        timelineDurationMs: Math.max(prev.timelineDurationMs, tl.durationMs, eventDurationMs),
        session: prev.session
          ? {
              ...prev.session,
              status: 'ANALYZING',
              mediaUrl: eventMediaUrl ?? prev.session.mediaUrl ?? mediaUrl,
              durationMs: eventDurationMs || prev.session.durationMs,
              initialSnapshot: snapshot ?? prev.session.initialSnapshot,
            }
          : prev.session,
      }))
      return false
    }

    if (type === 'tracking_frame') {
      if (state.validationMismatch) return true
      const tl = ensureLiveTimeline(sessionId, state.session?.initialSnapshot, state.session?.durationMs ?? 0)
      const added = tl.appendFrame({ ...data, video_time_ms: videoTimeMs })
      if (added) {
        const encodedId = encodeURIComponent(sessionId)
        setState((prev) => ({
          ...prev,
          phase: prev.phase === 'validating' ? 'analyzing' : prev.phase,
          session: prev.session && !prev.session.mediaUrl
            ? {
                ...prev.session,
                status: prev.session.status === 'VALIDATING' ? 'ANALYZING' : prev.session.status,
                mediaUrl: wookExitApiUrl(`/sessions/${encodedId}/media`),
              }
            : prev.session,
          timelineSessionId: sessionId,
          timelineRevision: prev.timelineRevision + 1,
          analyzedUntilMs: tl.analyzedUntilMs,
          timelineDurationMs: Math.max(prev.timelineDurationMs, tl.durationMs),
        }))
      }
      return false
    }

    if (type === 'seat_departed') {
      if (state.validationMismatch) return true
      const tl = ensureLiveTimeline(sessionId, state.session?.initialSnapshot, state.session?.durationMs ?? 0)
      tl.appendEvent(event)
      setState((prev) => ({
        ...prev,
        timelineRevision: prev.timelineRevision + 1,
        logs: mergeLogEntry(prev.logs, {
          ...data,
          departed_video_time_ms: data.departed_video_time_ms ?? videoTimeMs,
          apply_status: 'SAVING',
          can_undo: false,
        }),
      }))
      return false
    }

    if (type === 'seat_state_saved') {
      if (state.validationMismatch) return true
      const tl = ensureLiveTimeline(sessionId, state.session?.initialSnapshot, state.session?.durationMs ?? 0)
      tl.appendEvent(event)
      setState((prev) => ({
        ...prev,
        timelineRevision: prev.timelineRevision + 1,
        logs: mergeLogEntry(prev.logs, {
          ...data,
          departed_video_time_ms: data.departed_video_time_ms ?? videoTimeMs,
          apply_status: 'SAVED',
          record_status: data.record_status ?? 'EXITING',
          seat_status: data.seat_status ?? 'EMPTY',
          exit_time: data.exit_time ?? null,
        }),
      }))
      deps.onOccupancyChanged({ sessionId, type: 'seat_state_saved', seatId: data.seat_id ?? data.origin_seat_id ?? null })
      if (state.session?.zoneId) void loadZoneSeats(state.session.zoneId, { force: true })
      return false
    }

    if (type === 'seat_state_save_failed') {
      if (state.validationMismatch) return true
      const tl = ensureLiveTimeline(sessionId, state.session?.initialSnapshot, state.session?.durationMs ?? 0)
      tl.appendEvent(event)
      setState((prev) => ({
        ...prev,
        timelineRevision: prev.timelineRevision + 1,
        logs: mergeLogEntry(prev.logs, {
          ...data,
          departed_video_time_ms: data.departed_video_time_ms ?? videoTimeMs,
          apply_status: 'FAILED',
          can_undo: false,
        }),
      }))
      return false
    }

    if (type === 'track_disappeared') {
      if (state.validationMismatch) return true
      const tl = ensureLiveTimeline(sessionId, state.session?.initialSnapshot, state.session?.durationMs ?? 0)
      tl.appendEvent(event)
      setState((prev) => ({
        ...prev,
        timelineRevision: prev.timelineRevision + 1,
        logs: mergeLogEntry(prev.logs, {
          ...data,
          disappeared: true,
        }),
      }))
      return false
    }

    if (type === 'progress') {
      const processedFrames = typeof data.processed_frames === 'number' ? data.processed_frames : undefined
      const totalFrames = typeof data.total_frames === 'number' ? data.total_frames : undefined
      const processedUntilMs = typeof data.processed_until_ms === 'number' ? data.processed_until_ms : undefined
      const durationMs = typeof data.duration_ms === 'number' ? data.duration_ms : undefined
      if (durationMs && timelineInstance && !timelineInstance.finalized) {
        timelineInstance.setDurationMs(durationMs)
      }
      setState((prev) => ({
        ...prev,
        timelineDurationMs: Math.max(prev.timelineDurationMs, durationMs ?? 0),
        session: prev.session
          ? {
              ...prev.session,
              processedFrames: processedFrames ?? prev.session.processedFrames,
              totalFrames: totalFrames ?? prev.session.totalFrames,
              processedUntilMs: processedUntilMs ?? prev.session.processedUntilMs,
              durationMs: durationMs ?? prev.session.durationMs,
              message: normalizeId(data.message) ?? prev.session.message,
            }
          : prev.session,
      }))
      return false
    }

    if (type === 'seat_undo_saved') {
      // 되돌리기는 DB 처리 로그·주차면 상태만 갱신하며 불변 타임라인은 변경하지 않습니다.
      setState((prev) => ({
        ...prev,
        logs: mergeLogEntry(prev.logs, {
          ...data,
          apply_status: 'UNDONE',
          record_status: data.record_status ?? 'PARKED',
          seat_status: data.seat_status ?? 'OCCUPIED',
          can_undo: false,
        }),
      }))
      deps.onOccupancyChanged({ sessionId, type: 'seat_undo_saved', seatId: data.seat_id ?? data.origin_seat_id ?? null })
      if (state.session?.zoneId) void loadZoneSeats(state.session.zoneId, { force: true })
      return false
    }

    if (type === 'complete') {
      return true
    }

    if (type === 'error') {
      const code = normalizeId(data.code)
      const message = normalizeId(data.message)
      const mismatch = isInitialMismatchSignal(code, message, data)
      if (mismatch) {
        const details = normalizeWookExitValidationDetails(data, message)
        timelineInstance = null
        setState((prev) => ({
          ...prev,
          phase: 'validation_failed',
          validationMismatch: true,
          validationDetails: details,
          errorCode: code ?? 'INITIAL_MISMATCH',
          errorMessage: WOOK_EXIT_INITIAL_MISMATCH_MESSAGE,
          session: prev.session
            ? {
                ...prev.session,
                status: 'FAILED',
                mediaUrl: null,
                validationMismatch: true,
                validationDetails: details,
                error: { code: code ?? 'INITIAL_MISMATCH', message: WOOK_EXIT_INITIAL_MISMATCH_MESSAGE },
              }
            : prev.session,
        }))
        return true
      }

      if (data.fatal !== false) {
        setState((prev) => ({
          ...prev,
          phase: 'error',
          errorCode: code ?? 'ANALYSIS_ERROR',
          errorMessage: message ?? '출차 분석 중 오류가 발생했습니다.',
          session: prev.session
            ? {
                ...prev.session,
                status: 'FAILED',
                error: { code: code ?? 'ANALYSIS_ERROR', message: message ?? '출차 분석 중 오류가 발생했습니다.' },
              }
            : prev.session,
        }))
        return true
      }
    }

    return false
  }

  function startPollingFallback(sessionId, token, expectedBranchId) {
    if (token !== generation || followingSessionId !== sessionId) return
    const pollOnce = async () => {
      if (token !== generation || followingSessionId !== sessionId) return
      followTimer = null
      const controller = new AbortController()
      followController = controller
      try {
        const snapshot = await deps.getWookExitSession(sessionId, { signal: controller.signal })
        if (followController === controller) followController = null
        if (controller.signal.aborted || token !== generation || followingSessionId !== sessionId) return
        applySessionSnapshot(snapshot, token, { expectedBranchId })
        if (isActiveWookExitStatus(snapshot.status) && !snapshot.validationMismatch && token === generation && followingSessionId === sessionId) {
          followTimer = deps.setTimer(() => { void pollOnce() }, deps.pollIntervalMs)
        }
      } catch (error) {
        if (followController === controller) followController = null
        if (controller.signal.aborted || token !== generation || followingSessionId !== sessionId) return
        stopFollowing()
        const expired = Boolean(error instanceof WookExitApiError && error.expired)
        setState((prev) => ({
          ...prev,
          phase: expired ? 'expired' : 'error',
          errorCode: error?.code ?? 'POLL_ERROR',
          errorMessage: describeWookExitError(error),
        }))
      }
    }
    void pollOnce()
  }

  function followSession(sessionId, token, expectedBranchId = null) {
    if (!sessionId || token !== generation) return
    if (followingSessionId === sessionId && (followController || followTimer !== null)) return
    stopFollowing()
    followingSessionId = sessionId

    let reconnectAttempts = 0

    const runStream = async () => {
      if (token !== generation || followingSessionId !== sessionId) return
      followTimer = null
      const controller = new AbortController()
      followController = controller

      try {
        const result = await deps.streamWookExitEvents(sessionId, {
          afterSeq: lastEventSeq,
          signal: controller.signal,
          onEvent: (event) => handleStreamEvent(sessionId, event, token),
        })
        if (followController === controller) followController = null
        if (controller.signal.aborted || token !== generation || followingSessionId !== sessionId) return

        // 초기 불일치로 중단된 경우 즉시 종료 (본 분석·추가 조회 없음)
        if (state.validationMismatch) {
          stopFollowing()
          return
        }

        // 스트림 종료 후 서버 authoritative 상태 조회
        const latest = await deps.getWookExitSession(sessionId)
        if (token !== generation || followingSessionId !== sessionId) return
        applySessionSnapshot(latest, token, { expectedBranchId })

        if (!result.terminalReceived && isActiveWookExitStatus(latest.status) && !latest.validationMismatch) {
          reconnectAttempts += 1
          if (reconnectAttempts <= MAX_STREAM_RECONNECTS) {
            followTimer = deps.setTimer(() => { void runStream() }, deps.reconnectDelayMs)
          } else {
            startPollingFallback(sessionId, token, expectedBranchId)
          }
        } else {
          stopFollowing()
        }
      } catch (error) {
        if (followController === controller) followController = null
        if (controller.signal.aborted || token !== generation || followingSessionId !== sessionId) return

        if (error instanceof WookExitApiError && error.mismatch) {
          stopFollowing()
          timelineInstance = null
          setState((prev) => ({
            ...prev,
            phase: 'validation_failed',
            validationMismatch: true,
            validationDetails: error.validationDetails ?? normalizeWookExitValidationDetails(error.data, error.message),
            errorCode: error.code ?? 'INITIAL_MISMATCH',
            errorMessage: WOOK_EXIT_INITIAL_MISMATCH_MESSAGE,
          }))
          return
        }

        if (error instanceof WookExitApiError && (error.expired || error.status === 401)) {
          stopFollowing()
          setState((prev) => ({
            ...prev,
            phase: error.expired ? 'expired' : 'error',
            errorCode: error.code,
            errorMessage: describeWookExitError(error),
          }))
          return
        }

        // NDJSON 미지원/일시 끊김 시 서버 상태 확인 후 재연결 또는 폴링 전환
        try {
          const snapshot = await deps.getWookExitSession(sessionId)
          if (token !== generation || followingSessionId !== sessionId) return
          applySessionSnapshot(snapshot, token, { expectedBranchId })
          if (!isActiveWookExitStatus(snapshot.status) || snapshot.validationMismatch) {
            stopFollowing()
            return
          }
        } catch (statusErr) {
          if (token !== generation || followingSessionId !== sessionId) return
          stopFollowing()
          const expired = Boolean(statusErr instanceof WookExitApiError && statusErr.expired)
          setState((prev) => ({
            ...prev,
            phase: expired ? 'expired' : 'error',
            errorCode: statusErr?.code ?? 'STREAM_ERROR',
            errorMessage: describeWookExitError(statusErr),
          }))
          return
        }

        if (error instanceof WookExitApiError && error.code === 'NOT_NDJSON') {
          startPollingFallback(sessionId, token, expectedBranchId)
          return
        }

        reconnectAttempts += 1
        if (reconnectAttempts <= MAX_STREAM_RECONNECTS) {
          followTimer = deps.setTimer(() => { void runStream() }, deps.reconnectDelayMs)
        } else {
          startPollingFallback(sessionId, token, expectedBranchId)
        }
      }
    }

    void runStream()
  }

  /**
   * 화면 진입·복귀·새로고침 시 현재 관리자·지점의 최근 세션을 서버에서 복원합니다.
   * - 다른 페이지 이동 중 서버 분석이 진행 중이었다면 스트림을 유지·재연결합니다.
   * - 계정·지점이 다르면 이전 상태를 완전히 비워 세션 혼입을 차단합니다.
   */
  async function syncWithServer({ adminId, branchId } = {}) {
    if (adminId == null || branchId == null) return null
    const key = setScope(adminId, branchId)
    if (!key) return null

    if (uploadController) return state.session
    if (syncPromise && syncScopeKey === key) return syncPromise

    const token = generation
    syncScopeKey = key
    const job = (async () => {
      setState((prev) => ({ ...prev, sync: { loading: true, notice: '' } }))
      try {
        const latest = await deps.getLatestWookExitSession(branchId)
        if (state.scopeKey !== key || token !== generation || uploadController) {
          return state.session
        }

        if (latest === null) {
          const hadSession = Boolean(state.session)
          stopFollowing()
          stopTimelineFetch()
          stopExportRequests()
          timelineInstance = null
          lastEventSeq = 0
          setState((prev) => ({
            ...prev,
            phase: 'idle',
            session: null,
            logs: [],
            exportState: initialExportState(),
            timelineSessionId: null,
            timelineFinalized: false,
            analyzedUntilMs: 0,
            timelineDurationMs: 0,
            validationMismatch: false,
            validationDetails: null,
            errorCode: null,
            errorMessage: '',
            sync: {
              loading: false,
              notice: hadSession ? '서버에 진행 중이거나 최근 출차 분석 세션이 없습니다.' : '',
            },
          }))
          return null
        }

        if (latest.branchId != null && String(latest.branchId) !== String(branchId)) {
          setState((prev) => ({ ...prev, sync: { loading: false, notice: '' } }))
          return null
        }

        setState((prev) => ({ ...prev, sync: { loading: false, notice: '' } }))

        // 이미 같은 세션을 실시간 스트림으로 추적 중이라면 스트림을 끊지 않고 메타데이터만 갱신
        const alreadyFollowingSame = followingSessionId === latest.sessionId && isActiveWookExitStatus(latest.status)
        applySessionSnapshot(latest, token, { expectedBranchId: branchId })

        if (isActiveWookExitStatus(latest.status) && !latest.validationMismatch && token === generation) {
          if (!alreadyFollowingSame) {
            if (latest.status === 'ANALYZING' && latest.timelineUrl) {
              void loadServerTimeline(latest, token, { finalize: false })
            }
            followSession(latest.sessionId, token, branchId)
          }
        }
        return latest
      } catch (error) {
        if (state.scopeKey !== key || token !== generation) return null
        const expired = Boolean(error instanceof WookExitApiError && error.expired)
        if (expired) {
          stopFollowing()
          stopTimelineFetch()
          timelineInstance = null
        }
        setState((prev) => ({
          ...prev,
          phase: expired ? 'expired' : prev.phase,
          errorCode: expired ? (error.code ?? 'SESSION_EXPIRED') : prev.errorCode,
          errorMessage: expired ? describeWookExitError(error) : prev.errorMessage,
          sync: { loading: false, notice: expired ? '' : `최근 세션 복원 실패: ${describeWookExitError(error)}` },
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
   * 출차 영상 1개로 새 출차 분석 세션을 시작합니다.
   * POST /api/admin/wook-exit/v1/sessions (zoneId, file) -> 202 VALIDATING
   */
  async function startAnalysis({ adminId, branchId, floorId, zoneId } = {}) {
    if (computeBusy(state)) return null
    const targetFloorId = floorId ?? state.selection.floorId
    const targetZoneId = zoneId ?? state.selection.zoneId
    const file = state.file

    if (!targetFloorId || !targetZoneId) {
      setState((prev) => ({ ...prev, inputError: '층과 주차구역을 선택해 주세요.' }))
      return null
    }
    if (!file) {
      setState((prev) => ({ ...prev, inputError: '출차 영상을 선택해 주세요.' }))
      return null
    }

    if (adminId != null && branchId != null) {
      setScope(adminId, branchId)
    }

    stopFollowing()
    stopTimelineFetch()
    stopExportRequests()
    timelineInstance = null
    lastEventSeq = 0
    undoingEventIds.clear()

    const token = ++generation
    const controller = new AbortController()
    uploadController = controller

    setState((prev) => ({
      ...prev,
      selection: { floorId: String(targetFloorId), zoneId: String(targetZoneId) },
      phase: 'uploading',
      session: null,
      logs: [],
      timelineSessionId: null,
      timelineFinalized: false,
      timelineRevision: prev.timelineRevision + 1,
      analyzedUntilMs: 0,
      timelineDurationMs: 0,
      undoStateByEventId: {},
      exportState: initialExportState(),
      inputError: '',
      validationMismatch: false,
      validationDetails: null,
      errorCode: null,
      errorMessage: '',
      sync: { loading: false, notice: '' },
    }))

    try {
      await loadZoneSeats(targetZoneId, { force: true })
      if (token !== generation || controller.signal.aborted) return null
      const created = await deps.createWookExitSession(
        { zoneId: targetZoneId, file },
        { signal: controller.signal },
      )
      if (uploadController === controller) uploadController = null
      if (token !== generation) return null

      clearPlaybackState(created.sessionId)
      const encodedId = encodeURIComponent(created.sessionId)
      const initialSession = {
        sessionId: created.sessionId,
        status: created.status,
        branchId: branchId != null ? String(branchId) : null,
        floorId: String(targetFloorId),
        zoneId: String(targetZoneId),
        mediaUrl: created.status === 'ANALYZING'
          ? wookExitApiUrl(`/sessions/${encodedId}/media`)
          : null,
        timelineUrl: null,
        initialSnapshot: null,
        durationMs: null,
        processedFrames: null,
        totalFrames: null,
        processedUntilMs: null,
        progress: null,
        message: null,
        lastEventSeq: 0,
        logs: [],
        error: null,
        validationMismatch: false,
      }

      setState((prev) => ({
        ...prev,
        phase: created.status === 'ANALYZING' ? 'analyzing' : 'validating',
        session: initialSession,
        errorCode: null,
        errorMessage: '',
      }))

      if (created.status === 'ANALYZING') {
        ensureLiveTimeline(created.sessionId, null, 0)
      }

      followSession(created.sessionId, token, branchId)
      return created
    } catch (error) {
      if (uploadController === controller) uploadController = null
      if (token !== generation) return null
      const mismatch = Boolean(error instanceof WookExitApiError && error.mismatch)
      setState((prev) => ({
        ...prev,
        phase: mismatch ? 'validation_failed' : 'error',
        validationMismatch: mismatch,
        validationDetails: mismatch
          ? (error.validationDetails ?? normalizeWookExitValidationDetails(error.data, error.message))
          : null,
        errorCode: error?.code ?? (mismatch ? 'INITIAL_MISMATCH' : 'UPLOAD_ERROR'),
        errorMessage: mismatch ? WOOK_EXIT_INITIAL_MISMATCH_MESSAGE : describeWookExitError(error),
      }))
      return null
    }
  }

  /**
   * 분석 종료 후 개별 로그 1건 되돌리기 (EXITING -> PARKED, EMPTY -> OCCUPIED, 차량 주차면 연결 복원).
   * - 분석 종료 전 또는 서버 can_undo !== true면 차단합니다.
   * - 중복 클릭·중복 요청을 동기 Set으로 차단합니다.
   * - 원본 로그를 삭제하지 않고 UNDONE('되돌림 완료')로 표시하며, 분석 영상 타임라인은 유지합니다.
   */
  async function undoLog(eventId) {
    const sid = state.session?.sessionId
    if (!sid || !eventId) return null

    const targetLog = state.logs.find((item) => item.eventId === String(eventId))
    const check = canUndoWookExitLog(targetLog, state.session?.status, undoingEventIds)
    if (!check.allowed) {
      if (targetLog?.eventId) {
        setState((prev) => ({
          ...prev,
          undoStateByEventId: {
            ...prev.undoStateByEventId,
            [targetLog.eventId]: { pending: false, error: check.reason },
          },
        }))
      }
      return null
    }

    const token = generation
    const key = targetLog.eventId
    undoingEventIds.add(key)

    setState((prev) => ({
      ...prev,
      undoStateByEventId: {
        ...prev.undoStateByEventId,
        [key]: { pending: true, error: '' },
      },
    }))

    try {
      const requestId = deps.createRequestId()
      const result = await deps.undoWookExitEvent(
        sid,
        key,
        {
          requestId,
          expectedVersion: targetLog.version,
        },
      )
      if (token !== generation || state.session?.sessionId !== sid) return null

      setState((prev) => ({
        ...prev,
        logs: mergeLogEntry(prev.logs, {
          event_id: result.eventId,
          version: result.version,
          apply_status: result.applyStatus,
          undone_at: result.undoneAt,
          record_status: result.recordStatus,
          seat_status: result.seatStatus,
          seat_id: result.seatId ?? targetLog.originSeatId,
          seat_no: result.seatNo ?? targetLog.originSeatNo,
          vehicle_id: result.vehicleId ?? targetLog.vehicleId,
          plate_number: result.plateNumber ?? targetLog.plateNumber,
          can_undo: false,
          undo_block_reason: '되돌림 완료',
        }),
        undoStateByEventId: {
          ...prev.undoStateByEventId,
          [key]: { pending: false, error: '' },
        },
      }))

      deps.onOccupancyChanged({ sessionId: sid, type: 'seat_undo_saved', seatId: result.seatId ?? targetLog.originSeatId })
      if (state.session?.zoneId) await loadZoneSeats(state.session.zoneId, { force: true })
      return result
    } catch (error) {
      if (token !== generation || state.session?.sessionId !== sid) return null
      const message = describeWookExitError(error)
      setState((prev) => ({
        ...prev,
        undoStateByEventId: {
          ...prev.undoStateByEventId,
          [key]: { pending: false, error: message },
        },
      }))

      // 409 충돌 시 최신 세션 상태를 재동기화해 변경된 버전·차단 사유를 즉시 반영
      if (error instanceof WookExitApiError && error.status === 409) {
        try {
          const refreshed = await deps.getWookExitSession(sid)
          if (token === generation && state.session?.sessionId === sid) {
            applySessionSnapshot(refreshed, token, { fetchTimelineIfDone: false })
            setState((prev) => ({
              ...prev,
              undoStateByEventId: {
                ...prev.undoStateByEventId,
                [key]: { pending: false, error: message },
              },
            }))
          }
        } catch {
          // 재조회 실패 시 기존 오류 메시지 유지
        }
      }
      return null
    } finally {
      undoingEventIds.delete(key)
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
        const result = await deps.getWookExitExport(sessionId, exportId, { signal: controller.signal })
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
        const expired = Boolean(error instanceof WookExitApiError && error.expired)
        setState((prev) => ({
          ...prev,
          exportState: {
            ...prev.exportState,
            status: expired ? 'EXPIRED' : 'FAILED',
            downloadUrl: null,
            errorCode: error?.code ?? 'EXPORT_POLL_ERROR',
            errorMessage: describeWookExitError(error),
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
      const created = await deps.createWookExitExport(sid, { signal: controller.signal })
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
      const expired = Boolean(error instanceof WookExitApiError && error.expired)
      setState((prev) => ({
        ...prev,
        exportState: {
          sessionId: sid,
          exportId: null,
          status: expired ? 'EXPIRED' : 'FAILED',
          progress: null,
          downloadUrl: null,
          errorCode: error?.code ?? 'EXPORT_CREATE_ERROR',
          errorMessage: describeWookExitError(error),
          downloading: false,
          downloadError: '',
        },
      }))
      return null
    }
  }

  /**
   * 생성 완료(READY)된 서버 MP4를 다운로드합니다.
   * - 원본 영상(/media)이 아닌 export download 엔드포인트만 호출하며, 출차 저장/되돌리기 API는 호출하지 않습니다.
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
      const { blob, filename } = await deps.downloadWookExitExportMp4(sid, exp.exportId, {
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
      const expired = Boolean(error instanceof WookExitApiError && error.expired)
      setState((prev) => ({
        ...prev,
        exportState: {
          ...prev.exportState,
          status: expired ? 'EXPIRED' : prev.exportState.status,
          downloadUrl: expired ? null : prev.exportState.downloadUrl,
          errorCode: expired ? (error?.code ?? 'EXPORT_EXPIRED') : prev.exportState.errorCode,
          errorMessage: expired ? describeWookExitError(error) : prev.exportState.errorMessage,
          downloading: false,
          downloadError: expired ? '' : describeWookExitError(error),
        },
      }))
      return null
    } finally {
      exportDownloading = false
    }
  }

  return {
    configure,
    subscribe,
    getSnapshot,
    reset,
    setScope,
    setSelection,
    setVideoFile,
    loadZoneSeats,
    syncWithServer,
    startAnalysis,
    undoLog,
    requestAnalysisExport,
    downloadAnalysisExport,
    stopExportPolling,
    resumeExportPolling,
    getTimeline,
    getPlaybackState,
    recordPlaybackState,
    clearPlaybackState,
    // 테스트·진단용 읽기 전용 참조
    get basePath() {
      return WOOK_EXIT_API_BASE_PATH
    },
  }
}

export const wookExitStore = createWookExitStore()
export const resetWookExitStore = () => wookExitStore.reset()

/* ───────────── 영상 시각 포맷 · 실시간 동기화 판단 · Canvas 오버레이 렌더러 ───────────── */

export function formatExitTimeMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '00:00.0'
  const totalSec = ms / 1000
  const minutes = Math.floor(totalSec / 60)
  const seconds = totalSec - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${seconds.toFixed(1).padStart(4, '0')}`
}

/**
 * 실시간 분석 중 CPU 처리 속도에 맞춰 영상 재생 속도·버퍼·일시정지를 결정합니다.
 * - 분석 선단(analyzedUntilMs)보다 앞선 미래 장면을 절대 표시하지 않도록 clampToMs / shouldPause를 반환합니다.
 * - 분석 완료 후(!isLiveAnalyzing)에는 1.0배속 자유 재생·탐색을 허용합니다.
 */
export function computeLivePlaybackDecision({
  isLiveAnalyzing,
  currentTimeMs,
  analyzedUntilMs,
  frameCount,
  userPaused,
  waitingForAnalysis,
  config = WOOK_EXIT_TIMELINE_CONFIG,
}) {
  if (!isLiveAnalyzing) {
    return {
      shouldPause: false,
      shouldResume: false,
      clampToMs: null,
      playbackRate: 1.0,
      waitingForAnalysis: false,
    }
  }

  const safeCurrent = Number.isFinite(currentTimeMs) && currentTimeMs >= 0 ? currentTimeMs : 0
  const safeAnalyzed = Number.isFinite(analyzedUntilMs) && analyzedUntilMs >= 0 ? analyzedUntilMs : 0

  if (frameCount <= 0 || safeAnalyzed <= 0) {
    return {
      shouldPause: true,
      shouldResume: false,
      clampToMs: safeCurrent > 0 ? 0 : null,
      playbackRate: 1.0,
      waitingForAnalysis: true,
    }
  }

  if (safeCurrent > safeAnalyzed) {
    return {
      shouldPause: true,
      shouldResume: false,
      clampToMs: safeAnalyzed,
      playbackRate: 0.5,
      waitingForAnalysis: true,
    }
  }

  const leadMs = safeAnalyzed - safeCurrent
  if (leadMs <= config.LIVE_PAUSE_MARGIN_MS) {
    return {
      shouldPause: true,
      shouldResume: false,
      clampToMs: null,
      playbackRate: 0.5,
      waitingForAnalysis: true,
    }
  }

  if (waitingForAnalysis) {
    if (!userPaused && leadMs >= config.LIVE_RESUME_BUFFER_MS) {
      return {
        shouldPause: false,
        shouldResume: true,
        clampToMs: null,
        playbackRate: leadMs < 1000 ? 0.75 : 1.0,
        waitingForAnalysis: false,
      }
    }
    return {
      shouldPause: true,
      shouldResume: false,
      clampToMs: null,
      playbackRate: 0.75,
      waitingForAnalysis: true,
    }
  }

  const playbackRate = leadMs < 500 ? 0.5 : leadMs < 1200 ? 0.75 : 1.0
  return {
    shouldPause: false,
    shouldResume: false,
    clampToMs: null,
    playbackRate,
    waitingForAnalysis: false,
  }
}

function drawRoundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height - r)
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  ctx.lineTo(x + r, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function exitTrackPalette(visualStatus) {
  if (visualStatus === 'EXITING') {
    return {
      stroke: '#16a34a',
      fill: 'rgba(22, 163, 74, 0.16)',
      badgeBg: 'rgba(21, 128, 61, 0.94)',
      badgeText: '#ffffff',
    }
  }
  if (visualStatus === 'DEPARTED_SAVING') {
    return {
      stroke: '#f59e0b',
      fill: 'rgba(245, 158, 11, 0.16)',
      badgeBg: 'rgba(180, 83, 9, 0.94)',
      badgeText: '#ffffff',
    }
  }
  if (visualStatus === 'SAVE_FAILED') {
    return {
      stroke: '#ef4444',
      fill: 'rgba(239, 68, 68, 0.18)',
      badgeBg: 'rgba(185, 28, 28, 0.94)',
      badgeText: '#ffffff',
    }
  }
  return {
    stroke: '#3b82f6',
    fill: 'rgba(59, 130, 246, 0.14)',
    badgeBg: 'rgba(29, 78, 216, 0.94)',
    badgeText: '#ffffff',
  }
}

function drawExitSeats(ctx, layout, containRect, seatStates) {
  if (!layout?.seats?.length) return

  ctx.save()
  ctx.font = '600 11px Pretendard, "Malgun Gothic", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  for (const seat of layout.seats) {
    if (!seat.polygon || seat.polygon.length < 3) continue
    const points = seat.polygon.map((point) => mapNormalizedPointToCanvas(point, containRect))
    const info = seat.seatId ? seatStates?.get(seat.seatId) ?? null : null
    const isAdminDisabled = info?.active === false
    const isEmpty = info?.dbStatusAtTime === 'EMPTY'
    const isPending = Boolean(info?.departurePending)
    const isFailed = Boolean(info?.saveFailed)

    ctx.beginPath()
    ctx.moveTo(points[0][0], points[0][1])
    for (let i = 1; i < points.length; i += 1) {
      ctx.lineTo(points[i][0], points[i][1])
    }
    ctx.closePath()

    ctx.setLineDash(isAdminDisabled || isPending ? [5, 4] : [])
    if (isAdminDisabled) {
      ctx.fillStyle = 'rgba(100, 116, 139, 0.22)'
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.9)'
      ctx.lineWidth = 1.5
    } else if (isEmpty) {
      ctx.fillStyle = 'rgba(34, 197, 94, 0.22)'
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.92)'
      ctx.lineWidth = 2
    } else if (isFailed) {
      ctx.fillStyle = 'rgba(239, 68, 68, 0.22)'
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.95)'
      ctx.lineWidth = 2
    } else if (isPending) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.22)'
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.95)'
      ctx.lineWidth = 2
    } else {
      ctx.fillStyle = 'rgba(59, 130, 246, 0.16)'
      ctx.strokeStyle = 'rgba(147, 197, 253, 0.85)'
      ctx.lineWidth = 1.5
    }
    ctx.fill()
    ctx.stroke()
    ctx.setLineDash([])

    if (seat.seatNo) {
      let cx = 0
      let cy = 0
      for (const [px, py] of points) {
        cx += px
        cy += py
      }
      cx /= points.length
      cy /= points.length

      const tag = isAdminDisabled
        ? `${seat.seatNo} · 사용금지`
        : isEmpty
          ? `${seat.seatNo} · 빈자리`
          : seat.seatNo
      const labelWidth = ctx.measureText(tag).width + 10
      const labelHeight = 17
      drawRoundedRect(ctx, cx - labelWidth / 2, cy - labelHeight / 2, labelWidth, labelHeight, 4)
      ctx.fillStyle = isAdminDisabled
        ? 'rgba(51, 65, 85, 0.88)'
        : isEmpty
          ? 'rgba(21, 128, 61, 0.88)'
          : isFailed
            ? 'rgba(185, 28, 28, 0.88)'
            : isPending
              ? 'rgba(180, 83, 9, 0.88)'
              : 'rgba(15, 23, 42, 0.76)'
      ctx.fill()

      ctx.fillStyle = '#f8fafc'
      ctx.fillText(tag, cx, cy + 0.5)
    }
  }

  ctx.restore()
}

function drawExitTracks(ctx, tracks, containRect) {
  if (!tracks?.length) return

  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'

  for (const track of tracks) {
    const box = mapNormalizedBboxToCanvas(track.bbox, containRect)
    if (!box) continue

    const palette = exitTrackPalette(track.visualStatus)

    ctx.fillStyle = palette.fill
    ctx.fillRect(box.x, box.y, box.width, box.height)
    ctx.strokeStyle = palette.stroke
    ctx.lineWidth = 2.5
    ctx.strokeRect(box.x, box.y, box.width, box.height)

    const mainText = track.displayLabel || track.primaryLabel || ''
    if (!mainText) continue

    ctx.font = '700 13px Pretendard, "Malgun Gothic", sans-serif'
    const padX = 8
    const tagHeight = 24
    const textWidth = ctx.measureText(mainText).width
    const tagWidth = Math.min(containRect.width - 4, textWidth + padX * 2)

    let tagX = box.x
    if (tagX + tagWidth > containRect.x + containRect.width - 2) {
      tagX = containRect.x + containRect.width - tagWidth - 2
    }
    if (tagX < containRect.x + 2) {
      tagX = containRect.x + 2
    }

    let tagY = box.y - tagHeight - 4
    if (tagY < containRect.y + 2) {
      tagY = Math.min(containRect.y + containRect.height - tagHeight - 2, box.y + 4)
    }

    drawRoundedRect(ctx, tagX, tagY, tagWidth, tagHeight, 5)
    ctx.fillStyle = palette.badgeBg
    ctx.fill()

    ctx.fillStyle = palette.badgeText
    ctx.fillText(mainText, tagX + padX, tagY + tagHeight / 2 + 0.5, Math.max(10, tagWidth - padX * 2))

    const parts = []
    if (typeof track.metrics?.vehicle_detection === 'number') {
      parts.push(`탐지 ${Number((track.metrics.vehicle_detection * 100).toFixed(1))}%`)
    }
    if (typeof track.metrics?.current_seat_overlap === 'number') {
      parts.push(`겹침 ${Number((track.metrics.current_seat_overlap * 100).toFixed(1))}%`)
    }
    if (parts.length > 0) {
      const subText = parts.join(' · ')
      ctx.font = '600 11px ui-monospace, Consolas, monospace'
      const subWidth = Math.min(containRect.width - 4, ctx.measureText(subText).width + 10)
      const subHeight = 18
      const subY = Math.min(containRect.y + containRect.height - subHeight - 2, box.y + box.height + 3)
      drawRoundedRect(ctx, tagX, subY, subWidth, subHeight, 4)
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)'
      ctx.fill()
      ctx.fillStyle = '#e2e8f0'
      ctx.fillText(subText, tagX + 5, subY + subHeight / 2 + 0.5, Math.max(10, subWidth - 10))
    }
  }

  ctx.restore()
}

export function renderWookExitOverlay({
  canvas,
  containerWidth,
  containerHeight,
  mediaWidth,
  mediaHeight,
  devicePixelRatio = 1,
  renderState,
}) {
  if (!canvas) return null
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const size = syncCanvasBackingSize(canvas, containerWidth, containerHeight, devicePixelRatio)
  ctx.setTransform(size.scaleX, 0, 0, size.scaleY, 0, 0)
  ctx.clearRect(0, 0, size.cssWidth, size.cssHeight)

  const resolvedMediaW = (Number.isFinite(mediaWidth) && mediaWidth > 0 ? mediaWidth : null)
    ?? renderState?.frame?.sourceWidth
    ?? renderState?.layout?.sourceWidth
    ?? null
  const resolvedMediaH = (Number.isFinite(mediaHeight) && mediaHeight > 0 ? mediaHeight : null)
    ?? renderState?.frame?.sourceHeight
    ?? renderState?.layout?.sourceHeight
    ?? null

  const containRect = computeContainRect({
    containerWidth: size.cssWidth,
    containerHeight: size.cssHeight,
    mediaWidth: resolvedMediaW,
    mediaHeight: resolvedMediaH,
  })
  if (!containRect) return null

  drawExitSeats(ctx, renderState?.layout, containRect, renderState?.seatStates)
  drawExitTracks(ctx, renderState?.tracks, containRect)
  return containRect
}
