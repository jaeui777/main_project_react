const UNKNOWN = ['정보 없음', 'gray']

export const PHASE = {
  idle: '대기',
  scan: '번호판 스캔 중',
  parking: '주차 분석 중',
  complete: '완료',
  error: '오류',
}

export const CONNECTION = {
  idle: '연결 대기',
  connecting: '연결 중',
  open: '연결됨',
  closed: '수신 완료',
  failed: '연결 실패',
}

export function aiStatusText(status) {
  const code = typeof status === 'string' ? status.toUpperCase() : status
  if (code === true || ['CONNECTED', 'OPEN', 'OK'].includes(code)) return '연결됨'
  if (code === false || ['DISCONNECTED', 'FAILED', 'ERROR'].includes(code)) return '연결 실패'
  if (code === 'CONNECTING') return '연결 중'
  return typeof status === 'string' ? status : '정보 없음'
}

const PARKING = {
  PARKED: ['주차 완료', 'green'],
  NOT_PARKED: ['미주차', 'orange'],
  WRONG_PARKING: ['주차 위반', 'red'],
}
const MATCH = {
  MATCHED: ['매칭 성공', 'green'],
  QUEUE_EMPTY: ['매칭할 번호판 없음', 'orange'],
  UNMATCHED: ['미매칭', 'gray'],
  OCR_ERROR: ['OCR 인식 실패', 'red'],
  TRACK_UNCERTAIN: ['추적 불확실', 'red'],
}
const TRACKING = {
  TRACKED: ['정상 추적', 'blue'],
  RECOVERED: ['추적 복구', 'purple'],
  LOST: ['추적 유실', 'red'],
}
const OCR = { OK: ['인식 성공', 'green'], ERROR: ['인식 실패', 'red'] }

const statusBadge = (statuses, status) => Object.hasOwn(statuses, status) ? statuses[status] : UNKNOWN
export const parkingBadge = (vehicle) => statusBadge(PARKING, vehicle?.parking_status)
export const matchBadge = (vehicle) => statusBadge(MATCH, matchStatus(vehicle))
export const trackingBadge = (vehicle) => statusBadge(TRACKING, vehicle?.tracking_status)
export const ocrBadge = (vehicle) => OCR[ocrStatus(vehicle)] ?? UNKNOWN
const array = (value) => Array.isArray(value) ? value : []

export function plateOf(vehicle) {
  if (!vehicle) return null
  if (Object.hasOwn(vehicle, 'plate')) return vehicle.plate
  return ['error', 'unmatched'].includes(vehicle.streamResult) ? null : (vehicle.streamResult ?? null)
}

export function matchStatus(vehicle) {
  if (!vehicle) return null
  if (Object.hasOwn(vehicle, 'match_status')) {
    return typeof vehicle.match_status === 'string' ? vehicle.match_status.toUpperCase() : null
  }
  if (vehicle.streamResult === 'unmatched') return 'UNMATCHED'
  return plateOf(vehicle) ? 'MATCHED' : null
}

export function ocrStatus(vehicle) {
  if (vehicle.ocr_status != null) return vehicle.ocr_status === 'OK' ? 'OK' : 'ERROR'
  if (vehicle.streamResult === 'error') return 'ERROR'
  return plateOf(vehicle) ? 'OK' : null
}

export function spaceIds(vehicle) {
  return Array.isArray(vehicle.parking_space_ids) ? vehicle.parking_space_ids
    : vehicle.parking_space_id == null ? [] : [vehicle.parking_space_id]
}

export const trackingGaps = (vehicle) => array(vehicle.tracking_gaps).filter((gap) => gap && typeof gap === 'object')
export const isUnmatched = (vehicle) => ['QUEUE_EMPTY', 'UNMATCHED', 'OCR_ERROR', 'TRACK_UNCERTAIN'].includes(matchStatus(vehicle))
export const isRecovered = (vehicle) => vehicle.tracking_status === 'RECOVERED' || trackingGaps(vehicle).some((gap) => gap.recovered)
export const isVideoTime = (value) => Number.isFinite(value) && value >= 0

export function formatSeconds(value) {
  return isVideoTime(value) ? `${value.toLocaleString('ko-KR', { maximumFractionDigits: 3 })}초` : '정보 없음'
}

function compareOrder(first, second, field) {
  return (Number(first[field] ?? Infinity) - Number(second[field] ?? Infinity)) || 0
}

export const scanOrder = (first, second) => compareOrder(first, second, 'order')
export const entryOrder = (first, second) => compareOrder(first, second, 'entry_order')

export function initialAnalysis() {
  return {
    phase: 'idle', connection: 'idle', session: null, updatedAt: null, aiStatus: null,
    scan: new Map(), scanFinal: false, parking: new Map(), parkingReport: {}, result: null, error: null, logs: [],
  }
}

const PARKING_METADATA = [
  'parking_space_ids', 'available_space_ids', 'unavailable_space_ids', 'parking_space_polygons',
  'analysis_video_url', 'video_url', 'cctv_url', 'analysis_image_url', 'cctv_image_url',
]

function parkingMetadata(data) {
  return Object.fromEntries(PARKING_METADATA.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]))
}

function addConnectionLog(state, connection) {
  return [{ id: `connection:${connection}`, label: `Spring 스트림 ${CONNECTION[connection]}`, tone: connection === 'failed' ? 'red' : 'blue' }, ...state.logs]
}

function reportedAiStatus(event) {
  const sources = [event, event.data, event.data.result?.scan, event.data.result?.parking, event.data.result]
  for (const source of sources) {
    const status = source?.ai_service_status ?? source?.ai_connection_status
    if (typeof status === 'boolean' || (typeof status === 'string' && status.trim())) return status
  }
  return null
}

function updateVersion(event) {
  for (const field of ['version', 'revision', 'sequence', 'update_order']) {
    const value = event.data.vehicle[field] ?? event.data[field] ?? event[field]
    if (Number.isFinite(value) || (typeof value === 'string' && value.trim() && Number.isFinite(Number(value)))) {
      return { field, value: Number(value) }
    }
  }
  return null
}

function updateVehicle(previous, event, key) {
  const id = String(event.data.vehicle[key])
  const old = previous.get(id)
  const version = updateVersion(event)
  if (version && old?.version?.field === version.field && version.value <= old.version.value) {
    return previous
  }
  return new Map(previous).set(id, {
    vehicle: { ...old?.vehicle, ...event.data.vehicle, streamResult: event.data.result },
    version: version ?? old?.version,
  })
}

function replaceReport(report, key, results, resultOrder) {
  return new Map(report.vehicles.map((vehicle) => [
    String(vehicle[key]),
    { vehicle: { ...vehicle, streamResult: results?.[vehicle[resultOrder]] } },
  ]))
}

function vehicleLogs(state, group, next, ids) {
  const additions = []
  for (const id of ids) {
    const previous = state[group].get(id)?.vehicle
    const vehicle = next.get(id).vehicle
    const plate = plateOf(vehicle)
    const name = plate ?? (group === 'scan' ? `인식 순서 ${id}` : `차량 ${id}`)
    const add = (kind, label, tone, time) => {
      additions.push({ id: `${group}:${id}:${kind}:${state.logs.length + additions.length}`, label, name, tone, time })
    }

    if (!previous) add('detection', group === 'scan' ? '번호판 영상 신규 탐지' : '주차 영상 신규 탐지', 'blue', vehicle.first_seen_sec)
    if (group === 'scan') {
      if (plate && ocrStatus(vehicle) === 'OK' &&
        (!previous || ocrStatus(previous) !== 'OK' || plateOf(previous) !== plate)) {
        add('ocr', '번호판 인식 성공', 'green', vehicle.last_read_sec)
      }
      continue
    }

    const match = matchStatus(vehicle)
    if (match !== matchStatus(previous) || (match === 'MATCHED' && plateOf(previous) !== plate)) {
      if (match === 'MATCHED') add('match', '번호판 매칭 성공', 'green', vehicle.matched_sec)
      else if (isUnmatched(vehicle)) add('match', MATCH[match][0], MATCH[match][1], vehicle.matched_sec)
    }
    if (vehicle.parking_status !== previous?.parking_status) {
      if (vehicle.parking_status === 'PARKED') add('parking', '주차 완료', 'green', vehicle.parked_sec)
      if (vehicle.parking_status === 'WRONG_PARKING') add('violation', '주차 위반', 'red', vehicle.parked_sec)
    }
    const currentSpaces = spaceIds(vehicle).map(String).sort()
    if (previous && currentSpaces.join('\0') !== spaceIds(previous).map(String).sort().join('\0')) {
      add('location', `주차 위치 변경 · ${currentSpaces.join(', ') || '주차면 정보 없음'}`, 'blue', vehicle.location_changed_sec)
    }
    if (vehicle.identity_uncertain === true && previous?.identity_uncertain !== true) {
      add('identity', '차량 식별 불확실', 'red', vehicle.identity_uncertain_sec)
    }

    const oldGaps = previous ? trackingGaps(previous) : []
    const gaps = trackingGaps(vehicle)
    let loggedLoss = false
    let loggedRecovery = false
    for (const [index, gap] of gaps.entries()) {
      const old = isVideoTime(gap.last_seen_sec) ? oldGaps.find((item) => item.last_seen_sec === gap.last_seen_sec) : oldGaps[index]
      if (!old && (previous?.tracking_status !== 'LOST' || oldGaps.length)) {
        add(`gap-${index}`, '추적 유실', 'red', gap.last_seen_sec)
        loggedLoss = true
      }
      if (gap.recovered === true && old?.recovered !== true &&
        (previous?.tracking_status !== 'RECOVERED' || oldGaps.length)) {
        const end = isVideoTime(gap.last_seen_sec) && isVideoTime(gap.duration_sec) ? gap.last_seen_sec + gap.duration_sec : null
        add(`recovery-${index}`, '추적 복구', 'purple', end)
        loggedRecovery = true
      }
    }
    if (!loggedLoss && vehicle.tracking_status === 'LOST' && previous?.tracking_status !== 'LOST') {
      add('lost', '추적 유실', 'red', vehicle.tracking_lost_sec)
    }
    if (!loggedRecovery && vehicle.tracking_status === 'RECOVERED' && previous?.tracking_status !== 'RECOVERED') {
      add('recovered', '추적 복구', 'purple', vehicle.tracking_recovered_sec)
    }
  }
  return additions.length ? [...additions.reverse(), ...state.logs] : state.logs
}

export function analysisReducer(state, action) {
  switch (action.type) {
    case 'start': {
      const next = { ...initialAnalysis(), phase: 'scan', connection: 'connecting' }
      return { ...next, logs: addConnectionLog(next, 'connecting') }
    }
    case 'open':
      return { ...state, connection: 'open', logs: addConnectionLog(state, 'open') }
    case 'failure':
      return { ...state, phase: 'error', error: action.error, connection: 'failed', logs: addConnectionLog(state, 'failed') }
    case 'event':
      break
    default:
      return state
  }

  const { event, at } = action
  const { data } = event
  const next = {
    ...state,
    session: event.session_id,
    updatedAt: at,
    aiStatus: reportedAiStatus(event) ?? state.aiStatus,
  }
  switch (event.type) {
    case 'scan_vehicle': {
      next.scan = updateVehicle(state.scan, event, 'order')
      if (next.scan !== state.scan) next.logs = vehicleLogs(state, 'scan', next.scan, [String(data.vehicle.order)])
      break
    }
    case 'scan_complete':
      next.scan = replaceReport(data, 'order', data.scan_results, 'order')
      next.scanFinal = true
      next.phase = 'parking'
      next.logs = vehicleLogs(state, 'scan', next.scan, next.scan.keys())
      break
    case 'parking_vehicle': {
      next.parking = updateVehicle(state.parking, event, 'vehicle_id')
      if (next.parking !== state.parking) {
        next.parkingReport = { ...state.parkingReport, ...parkingMetadata(data) }
        next.logs = vehicleLogs(state, 'parking', next.parking, [String(data.vehicle.vehicle_id)])
      }
      break
    }
    case 'complete': {
      next.phase = 'complete'
      next.result = data.result
      next.scan = replaceReport(data.result.scan, 'order', data.result.scan.scan_results, 'order')
      next.scanFinal = true
      next.parking = replaceReport(data.result.parking, 'vehicle_id', data.result.parking.matches, 'entry_order')
      next.parkingReport = parkingMetadata(data.result.parking)
      next.connection = 'closed'
      next.logs = vehicleLogs(state, 'scan', next.scan, next.scan.keys())
      next.logs = vehicleLogs({ ...state, logs: next.logs }, 'parking', next.parking, next.parking.keys())
      next.logs = addConnectionLog(next, 'closed')
      break
    }
    case 'error':
      next.phase = 'error'
      next.error = data
      next.connection = 'failed'
      next.logs = addConnectionLog(next, 'failed')
      break
  }
  if (next.aiStatus !== state.aiStatus && aiStatusText(next.aiStatus) !== aiStatusText(state.aiStatus)) {
    next.logs = [{ id: `ai:${next.logs.length}`, label: `AI 서비스 ${aiStatusText(next.aiStatus)}`, tone: 'blue' }, ...next.logs]
  }
  return next
}

export function parkingSpaces(vehicles, report) {
  const spaces = new Map()
  const available = new Set(array(report.available_space_ids).map(String))
  const occupied = new Set(array(report.unavailable_space_ids).map(String))
  const polygons = report.parking_space_polygons ?? {}
  for (const id of [...array(report.parking_space_ids), ...available, ...occupied, ...Object.keys(polygons)]) {
    spaces.set(String(id), { id: String(id), vehicles: [], polygon: polygons[id] })
  }
  for (const vehicle of vehicles) {
    for (const space of spaceIds(vehicle)) {
      const id = String(space)
      if (!spaces.has(id)) spaces.set(id, { id, vehicles: [] })
      spaces.get(id).vehicles.push(vehicle)
    }
  }
  for (const space of spaces.values()) {
    const violation = space.vehicles.some((vehicle) => vehicle.parking_status === 'WRONG_PARKING')
    const parked = space.vehicles.filter((vehicle) => vehicle.parking_status === 'PARKED')
    const matches = (parked.length ? parked : space.vehicles).map(matchStatus)
    const matched = matches.includes('MATCHED')
    const unmatched = matches.some((status) => status != null && Object.hasOwn(MATCH, status) && status !== 'MATCHED')
    space.status = ['확인 불가', 'gray']
    if (violation) space.status = ['주차 위반', 'red']
    else if (parked.length || occupied.has(space.id)) {
      space.status = ['점유', matched ? 'blue' : unmatched ? 'orange' : 'gray']
    } else if (available.has(space.id)) space.status = ['주차 가능', 'green']
  }
  return [...spaces.values()].sort((a, b) => a.id.localeCompare(b.id, 'ko', { numeric: true }))
}

