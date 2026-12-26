// 실시간 분석 불변 타임라인 조회 엔진 & 표시 유틸리티.
// - 분석 완료(COMPLETED) 후 서버가 반환한 전체 timeline(layout, frames, events)을 불변 구조로 보관합니다.
// - 임의의 재생 시각으로 앞뒤 탐색(seek)할 때 이진 탐색과 상태 체크포인트로 해당 시점의 정확한
//   tracking_frame, match_result, parking_changed만 복원합니다.
// - 미래 시점의 번호판·주차 상태를 과거 장면에 미리 표시하지 않습니다.
// - 실제 분석 프레임이 없는 긴 구간(MAX_FRAME_HOLD_MS 초과)에는 오래된 박스를 남기지 않습니다.

export const WOOK_LIVE_TIMELINE_CONFIG = Object.freeze({
  MAX_FRAME_HOLD_MS: 1000,   // 마지막 관측 프레임 유지 상한 (긴 미분석 구간 잔상 방지)
  CHECKPOINT_STRIDE: 32,     // 이벤트 체크포인트 간격 (탐색 시 전체 재계산 방지)
  SEEK_STEP_MS: 5000,        // 5초 앞/뒤 탐색 단위
  UI_SYNC_INTERVAL_MS: 150,  // 경량 재생 HUD 갱신 주기
})

export const LIVE_CONFIDENCE_FIELDS = Object.freeze([
  { key: 'vehicle_detection', label: '차량 탐지 신뢰도' },
  { key: 'plate_detection', label: '번호판 탐지 신뢰도' },
  { key: 'ocr_vote_agreement', label: 'OCR 투표 일치율' },
])

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function isValidTimeMs(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function normalizeId(value) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text.length > 0 ? text : null
}

function normalizeSeatIds(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const id = normalizeId(item)
    if (id && !seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

function normalizeSeatNos(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const text = normalizeId(item)
    if (text && !seen.has(text)) {
      seen.add(text)
      out.push(text)
    }
  }
  return out
}

function normalizeBbox(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return null
  const coords = bbox.map(Number)
  if (coords.some((n) => !Number.isFinite(n))) return null
  const [x1, y1, x2, y2] = coords
  if (x2 <= x1 || y2 <= y1) return null
  return Object.freeze([x1, y1, x2, y2])
}

function normalizeLayout(data) {
  if (!isObject(data)) return null
  const sourceWidth = Number(data.source_width ?? data.sourceWidth)
  const sourceHeight = Number(data.source_height ?? data.sourceHeight)
  const rawSeats = Array.isArray(data.seats) ? data.seats : []
  const seats = []
  const seatNoById = new Map()

  for (const seat of rawSeats) {
    if (!isObject(seat)) continue
    const seatId = normalizeId(seat.seat_id ?? seat.seatId)
    const seatNo = normalizeId(seat.seat_no ?? seat.seatNo) ?? seatId
    if (seatId && seatNo) {
      seatNoById.set(seatId, seatNo)
    }
    if (!Array.isArray(seat.polygon) || seat.polygon.length < 3) continue
    const polygon = []
    let validPolygon = true
    for (const point of seat.polygon) {
      if (!Array.isArray(point) || point.length < 2) {
        validPolygon = false
        break
      }
      const x = Number(point[0])
      const y = Number(point[1])
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        validPolygon = false
        break
      }
      polygon.push(Object.freeze([x, y]))
    }
    if (!validPolygon) continue
    seats.push(Object.freeze({ seatId, seatNo: seatNo ?? '', polygon: Object.freeze(polygon) }))
  }

  return Object.freeze({
    sourceWidth: Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : null,
    sourceHeight: Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : null,
    seats: Object.freeze(seats),
    seatNoById,
  })
}

function normalizeTrack(raw) {
  if (!isObject(raw)) return null
  const bbox = normalizeBbox(raw.bbox)
  if (!bbox) return null
  return Object.freeze({
    trackId: normalizeId(raw.track_id ?? raw.trackId),
    analysisVehicleId: normalizeId(raw.analysis_vehicle_id ?? raw.analysisVehicleId),
    bbox,
    observed: raw.observed !== false,
    detectionScore: typeof (raw.detection_score ?? raw.detectionScore) === 'number'
      && Number.isFinite(raw.detection_score ?? raw.detectionScore)
      ? (raw.detection_score ?? raw.detectionScore)
      : null,
    parkingStatus: typeof (raw.parking_status ?? raw.parkingStatus) === 'string'
      ? (raw.parking_status ?? raw.parkingStatus).trim().toUpperCase()
      : null,
    seatIds: Object.freeze(normalizeSeatIds(raw.seat_ids ?? raw.seatIds)),
    seatNos: Object.freeze(normalizeSeatNos(raw.seat_nos ?? raw.seatNos)),
  })
}

function normalizeFrame(raw, index) {
  if (!isObject(raw)) return null
  const payload = isObject(raw.data) ? raw.data : raw
  const ptsMs = isValidTimeMs(payload.pts_ms)
    ? payload.pts_ms
    : isValidTimeMs(payload.ptsMs)
      ? payload.ptsMs
      : isValidTimeMs(raw.video_time_ms)
        ? raw.video_time_ms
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
      : index,
    ptsMs,
    sourceWidth: Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : null,
    sourceHeight: Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : null,
    tracks,
    order: index,
  })
}

function normalizeTimelineEvent(raw, index) {
  if (!isObject(raw)) return null
  const type = normalizeId(raw.type)
  if (!type) return null
  if (!['vehicle_entered', 'match_result', 'parking_changed', 'plate_result'].includes(type)) {
    return null
  }
  const data = isObject(raw.data) ? raw.data : {}
  const videoTimeMs = isValidTimeMs(raw.video_time_ms)
    ? raw.video_time_ms
    : isValidTimeMs(raw.videoTimeMs)
      ? raw.videoTimeMs
      : isValidTimeMs(data.video_time_ms)
        ? data.video_time_ms
        : isValidTimeMs(data.pts_ms)
          ? data.pts_ms
          : 0
  const eventSeq = Number.isSafeInteger(raw.event_seq ?? raw.eventSeq)
    ? (raw.event_seq ?? raw.eventSeq)
    : index + 1

  return Object.freeze({
    eventSeq,
    type,
    videoTimeMs,
    data,
    order: index,
  })
}

function applyEventIntoMaps(event, state) {
  const { type, data, videoTimeMs, eventSeq } = event
  const vehicleId = normalizeId(data.analysis_vehicle_id ?? data.analysisVehicleId)

  if (type === 'plate_result') {
    const key = normalizeId(data.detection_id)
      ?? (Number.isSafeInteger(data.entry_order) ? `entry:${data.entry_order}` : `seq:${eventSeq}`)
    state.plateDetections.add(key)
    state.plateQueueTotal = Math.max(state.plateQueueTotal, state.plateDetections.size)
    return
  }

  if (type === 'match_result') {
    if (Number.isSafeInteger(data.queue_total) && data.queue_total >= 0) {
      state.plateQueueTotal = Math.max(state.plateQueueTotal, data.queue_total)
    }
    if (Number.isSafeInteger(data.queue_consumed) && data.queue_consumed >= 0) {
      state.plateQueueConsumed = Math.max(state.plateQueueConsumed, data.queue_consumed)
    }
    if (!vehicleId) return

    const matchStatus = normalizeId(data.match_status ?? data.matchStatus)?.toUpperCase() ?? null
    const ocrStatus = normalizeId(data.ocr_status ?? data.ocrStatus)?.toUpperCase() ?? null
    const rawPlate = normalizeId(data.plate)
    const plate = matchStatus === 'MATCHED' && ocrStatus !== 'OCR_ERROR' && rawPlate
      ? rawPlate
      : null

    state.matches.set(vehicleId, Object.freeze({
      analysisVehicleId: vehicleId,
      trackId: normalizeId(data.track_id ?? data.trackId),
      detectionId: normalizeId(data.detection_id ?? data.detectionId),
      plate,
      ocrStatus,
      matchStatus,
      appliedAtMs: videoTimeMs,
      eventSeq,
    }))
    return
  }

  if (type === 'parking_changed') {
    if (!vehicleId) return
    const incomingVersion = Number.isSafeInteger(data.version) ? data.version : null
    const existing = state.parking.get(vehicleId)
    if (existing && incomingVersion != null && existing.version != null && incomingVersion <= existing.version) {
      return
    }
    state.parking.set(vehicleId, Object.freeze({
      analysisVehicleId: vehicleId,
      version: incomingVersion ?? existing?.version ?? null,
      parkingStatus: normalizeId(data.parking_status ?? data.parkingStatus)?.toUpperCase() ?? null,
      seatIds: Object.freeze(normalizeSeatIds(data.seat_ids ?? data.seatIds)),
      seatNos: Object.freeze(normalizeSeatNos(data.seat_nos ?? data.seatNos)),
      appliedAtMs: videoTimeMs,
      eventSeq,
    }))
  }
}

function cloneWorkingState(source) {
  return {
    matches: new Map(source.matches),
    parking: new Map(source.parking),
    plateDetections: new Set(source.plateDetections),
    plateQueueTotal: source.plateQueueTotal,
    plateQueueConsumed: source.plateQueueConsumed,
  }
}

/**
 * 배열에서 getTime(arr[i]) <= targetMs 인 마지막 인덱스를 이진 탐색으로 찾습니다. 없으면 -1.
 */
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

/**
 * COMPLETED 세션의 전체 timeline 응답으로 불변·임의 탐색 가능 타임라인을 생성합니다.
 * - frames와 events는 절대 삭제·변형되지 않아 앞뒤 탐색 및 재재생을 반복할 수 있습니다.
 * - 이진 탐색 + 상태 체크포인트로 임의 시각 복원 비용을 최소화합니다.
 */
export function createWookLiveTimeline(timelineData, customConfig = {}) {
  const config = { ...WOOK_LIVE_TIMELINE_CONFIG, ...customConfig }
  const raw = isObject(timelineData) ? timelineData : {}

  const sessionId = normalizeId(raw.session_id ?? raw.sessionId)
  const layout = normalizeLayout(raw.layout)

  const frames = (Array.isArray(raw.frames) ? raw.frames : [])
    .map((item, idx) => normalizeFrame(item, idx))
    .filter(Boolean)
    .sort((a, b) => (a.ptsMs - b.ptsMs) || (a.frameIndex - b.frameIndex) || (a.order - b.order))
  Object.freeze(frames)

  const events = (Array.isArray(raw.events) ? raw.events : [])
    .map((item, idx) => normalizeTimelineEvent(item, idx))
    .filter(Boolean)
    .sort((a, b) => (a.videoTimeMs - b.videoTimeMs) || (a.eventSeq - b.eventSeq) || (a.order - b.order))
  Object.freeze(events)

  const lastFrameMs = frames.length > 0 ? frames[frames.length - 1].ptsMs : 0
  const lastEventMs = events.length > 0 ? events[events.length - 1].videoTimeMs : 0
  const declaredDuration = raw.duration_ms ?? raw.durationMs
  const durationMs = isValidTimeMs(declaredDuration) && declaredDuration > 0
    ? declaredDuration
    : Math.max(lastFrameMs, lastEventMs)

  // 체크포인트 생성: stride마다 누적 상태 스냅샷 저장 (임의 탐색 시 최대 stride-1개만 재적용)
  const stride = Math.max(1, config.CHECKPOINT_STRIDE)
  const emptyState = {
    matches: new Map(),
    parking: new Map(),
    plateDetections: new Set(),
    plateQueueTotal: 0,
    plateQueueConsumed: 0,
  }
  const checkpoints = []
  const buildState = cloneWorkingState(emptyState)
  for (let i = 0; i < events.length; i += 1) {
    applyEventIntoMaps(events[i], buildState)
    if ((i + 1) % stride === 0) {
      checkpoints.push({
        eventIndex: i,
        snapshot: cloneWorkingState(buildState),
      })
    }
  }

  // 마지막 조회 위치 캐시 (순방향 재생 시 O(1) 증분 갱신)
  let cachedEventIndex = -1
  let cachedState = cloneWorkingState(emptyState)

  function stateAtEventIndex(targetIndex) {
    if (targetIndex < 0) {
      if (cachedEventIndex !== -1) {
        cachedEventIndex = -1
        cachedState = cloneWorkingState(emptyState)
      }
      return cachedState
    }

    if (targetIndex === cachedEventIndex) {
      return cachedState
    }

    // 순방향 소폭 진행: 캐시에서 이어서 적용
    if (targetIndex > cachedEventIndex && (targetIndex - cachedEventIndex) < stride) {
      for (let i = cachedEventIndex + 1; i <= targetIndex; i += 1) {
        applyEventIntoMaps(events[i], cachedState)
      }
      cachedEventIndex = targetIndex
      return cachedState
    }

    // 역방향 탐색 또는 원거리 점프: targetIndex 이하의 가장 가까운 체크포인트에서 복원
    const cpSlot = Math.floor((targetIndex + 1) / stride) - 1
    let startIndex
    if (cpSlot >= 0 && cpSlot < checkpoints.length) {
      const cp = checkpoints[cpSlot]
      cachedState = cloneWorkingState(cp.snapshot)
      startIndex = cp.eventIndex + 1
    } else {
      cachedState = cloneWorkingState(emptyState)
      startIndex = 0
    }

    for (let i = startIndex; i <= targetIndex; i += 1) {
      applyEventIntoMaps(events[i], cachedState)
    }
    cachedEventIndex = targetIndex
    return cachedState
  }

  function resolveSeatNos(seatNos, seatIds) {
    if (seatNos && seatNos.length > 0) return seatNos
    if (!seatIds || seatIds.length === 0 || !layout?.seatNoById) return []
    return seatIds.map((id) => layout.seatNoById.get(id)).filter(Boolean)
  }

  /**
   * 임의의 playbackTimeMs 시점에 표시할 오버레이 상태를 계산합니다.
   * - 현재 시각 이하의 프레임·매칭·주차 상태만 반영합니다.
   * - 뒤로 탐색 시 미래의 번호판·주차 상태를 즉시 제거하고 해당 시점으로 정확히 복원합니다.
   */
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
    const occupiedSeatIds = new Set()
    const occupiedSeatNos = new Set()

    if (frameFresh) {
      for (const track of candidateFrame.tracks) {
        if (!track.observed) continue

        const vehicleId = track.analysisVehicleId
        const match = vehicleId ? eventState.matches.get(vehicleId) ?? null : null
        const parking = vehicleId ? eventState.parking.get(vehicleId) ?? null : null

        const hasMatchedPlate = Boolean(match?.matchStatus === 'MATCHED' && match.plate)
        const primaryLabel = hasMatchedPlate
          ? match.plate
          : `추적 ID: ${track.trackId ?? vehicleId ?? '?'}`

        const parkingStatus = parking?.parkingStatus ?? track.parkingStatus ?? 'NOT_PARKED'
        const seatIds = parking ? parking.seatIds : track.seatIds
        const rawSeatNos = parking
          ? (parking.seatNos.length > 0
              ? parking.seatNos
              : (parking.parkingStatus === track.parkingStatus ? track.seatNos : []))
          : track.seatNos
        const seatNos = resolveSeatNos(rawSeatNos, seatIds)

        let displayLabel = primaryLabel
        if (parkingStatus === 'PARKED') {
          displayLabel = seatNos.length > 0
            ? `${primaryLabel} / ${seatNos.join(', ')} / 주차 완료`
            : `${primaryLabel} / 주차 완료`
          for (const id of seatIds) occupiedSeatIds.add(id)
          for (const no of seatNos) occupiedSeatNos.add(no)
        } else if (parkingStatus === 'WRONG_PARKING') {
          displayLabel = seatNos.length > 0
            ? `${primaryLabel} / ${seatNos.join(', ')} / 오주차`
            : `${primaryLabel} / 오주차`
          for (const id of seatIds) occupiedSeatIds.add(id)
          for (const no of seatNos) occupiedSeatNos.add(no)
        }

        activeTracks.push({
          trackId: track.trackId,
          analysisVehicleId: vehicleId,
          bbox: track.bbox,
          detectionScore: track.detectionScore,
          matchedPlate: hasMatchedPlate ? match.plate : null,
          matchStatus: match?.matchStatus ?? null,
          parkingStatus,
          seatIds,
          seatNos,
          primaryLabel,
          displayLabel,
        })
      }
    }

    return {
      playbackTimeMs,
      frame: frameFresh ? candidateFrame : null,
      layout,
      tracks: activeTracks,
      occupiedSeatIds,
      occupiedSeatNos,
      plateQueueTotal: eventState.plateQueueTotal,
      plateQueueConsumed: eventState.plateQueueConsumed,
    }
  }

  return {
    sessionId,
    durationMs,
    layout,
    frameCount: frames.length,
    eventCount: events.length,
    checkpointCount: checkpoints.length,
    config,
    queryAt,
  }
}

/* ───────────── 상태 · 신뢰도 · 입력 정규화 유틸 ───────────── */

export function formatLiveConfidenceItems(confidence) {
  if (!isObject(confidence)) return []
  const items = []
  for (const field of LIVE_CONFIDENCE_FIELDS) {
    const val = confidence[field.key]
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 1) {
      items.push({ key: field.key, label: field.label, text: `${Math.round(val * 100)}%` })
    }
  }
  return items
}

/**
 * datetime-local 입력값("YYYY-MM-DDTHH:mm" 또는 "YYYY-MM-DDTHH:mm:ss")을
 * 시간대 변환 없이 Spring LocalDateTime 문자열("YYYY-MM-DDTHH:mm:ss")로 정규화합니다.
 */
export function normalizeLocalEntryTimeInput(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed}:00`
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    return trimmed
  }
  return ''
}

export function deriveLiveAnalysisStatus({ phase, session = null, errorMessage = '' }) {
  if (phase === 'expired') {
    return {
      label: '보관 만료',
      tone: 'warn',
      detail: errorMessage || '세션 보관 기간이 만료되었습니다. 새 분석을 시작해 주세요.',
      progressText: '',
      stagePercent: null,
    }
  }

  if (phase === 'error') {
    return {
      label: '오류',
      tone: 'bad',
      detail: errorMessage || session?.error?.message || '실시간 분석 중 오류가 발생했습니다.',
      progressText: '',
      stagePercent: null,
    }
  }

  if (phase === 'uploading') {
    return {
      label: '영상 업로드 중',
      tone: 'run',
      detail: '번호판 영상과 주차 영상을 서버로 전송하고 있습니다.',
      progressText: '',
      stagePercent: null,
    }
  }

  if (phase === 'loading_playback') {
    return {
      label: '재생 데이터 준비 중',
      tone: 'run',
      detail: '전체 분석이 완료되었습니다. 재생용 타임라인과 영상 접근을 준비하고 있습니다.',
      progressText: '',
      stagePercent: null,
    }
  }

  if (phase === 'ready') {
    return {
      label: '분석 완료',
      tone: 'ok',
      detail: '전체 분석과 재생 준비가 완료되었습니다. 아래 플레이어에서 자유롭게 재생·탐색할 수 있습니다.',
      progressText: '',
      stagePercent: null,
    }
  }

  if (phase === 'canceled') {
    return {
      label: '중지됨',
      tone: 'muted',
      detail: '진행 중이던 분석 세션을 중지했습니다.',
      progressText: '',
      stagePercent: null,
    }
  }

  if (phase === 'running') {
    const stage = session?.stage ?? null
    const label = stage === 'PARKING'
      ? '주차 분석 중'
      : stage === 'PLATE'
        ? '번호판 분석 중'
        : '분석 진행 중'
    const detail = session?.message || (
      stage === 'PARKING'
        ? '주차 영상을 분석하고 있습니다. 완료되면 전체 구간을 끊김 없이 재생할 수 있습니다.'
        : stage === 'PLATE'
          ? '번호판 영상을 먼저 분석하고 있습니다. 분석이 모두 완료된 뒤 재생이 활성화됩니다.'
          : '서버에서 분석을 진행하고 있습니다. 다른 메뉴로 이동해도 분석은 계속 진행됩니다.'
    )

    let progressText = ''
    let stagePercent = null
    const processed = session?.processedFrames
    const total = session?.totalFrames
    const stagePrefix = stage === 'PARKING'
      ? '주차 분석 단계'
      : stage === 'PLATE'
        ? '번호판 분석 단계'
        : '현재 단계'

    if (typeof processed === 'number' && typeof total === 'number' && total > 0) {
      stagePercent = Math.min(100, Math.max(0, Math.round((processed / total) * 100)))
      progressText = `${stagePrefix} ${processed.toLocaleString('ko-KR')} / ${total.toLocaleString('ko-KR')} 프레임 (${stagePercent}%)`
    } else if (typeof processed === 'number') {
      progressText = `${stagePrefix} ${processed.toLocaleString('ko-KR')} 프레임 처리됨`
    } else if (typeof session?.processedUntilMs === 'number' && session.processedUntilMs > 0) {
      progressText = `${stagePrefix} ${(session.processedUntilMs / 1000).toFixed(1)}초 구간 처리됨`
    }

    return {
      label,
      tone: 'run',
      detail,
      progressText,
      stagePercent,
    }
  }

  return {
    label: '대기',
    tone: 'muted',
    detail: '층·구역과 번호판·주차 영상을 선택한 뒤 분석 시작을 눌러 주세요.',
    progressText: '',
    stagePercent: null,
  }
}
