import { useCallback, useEffect, useRef, useState } from 'react'
import {
  describeWookParkingError,
  getManagedFloors,
  getManagedZones,
  getZoneLayout,
  PARKING_CHANGED_EVENT,
  PARKING_FLOORS_CHANGED_EVENT,
  PARKING_OCCUPANCY_CHANGED_EVENT,
} from '../api/wookParkingManagementApi.js'
import { sortOccupancyFloors } from '../utils/occupancyNavigation.js'
import { buildSeatPolygon } from '../utils/seatGeometry.js'

const POLL_INTERVAL_MS = 10_000

export function sortManagedFloors(floors = []) {
  return sortOccupancyFloors(floors ?? [])
}

/**
 * 서버의 실제 층 목록을 기준으로 다음 지하층 기본값을 계산합니다.
 * 예: B1~B5가 있으면 { floorName: 'B6', floorOrder: -6 }.
 */
export function suggestNextBasementFloor(floors = []) {
  let maxBasement = 0
  for (const floor of floors ?? []) {
    const match = /^B\s*(\d+)$/i.exec(String(floor?.floorName ?? '').trim())
    if (match) {
      const level = Number(match[1])
      if (Number.isFinite(level) && level > maxBasement) maxBasement = level
    }
  }
  const next = maxBasement + 1
  return {
    floorName: `B${next}`,
    floorOrder: -next,
    floorType: 'NORMAL',
    description: '',
  }
}

export function validateNewFloorInput({ floorName, floorOrder, floorType, description }, existingFloors = []) {
  const trimmedName = String(floorName ?? '').trim()
  if (!trimmedName) return '층 이름을 입력해 주세요.'
  if (trimmedName.length > 20) return '층 이름은 20자 이하로 입력해 주세요.'
  const duplicate = (existingFloors ?? []).some(
    (floor) => String(floor?.floorName ?? '').trim().toLowerCase() === trimmedName.toLowerCase(),
  )
  if (duplicate) return `'${trimmedName}' 층이 이미 등록되어 있습니다.`

  const numericOrder = Number(floorOrder)
  if (!Number.isInteger(numericOrder)) return '정렬 순서는 정수로 입력해 주세요.'
  if (!['NORMAL', 'VIP_ONLY'].includes(floorType)) return '층 유형을 선택해 주세요.'
  if (String(description ?? '').length > 100) return '설명은 100자 이하로 입력해 주세요.'
  return ''
}

/**
 * 사진 분석 응답이 교체 미리보기·저장에 사용할 수 있는지 검증합니다.
 * 검출 0개, 오래된 분석(isLatest=false), 구역/리비전 불일치, 유효하지 않은 좌표는 거부합니다.
 */
export function validatePhotoAnalysisResult(data, { expectedZoneId, expectedRevision } = {}) {
  if (!data || typeof data !== 'object') {
    return { valid: false, reason: '분석 응답 형식이 올바르지 않습니다.' }
  }
  if (!data.analysisId) {
    return { valid: false, reason: '분석 식별자(analysisId)가 없습니다.' }
  }
  if (expectedZoneId != null && String(data.zoneId) !== String(expectedZoneId)) {
    return { valid: false, reason: '다른 구역의 분석 응답이어서 무시했습니다.' }
  }
  if (data.isLatest === false) {
    return { valid: false, reason: '이미 더 최신 사진 분석이 존재해 이 분석 결과는 적용할 수 없습니다.' }
  }
  if (expectedRevision != null && data.baseRevision != null && Number(data.baseRevision) !== Number(expectedRevision)) {
    return { valid: false, reason: '주차면 배치가 변경되어 이 분석 결과는 적용할 수 없습니다. 다시 분석해 주세요.' }
  }
  const width = Number(data.imageSize?.width ?? 0)
  const height = Number(data.imageSize?.height ?? 0)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { valid: false, reason: '분석 이미지 크기가 유효하지 않습니다.' }
  }
  if (!Array.isArray(data.seats) || data.seats.length === 0) {
    return { valid: false, reason: '사진에서 검출된 주차면이 0개입니다. 기존 배치를 유지합니다.' }
  }
  for (const seat of data.seats) {
    if (!seat?.detectedId) {
      return { valid: false, reason: '검출된 주차면에 식별자가 누락되었습니다.' }
    }
    if (!buildSeatPolygon(seat.polygon, { width, height })) {
      return { valid: false, reason: `주차면 '${seat.seatNo ?? seat.detectedId}'의 좌표가 유효하지 않습니다.` }
    }
  }
  return { valid: true, reason: '' }
}

/**
 * 분석 응답의 diff.retained를 기준으로 초기 매핑({ detectedId -> existingSeatId | null })을 생성합니다.
 * 현재 구역의 실제 DB seatId에 존재하는 값만 연결합니다.
 */
export function buildInitialSeatMappings(analysis, existingSeats = []) {
  const validSeatIds = new Set((existingSeats ?? []).map((seat) => String(seat.seatId)))
  const retainedByDetected = new Map()
  for (const item of analysis?.diff?.retained ?? []) {
    if (item?.detectedId != null && item?.existingSeatId != null && validSeatIds.has(String(item.existingSeatId))) {
      retainedByDetected.set(String(item.detectedId), Number(item.existingSeatId))
    }
  }

  const mappings = {}
  for (const seat of analysis?.seats ?? []) {
    const key = String(seat.detectedId)
    mappings[key] = retainedByDetected.get(key) ?? null
  }
  return mappings
}

/**
 * 사진 교체 저장(PUT /zones/{zoneId}/layout) 가능 여부를 판정합니다.
 */
export function evaluateLayoutReplaceCommit({
  analysis,
  mappings = {},
  existingSeats = [],
  currentRevision,
  reviewConfirmed = false,
  saving = false,
}) {
  if (!analysis) return { allowed: false, reason: '분석 결과가 없습니다.' }
  if (saving) return { allowed: false, reason: '' }
  if (analysis.isLatest === false) {
    return { allowed: false, reason: '오래된 분석 결과입니다. 최신 사진으로 다시 분석해 주세요.' }
  }
  if (currentRevision != null && Number(analysis.baseRevision) !== Number(currentRevision)) {
    return { allowed: false, reason: '배치 revision이 변경되었습니다. 최신 배치를 확인하고 다시 분석해 주세요.' }
  }
  if (Array.isArray(analysis.conflicts) && analysis.conflicts.length > 0) {
    return {
      allowed: false,
      reason: '제외될 주차면에 주차 중인 차량(미출차 기록)이 있습니다. 관리자 강제 출차 후 다시 확인해 주세요.',
    }
  }
  if (analysis.mappingRequiresReview && !reviewConfirmed) {
    return { allowed: false, reason: '기존 주차면과의 매핑을 검토하고 확정 체크를 완료해 주세요.' }
  }

  const validSeatIds = new Set((existingSeats ?? []).map((seat) => String(seat.seatId)))
  const usedSeatIds = new Set()
  for (const seat of analysis.seats ?? []) {
    const mapped = mappings[String(seat.detectedId)]
    if (mapped == null || mapped === '') continue
    const key = String(mapped)
    if (!validSeatIds.has(key)) {
      return { allowed: false, reason: '현재 구역에 존재하지 않는 기존 주차면 ID가 매핑되어 있습니다.' }
    }
    if (usedSeatIds.has(key)) {
      return { allowed: false, reason: '같은 기존 주차면 ID가 두 개 이상의 검출 면에 중복 매핑되었습니다.' }
    }
    usedSeatIds.add(key)
  }

  return { allowed: true, reason: '' }
}

export function formatSeoulDateTime(value) {
  if (!value) return '-'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return String(value).replace('T', ' ')
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]))
  return `${fields.year}.${fields.month}.${fields.day} ${fields.hour}:${fields.minute}:${fields.second}`
}

function seoulYmd(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${fields.year}-${fields.month}-${fields.day}`
}

/** 기본 최근 7일 기간(Asia/Seoul 기준 YYYY-MM-DD)을 반환합니다. */
export function defaultHistoryDateRange(now = new Date()) {
  const end = new Date(now.getTime())
  const start = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000)
  return {
    from: seoulYmd(start),
    to: seoulYmd(end),
  }
}

export function formatHistoryLocation(item) {
  const parts = [
    item?.branchName,
    item?.floorName,
    item?.zoneName ? `${item.zoneName}구역` : null,
    item?.seatNo,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' / ') : '미확정'
}

export function formatHistoryDuration(durationSeconds) {
  if (durationSeconds == null || !Number.isFinite(Number(durationSeconds))) return '-'
  const totalSec = Math.max(0, Math.floor(Number(durationSeconds)))
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  if (hours === 0 && minutes === 0) return '1분 미만'
  if (hours === 0) return `${minutes}분`
  return minutes > 0 ? `${hours}시간 ${minutes}분` : `${hours}시간`
}

export function formatHistoryExitType(exitType) {
  if (!exitType) return { label: '미출차', tone: 'info' }
  const upper = String(exitType).toUpperCase()
  if (upper === 'ADMIN_FORCE_EXIT') return { label: '관리자 강제 출차', tone: 'bad' }
  if (upper === 'NORMAL') return { label: '일반 출차', tone: 'ok' }
  return { label: String(exitType), tone: 'muted' }
}

export function formatHistoryStatus(status) {
  const upper = String(status ?? '').toUpperCase()
  if (upper === 'PARKED') return { label: '주차 중 (PARKED)', tone: 'ok' }
  if (upper === 'ENTERED') return { label: '입차 (ENTERED)', tone: 'warn' }
  if (upper === 'EXITED') return { label: '출차 (EXITED)', tone: 'muted' }
  return { label: status || '-', tone: 'muted' }
}

export default function useWookParkingManagement() {
  const [floorsState, setFloorsState] = useState({ status: 'loading', items: [], error: '' })
  const [selectedFloorId, setSelectedFloorId] = useState(null)
  const [zonesState, setZonesState] = useState({ floorId: null, status: 'idle', items: [], error: '' })
  const [layoutsByZoneId, setLayoutsByZoneId] = useState({})
  const [lastSyncedAt, setLastSyncedAt] = useState(null)

  const selectedFloorIdRef = useRef(null)
  const floorsSeqRef = useRef(0)
  const zonesSeqRef = useRef(0)
  const layoutSeqRef = useRef(new Map())
  const floorsAbortRef = useRef(null)
  const zonesAbortRef = useRef(null)
  const layoutsAbortRef = useRef(new Map())
  const mutatingCountRef = useRef(0)
  const pollTimerRef = useRef(null)

  const beginMutation = useCallback(() => {
    mutatingCountRef.current += 1
  }, [])

  const endMutation = useCallback(() => {
    mutatingCountRef.current = Math.max(0, mutatingCountRef.current - 1)
  }, [])

  const selectFloorById = useCallback((floorId) => {
    const next = floorId == null ? null : Number(floorId)
    selectedFloorIdRef.current = next
    setSelectedFloorId(next)
  }, [])

  const fetchZoneLayout = useCallback(async (zoneId, { silent = false } = {}) => {
    const key = String(zoneId)
    layoutsAbortRef.current.get(key)?.abort()
    const controller = new AbortController()
    layoutsAbortRef.current.set(key, controller)
    const reqId = (layoutSeqRef.current.get(key) ?? 0) + 1
    layoutSeqRef.current.set(key, reqId)

    if (!silent) {
      setLayoutsByZoneId((prev) => ({
        ...prev,
        [key]: { ...(prev[key] ?? { seats: [] }), status: 'loading', error: '' },
      }))
    }

    try {
      const layout = await getZoneLayout(zoneId, { signal: controller.signal })
      if (controller.signal.aborted || layoutSeqRef.current.get(key) !== reqId) return null
      if (silent && mutatingCountRef.current > 0) return null
      setLayoutsByZoneId((prev) => ({
        ...prev,
        [key]: { ...layout, status: 'loaded', error: '' },
      }))
      setLastSyncedAt(new Date().toISOString())
      return layout
    } catch (error) {
      if (controller.signal.aborted || layoutSeqRef.current.get(key) !== reqId) return null
      setLayoutsByZoneId((prev) => ({
        ...prev,
        [key]: {
          ...(prev[key] ?? { seats: [] }),
          status: 'error',
          error: describeWookParkingError(error),
        },
      }))
      return null
    }
  }, [])

  const fetchZonesForFloor = useCallback(async (floorId, { silent = false } = {}) => {
    zonesAbortRef.current?.abort()
    if (floorId == null) {
      setZonesState({ floorId: null, status: 'idle', items: [], error: '' })
      return []
    }
    const controller = new AbortController()
    zonesAbortRef.current = controller
    const reqId = ++zonesSeqRef.current

    if (!silent) {
      setZonesState((prev) => (
        prev.floorId === floorId
          ? { ...prev, status: 'loading', error: '' }
          : { floorId, status: 'loading', items: [], error: '' }
      ))
    }

    try {
      const items = await getManagedZones(floorId, { signal: controller.signal })
      if (controller.signal.aborted || reqId !== zonesSeqRef.current) return null
      if (silent && mutatingCountRef.current > 0) return null
      setZonesState({ floorId, status: 'loaded', items, error: '' })
      setLastSyncedAt(new Date().toISOString())
      await Promise.all(items.map((zone) => fetchZoneLayout(zone.zoneId, { silent })))
      return items
    } catch (error) {
      if (controller.signal.aborted || reqId !== zonesSeqRef.current) return null
      setZonesState((prev) => ({
        floorId,
        status: 'error',
        items: prev.floorId === floorId ? prev.items : [],
        error: describeWookParkingError(error),
      }))
      return null
    }
  }, [fetchZoneLayout])

  const fetchFloors = useCallback(async ({ preferredFloorId = null, silent = false } = {}) => {
    floorsAbortRef.current?.abort()
    const controller = new AbortController()
    floorsAbortRef.current = controller
    const reqId = ++floorsSeqRef.current

    if (!silent) {
      setFloorsState((prev) => ({ ...prev, status: 'loading', error: '' }))
    }

    try {
      const raw = await getManagedFloors({ signal: controller.signal })
      if (controller.signal.aborted || reqId !== floorsSeqRef.current) return null
      if (silent && mutatingCountRef.current > 0) return null
      const items = sortManagedFloors(raw)
      setFloorsState({ status: 'loaded', items, error: '' })
      setLastSyncedAt(new Date().toISOString())

      const desiredId = preferredFloorId ?? selectedFloorIdRef.current
      const matched = desiredId != null
        ? items.find((floor) => Number(floor.floorId) === Number(desiredId))
        : null
      const nextFloor = matched ?? items[0] ?? null
      const nextId = nextFloor ? Number(nextFloor.floorId) : null

      if (nextId !== selectedFloorIdRef.current) {
        selectedFloorIdRef.current = nextId
        setSelectedFloorId(nextId)
      }
      return { items, selectedFloorId: nextId }
    } catch (error) {
      if (controller.signal.aborted || reqId !== floorsSeqRef.current) return null
      setFloorsState((prev) => ({
        status: 'error',
        items: prev.items,
        error: describeWookParkingError(error),
      }))
      return null
    }
  }, [])

  // 초기 층 목록 조회
  useEffect(() => {
    const controller = new AbortController()
    floorsAbortRef.current?.abort()
    floorsAbortRef.current = controller
    const reqId = ++floorsSeqRef.current

    getManagedFloors({ signal: controller.signal })
      .then((raw) => {
        if (controller.signal.aborted || reqId !== floorsSeqRef.current) return
        const items = sortManagedFloors(raw)
        setFloorsState({ status: 'loaded', items, error: '' })
        setLastSyncedAt(new Date().toISOString())
        const nextId = items[0] ? Number(items[0].floorId) : null
        selectedFloorIdRef.current = nextId
        setSelectedFloorId(nextId)
      })
      .catch((error) => {
        if (controller.signal.aborted || reqId !== floorsSeqRef.current) return
        setFloorsState({ status: 'error', items: [], error: describeWookParkingError(error) })
      })

    return () => {
      controller.abort()
    }
  }, [])

  // 선택된 층이 바뀌면 구역과 각 구역 배치 조회
  useEffect(() => {
    if (selectedFloorId == null) return undefined
    const controller = new AbortController()
    zonesAbortRef.current?.abort()
    zonesAbortRef.current = controller
    const reqId = ++zonesSeqRef.current

    getManagedZones(selectedFloorId, { signal: controller.signal })
      .then((items) => {
        if (controller.signal.aborted || reqId !== zonesSeqRef.current) return
        setZonesState({ floorId: selectedFloorId, status: 'loaded', items, error: '' })
        setLastSyncedAt(new Date().toISOString())
        return Promise.all(items.map((zone) => fetchZoneLayout(zone.zoneId)))
      })
      .catch((error) => {
        if (controller.signal.aborted || reqId !== zonesSeqRef.current) return
        setZonesState({
          floorId: selectedFloorId,
          status: 'error',
          items: [],
          error: describeWookParkingError(error),
        })
      })

    return () => controller.abort()
  }, [selectedFloorId, fetchZoneLayout])

  // 기존 SSE/브라우저 이벤트(PARKING_FLOORS_CHANGED, PARKING_OCCUPANCY_CHANGED, PARKING_CHANGED) + 10초 비중첩 갱신
  useEffect(() => {
    let active = true
    const layoutControllers = layoutsAbortRef.current

    function scheduleNext() {
      if (!active) return
      pollTimerRef.current = setTimeout(async () => {
        if (!active) return
        if (mutatingCountRef.current === 0 && selectedFloorIdRef.current != null) {
          await fetchZonesForFloor(selectedFloorIdRef.current, { silent: true })
        }
        scheduleNext()
      }, POLL_INTERVAL_MS)
    }

    function handleFloorsChanged() {
      if (mutatingCountRef.current > 0) return
      void fetchFloors({ silent: true }).then((result) => {
        if (result?.selectedFloorId != null) {
          void fetchZonesForFloor(result.selectedFloorId, { silent: true })
        }
      })
    }

    function handleOccupancyChanged() {
      if (mutatingCountRef.current > 0 || selectedFloorIdRef.current == null) return
      void fetchZonesForFloor(selectedFloorIdRef.current, { silent: true })
    }

    scheduleNext()
    window.addEventListener(PARKING_FLOORS_CHANGED_EVENT, handleFloorsChanged)
    window.addEventListener(PARKING_OCCUPANCY_CHANGED_EVENT, handleOccupancyChanged)
    window.addEventListener(PARKING_CHANGED_EVENT, handleOccupancyChanged)

    return () => {
      active = false
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current)
      floorsAbortRef.current?.abort()
      zonesAbortRef.current?.abort()
      for (const ctrl of layoutControllers.values()) ctrl.abort()
      window.removeEventListener(PARKING_FLOORS_CHANGED_EVENT, handleFloorsChanged)
      window.removeEventListener(PARKING_OCCUPANCY_CHANGED_EVENT, handleOccupancyChanged)
      window.removeEventListener(PARKING_CHANGED_EVENT, handleOccupancyChanged)
    }
  }, [fetchFloors, fetchZonesForFloor])

  const activeFloor = floorsState.items.find((floor) => Number(floor.floorId) === Number(selectedFloorId)) ?? null
  const activeZones = zonesState.floorId === selectedFloorId ? zonesState.items : []

  return {
    floorsState,
    selectedFloorId,
    activeFloor,
    zonesState,
    activeZones,
    layoutsByZoneId,
    lastSyncedAt,
    selectFloorById,
    fetchFloors,
    fetchZonesForFloor,
    fetchZoneLayout,
    beginMutation,
    endMutation,
  }
}
