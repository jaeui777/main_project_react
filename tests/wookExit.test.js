import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WOOK_EXIT_API_BASE_PATH,
  WOOK_EXIT_INITIAL_MISMATCH_MESSAGE,
  WookExitApiError,
  createWookExitNdjsonDecoder,
  createWookExitSession,
  formatWookExitMetricItems,
  getLatestWookExitSession,
  getWookExitSession,
  getWookExitTimeline,
  normalizeWookExitInitialSeat,
  normalizeWookExitValidationDetails,
  parseWookExitEventLine,
  streamWookExitEvents,
  undoWookExitEvent,
} from '../src/api/wookExitApi.js'
import {
  buildWookExitSeatStates,
  buildWookExitTrackedVehicles,
  canUndoWookExitLog,
  computeLivePlaybackDecision,
  createWookExitStore,
  createWookExitTimeline,
  deriveWookExitStatus,
  renderWookExitOverlay,
} from '../src/stores/wookExitStore.js'

const encoder = new TextEncoder()

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function ndjsonResponse(events) {
  const payload = events.map((ev) => `${JSON.stringify(ev)}\n`).join('')
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
  })
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitUntil(predicate, { timeoutMs = 2000, stepMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) break
    await flush(stepMs)
  }
}

function memoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

function createMockCanvas() {
  const calls = []
  const ctx = {
    save() {},
    restore() {},
    setTransform(...args) { calls.push(['setTransform', args]) },
    clearRect(...args) { calls.push(['clearRect', args]) },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    setLineDash() {},
    fill() {},
    stroke() {},
    fillRect(...args) { calls.push(['fillRect', args]) },
    strokeRect(...args) { calls.push(['strokeRect', args]) },
    measureText(text) { return { width: String(text).length * 7 } },
    fillText(text, x, y) { calls.push(['fillText', text, x, y]) },
  }
  return {
    width: 0,
    height: 0,
    calls,
    getContext(type) {
      return type === '2d' ? ctx : null
    },
  }
}

/* ───────── 1. Spring API 계약 검증 ───────── */

test('API 계약: sessions(POST 202), latest(204/200), status(GET), events(NDJSON), timeline(GET), undo(POST)를 계약대로 호출한다', async () => {
  assert.equal(WOOK_EXIT_API_BASE_PATH, '/api/admin/wook-exit/v1')

  // POST /sessions (multipart: zoneId, file) -> 202 VALIDATING
  let createInit = null
  const created = await createWookExitSession(
    { zoneId: 15, file: new Blob(['exit-video'], { type: 'video/mp4' }) },
    {
      fetchImpl: async (url, init) => {
        assert.match(url, /\/api\/admin\/wook-exit\/v1\/sessions$/)
        createInit = init
        return jsonResponse({ session_id: 'exit-1', status: 'VALIDATING' }, 202)
      },
    },
  )
  assert.equal(created.sessionId, 'exit-1')
  assert.equal(created.status, 'VALIDATING')
  assert.equal(created.httpStatus, 202)
  assert.equal(createInit.credentials, 'include')
  assert.deepEqual([...createInit.body.keys()], ['zoneId', 'file'])

  // GET /sessions/latest?branchId=1 -> 204 returns null
  const latestEmpty = await getLatestWookExitSession(1, {
    fetchImpl: async (url, init) => {
      assert.match(url, /\/sessions\/latest\?branchId=1$/)
      assert.equal(init.credentials, 'include')
      return new Response(null, { status: 204 })
    },
  })
  assert.equal(latestEmpty, null)

  // GET /sessions/{id}
  const detail = await getWookExitSession('exit-1', {
    originOverride: '',
    fetchImpl: async (url) => {
      assert.match(url, /\/sessions\/exit-1$/)
      return jsonResponse({
        session_id: 'exit-1',
        status: 'COMPLETED',
        branch_id: 1,
        floor_id: 10,
        zone_id: 15,
        media_url: '/api/admin/wook-exit/v1/sessions/exit-1/media',
        timeline_url: '/api/admin/wook-exit/v1/sessions/exit-1/timeline',
        logs: [
          {
            event_id: 'ev-101',
            version: 1,
            analysis_vehicle_id: 'AV-1',
            track_id: '7',
            plate_number: '12가3456',
            origin_seat_id: 201,
            origin_seat_no: 'A-01',
            departed_video_time_ms: 4200,
            saved_at: '2026-12-25T21:10:00',
            record_status: 'EXITING',
            seat_status: 'EMPTY',
            exit_time: null,
            apply_status: 'SAVED',
            can_undo: true,
            undo_block_reason: null,
            vehicle_detection: 0.94,
            initial_seat_overlap: 0.86,
            current_seat_overlap: 0.0,
          },
        ],
      })
    },
  })
  assert.equal(detail.mediaUrl, '/api/admin/wook-exit/v1/sessions/exit-1/media')
  assert.equal(detail.timelineUrl, '/api/admin/wook-exit/v1/sessions/exit-1/timeline')
  assert.equal(detail.logs.length, 1)
  assert.equal(detail.logs[0].eventId, 'ev-101')
  assert.equal(detail.logs[0].canUndo, true)
  assert.equal(detail.logs[0].exitTime, null)

  // GET /sessions/{id}/events?after_seq=0 (NDJSON)
  const receivedEvents = []
  const streamRes = await streamWookExitEvents('exit-1', {
    afterSeq: 0,
    onEvent: (ev) => { receivedEvents.push(ev) },
    fetchImpl: async (url, init) => {
      assert.match(url, /\/sessions\/exit-1\/events\?after_seq=0$/)
      assert.equal(init.headers.Accept, 'application/x-ndjson')
      return ndjsonResponse([
        { session_id: 'exit-1', event_seq: 1, type: 'initial_validated', video_time_ms: 0, data: { valid: true } },
        { session_id: 'exit-1', event_seq: 2, type: 'complete', video_time_ms: 9000, data: {} },
      ])
    },
  })
  assert.equal(streamRes.terminalReceived, true)
  assert.equal(receivedEvents.length, 2)

  // UTF-8 분할 청크 NDJSON 디코더 검증
  const parsedLines = []
  const dec = createWookExitNdjsonDecoder((line) => parsedLines.push(parseWookExitEventLine(line)))
  const raw = encoder.encode(`${JSON.stringify({ session_id: 'exit-1', event_seq: 3, type: 'seat_departed', video_time_ms: 4200, data: { plate_number: '12가3456' } })}\r\n`)
  const cut = raw.indexOf(0xea) + 1
  dec.push(raw.slice(0, cut))
  dec.push(raw.slice(cut))
  dec.end()
  assert.equal(parsedLines.length, 1)
  assert.equal(parsedLines[0].event.data.plate_number, '12가3456')

  // GET /sessions/{id}/timeline
  const tl = await getWookExitTimeline('exit-1', {
    fetchImpl: async (url) => {
      assert.match(url, /\/sessions\/exit-1\/timeline$/)
      return jsonResponse({ session_id: 'exit-1', duration_ms: 10000, frames: [], events: [] })
    },
  })
  assert.equal(tl.session_id, 'exit-1')

  // POST /sessions/{id}/events/{eventId}/undo
  let undoBody = null
  const undone = await undoWookExitEvent(
    'exit-1',
    'ev-101',
    { requestId: 'uuid-undo-1', expectedVersion: 1 },
    {
      fetchImpl: async (url, init) => {
        assert.match(url, /\/sessions\/exit-1\/events\/ev-101\/undo$/)
        assert.equal(init.method, 'POST')
        undoBody = JSON.parse(init.body)
        return jsonResponse({
          event_id: 'ev-101',
          version: 2,
          apply_status: 'UNDONE',
          undone_at: '2026-12-25T21:15:00',
          seat_id: 201,
          seat_no: 'A-01',
          seat_status: 'OCCUPIED',
          record_status: 'PARKED',
          vehicle_id: 55,
          plate_number: '12가3456',
        })
      },
    },
  )
  assert.deepEqual(undoBody, { request_id: 'uuid-undo-1', expected_version: 1 })
  assert.equal(undone.applyStatus, 'UNDONE')
  assert.equal(undone.version, 2)
  assert.equal(undone.seatStatus, 'OCCUPIED')
  assert.equal(undone.recordStatus, 'PARKED')
})

/* ───────── 2. 초기 DB·영상 불일치 시 문구와 전체 중단 ───────── */

test('초기 검증 불일치: 정확히 "출차영상을 확인해주세요"와 서버의 주차면별 실제 사유를 보존하고 본 분석·DB 변경을 차단한다', async () => {
  let timelineRequested = false
  let occupancyChanged = false

  const store = createWookExitStore({
    createWookExitSession: async () => ({ sessionId: 'exit-bad', status: 'VALIDATING', httpStatus: 202 }),
    streamWookExitEvents: async (_sid, { onEvent }) => {
      onEvent({
        session_id: 'exit-bad',
        event_seq: 1,
        type: 'initial_validated',
        video_time_ms: 0,
        data: {
          valid: false,
          code: 'INITIAL_MISMATCH',
          message: 'A-01 점유 불일치, A-03 미등록 차량 감지',
          mismatches: [
            {
              seat_id: 101,
              seat_no: 'A-01',
              db_status: 'OCCUPIED',
              video_status: 'EMPTY',
              plate_number: '12가3456',
              record_id: 77,
              reason: 'DB에는 12가3456이 주차되어 있으나 첫 화면에서는 빈자리입니다.',
            },
            {
              seat_id: 103,
              seat_no: 'A-03',
              db_status: 'EMPTY',
              video_status: 'OCCUPIED',
              reason: 'DB는 빈자리이나 첫 화면에 차량이 감지되었습니다.',
            },
          ],
        },
      })
      return { terminalReceived: true, stoppedByConsumer: true }
    },
    getWookExitSession: async () => {
      throw new Error('초기 불일치 중단 후 추가 조회가 불필요합니다')
    },
    getWookExitTimeline: async () => {
      timelineRequested = true
      return { session_id: 'exit-bad', frames: [], events: [] }
    },
    onOccupancyChanged: () => { occupancyChanged = true },
    storage: memoryStorage(),
  })

  store.setSelection({ floorId: '10', zoneId: '15' })
  store.setVideoFile(new Blob(['wrong-video'], { type: 'video/mp4' }))
  await store.startAnalysis({ adminId: 1, branchId: 1 })
  await waitUntil(() => store.getSnapshot().phase === 'validation_failed')

  const snap = store.getSnapshot()
  assert.equal(snap.phase, 'validation_failed')
  assert.equal(snap.validationMismatch, true)
  assert.equal(snap.errorMessage, WOOK_EXIT_INITIAL_MISMATCH_MESSAGE)
  assert.equal(snap.errorMessage, '출차영상을 확인해주세요')
  assert.equal(snap.validationDetails?.summary, 'A-01 점유 불일치, A-03 미등록 차량 감지')
  assert.equal(snap.validationDetails?.mismatches.length, 2)
  assert.equal(snap.validationDetails?.mismatches[0].seatNo, 'A-01')
  assert.equal(snap.validationDetails?.mismatches[0].expectedPlate, '12가3456')
  assert.equal(snap.validationDetails?.mismatches[0].reason, 'DB에는 12가3456이 주차되어 있으나 첫 화면에서는 빈자리입니다.')
  assert.equal(snap.session?.mediaUrl, null)
  assert.equal(snap.logs.length, 0)
  assert.equal(store.getTimeline('exit-bad'), null)
  assert.equal(timelineRequested, false)
  assert.equal(occupancyChanged, false)

  const statusInfo = deriveWookExitStatus(snap)
  assert.equal(statusInfo.detail, '출차영상을 확인해주세요')
  assert.equal(statusInfo.validationStatus, 'mismatch')
  assert.equal(statusInfo.validationLabel, '첫 화면 불일치')

  // 첫 화면 검증 중 / 일치 / 추적 중 상태 구분 확인
  assert.equal(deriveWookExitStatus({ phase: 'validating' }).validationLabel, '첫 화면 검증 중')
  const trackingStatus = deriveWookExitStatus({
    phase: 'analyzing',
    session: { initialSnapshot: { valid: true, vehicles: [{ trackId: '3', plateNumber: '12가3456' }] } },
  })
  assert.equal(trackingStatus.validationStatus, 'matched')
  assert.equal(trackingStatus.validationLabel, '첫 화면 일치 (1대 연결)')
  assert.equal(trackingStatus.trackingStatus, 'tracking')
  assert.equal(trackingStatus.trackingLabel, '추적 중')

  // UNKNOWN을 EMPTY로 임의 치환하지 않음
  assert.equal(normalizeWookExitInitialSeat({ seat_id: 9, seat_no: 'A-09', occupancy_status: 'UNKNOWN' }).occupancyStatus, 'UNKNOWN')
  assert.equal(normalizeWookExitInitialSeat({ seat_id: 10, seat_no: 'A-10' }).occupancyStatus, 'UNKNOWN')
  assert.equal(normalizeWookExitValidationDetails({ mismatches: [{ seat_no: 'B-02', reason: '차량 없음' }] }).mismatches[0].seatNo, 'B-02')
})

/* ───────── 3. 초기 주차됨·번호판 표시, 이탈 감지 vs 저장 완료 vs 저장 실패, 관리자 사용금지 구분 ───────── */

test('점유 상태와 저장 결과: 완전 이탈 전 빈자리 미표시, seat_departed(저장 중)와 seat_state_saved(사용 가능) 및 저장 실패·사용금지를 정확히 구분한다', () => {
  const initialSnapshot = {
    valid: true,
    seats: [
      { seatId: '101', seatNo: 'A-01', active: true, occupancyStatus: 'OCCUPIED', plateNumber: '12가3456', vehicleId: '1' },
      { seatId: '102', seatNo: 'A-02', active: true, occupancyStatus: 'OCCUPIED', plateNumber: '34나5678', vehicleId: '2' },
      { seatId: '103', seatNo: 'A-03', active: true, occupancyStatus: 'OCCUPIED', plateNumber: '56다7890', vehicleId: '3' },
      { seatId: '104', seatNo: 'A-04', active: false, occupancyStatus: 'EMPTY', plateNumber: null, vehicleId: null },
    ],
    vehicles: [
      { analysisVehicleId: 'AV-1', trackId: '1', vehicleId: '1', plateNumber: '12가3456', originSeatId: '101', originSeatNo: 'A-01' },
      { analysisVehicleId: 'AV-2', trackId: '2', vehicleId: '2', plateNumber: '34나5678', originSeatId: '102', originSeatNo: 'A-02' },
      { analysisVehicleId: 'AV-3', trackId: '3', vehicleId: '3', plateNumber: '56다7890', originSeatId: '103', originSeatNo: 'A-03' },
    ],
  }

  // 1) seat_departed만 받은 상태(SAVING) -> DB 빈자리로 확정하지 않음
  // 2) seat_state_saved 받은 상태(SAVED) -> 즉시 EMPTY(사용 가능), EXITING
  // 3) seat_state_save_failed 받은 상태(FAILED) -> DB 빈자리 확정 금지, 원인 표시
  // 4) active=false + EMPTY -> '물리적 빈자리 · 사용금지' (사용 가능과 혼동 금지)
  const seats = buildWookExitSeatStates({
    initialSnapshot,
    zoneSeats: initialSnapshot.seats.map((seat) => ({ ...seat,
      recordId: seat.seatId === '101' ? 'r1' : seat.seatId === '103' ? 'r3' : null,
      occupancyStatus: seat.seatId === '102' ? 'EMPTY' : seat.occupancyStatus,
    })),
    logs: [
      { originSeatId: '101', recordId: 'r1', originSeatNo: 'A-01', plateNumber: '12가3456', applyStatus: 'SAVING' },
      { originSeatId: '102', originSeatNo: 'A-02', plateNumber: '34나5678', applyStatus: 'SAVED', savedAt: '2026-12-25T21:05:00' },
      { originSeatId: '103', recordId: 'r3', originSeatNo: 'A-03', plateNumber: '56다7890', applyStatus: 'FAILED', failureReason: 'DB 낙관적 락 충돌' },
    ],
  })

  const s101 = seats.find((s) => s.seatId === '101')
  const s102 = seats.find((s) => s.seatId === '102')
  const s103 = seats.find((s) => s.seatId === '103')
  const s104 = seats.find((s) => s.seatId === '104')

  assert.equal(s101.dbOccupancyStatus, 'OCCUPIED')
  assert.equal(s101.departurePending, true)
  assert.equal(s101.displayLabel, '이탈 감지 · 저장 중')

  assert.equal(s102.dbOccupancyStatus, 'EMPTY')
  assert.equal(s102.displayLabel, '사용 가능')
  assert.equal(s102.lastDepartedPlate, '34나5678')
  assert.equal(s102.recordStatus, null) // Current EMPTY seat has no active parked record; history stays in logs.

  assert.equal(s103.dbOccupancyStatus, 'OCCUPIED')
  assert.equal(s103.saveFailed, true)
  assert.equal(s103.displayLabel, '점유됨 · 저장 실패')
  assert.equal(s103.failureReason, 'DB 낙관적 락 충돌')

  assert.equal(s104.isAdminDisabled, true)
  assert.equal(s104.dbOccupancyStatus, 'EMPTY')
  assert.equal(s104.displayLabel, '물리적 빈자리 · 사용금지')
})

/* ───────── 4. 실시간 영상·박스 동기화, 미래 장면 차단, 비파괴/불변 타임라인 & Canvas 오버레이 ───────── */

test('실시간 동기화·타임라인·Canvas: 초기 주차됨 표시, 분석 선단 초과 차단, 되감기 복원, 빈 구간 임의 박스 금지, DPR/contain 좌표 매핑을 검증한다', () => {
  // 1) 실시간 재생 동기화 판단: 미래 장면 차단 & CPU 지연 시 배속 조절/일시정지
  const waitingEmpty = computeLivePlaybackDecision({
    isLiveAnalyzing: true,
    currentTimeMs: 0,
    analyzedUntilMs: 0,
    frameCount: 0,
    userPaused: false,
    waitingForAnalysis: false,
  })
  assert.equal(waitingEmpty.shouldPause, true)
  assert.equal(waitingEmpty.waitingForAnalysis, true)

  const beyondFrontier = computeLivePlaybackDecision({
    isLiveAnalyzing: true,
    currentTimeMs: 3200,
    analyzedUntilMs: 3000,
    frameCount: 10,
    userPaused: false,
    waitingForAnalysis: false,
  })
  assert.equal(beyondFrontier.shouldPause, true)
  assert.equal(beyondFrontier.clampToMs, 3000)

  const tightLead = computeLivePlaybackDecision({
    isLiveAnalyzing: true,
    currentTimeMs: 2600,
    analyzedUntilMs: 3000,
    frameCount: 10,
    userPaused: false,
    waitingForAnalysis: false,
  })
  assert.equal(tightLead.shouldPause, false)
  assert.equal(tightLead.playbackRate, 0.5)

  const resumeReady = computeLivePlaybackDecision({
    isLiveAnalyzing: true,
    currentTimeMs: 2500,
    analyzedUntilMs: 3100,
    frameCount: 10,
    userPaused: false,
    waitingForAnalysis: true,
  })
  assert.equal(resumeReady.shouldResume, true)
  assert.equal(resumeReady.waitingForAnalysis, false)

  // 2) 비파괴 타임라인: 초기 주차됨 -> 이탈 감지 -> 저장 완료 -> 되감기 시 미래 판정 제거
  const tl = createWookExitTimeline({
    session_id: 'exit-tl',
    finalized: false,
    initial_snapshot: {
      layout: {
        source_width: 1920,
        source_height: 1080,
        seats: [
          { seat_id: 101, seat_no: 'A-01', polygon: [[0.1, 0.2], [0.3, 0.2], [0.3, 0.5], [0.1, 0.5]] },
        ],
      },
      seats: [{ seat_id: 101, seat_no: 'A-01', active: true, occupancy_status: 'OCCUPIED', plate_number: '12가3456' }],
      vehicles: [
        {
          analysis_vehicle_id: 'AV-1',
          track_id: '3',
          vehicle_id: '9',
          plate_number: '12가3456',
          origin_seat_id: '101',
          origin_seat_no: 'A-01',
          initial_seat_overlap: 0.88,
          vehicle_detection: 0.93,
        },
      ],
    },
  })

  tl.appendFrame({
    frame_index: 0,
    pts_ms: 0,
    tracks: [{ track_id: '3', analysis_vehicle_id: 'AV-1', bbox: [0.1, 0.2, 0.3, 0.5], current_seat_overlap: 0.88, vehicle_detection: 0.93 }],
  })
  tl.appendFrame({
    frame_index: 60,
    pts_ms: 2000,
    tracks: [{ track_id: '3', analysis_vehicle_id: 'AV-1', bbox: [0.22, 0.25, 0.42, 0.55], current_seat_overlap: 0.35, vehicle_detection: 0.91 }],
  })
  tl.appendFrame({
    frame_index: 150,
    pts_ms: 5000,
    tracks: [{ track_id: '3', analysis_vehicle_id: 'AV-1', bbox: [0.55, 0.3, 0.75, 0.6], current_seat_overlap: 0.0, vehicle_detection: 0.95 }],
  })
  tl.appendEvent({ event_seq: 10, type: 'seat_departed', video_time_ms: 4800, data: { analysis_vehicle_id: 'AV-1', seat_id: 101 } })
  tl.appendEvent({ event_seq: 11, type: 'seat_state_saved', video_time_ms: 5000, data: { analysis_vehicle_id: 'AV-1', seat_id: 101, saved_at: '2026-12-25T21:05:00' } })

  // t=0: 초기 검증 직후 이미 주차됨 + DB 번호판 표시
  const q0 = tl.queryAt(0)
  assert.equal(q0.tracks.length, 1)
  assert.equal(q0.tracks[0].visualStatus, 'PARKED')
  assert.equal(q0.tracks[0].plateNumber, '12가3456')
  assert.equal(q0.tracks[0].statusLabel, '주차됨')
  assert.equal(q0.seatStates.get('101').dbStatusAtTime, 'OCCUPIED')

  // t=2000: 조금 움직였지만 완전 이탈 이전 -> 여전히 주차됨, DB OCCUPIED 유지
  const q2000 = tl.queryAt(2000)
  assert.equal(q2000.tracks[0].visualStatus, 'PARKED')
  assert.equal(q2000.tracks[0].metrics.current_seat_overlap, 0.35)
  assert.equal(q2000.seatStates.get('101').dbStatusAtTime, 'OCCUPIED')

  // t=3500: 마지막 프레임(2000ms)으로부터 1500ms 초과 -> 빈 구간에 임의 박스를 생성하지 않음
  const qGap = tl.queryAt(3500)
  assert.equal(qGap.tracks.length, 0)

  // t=4800: seat_departed 수신 시점 -> 이탈 감지·저장 중, 아직 DB OCCUPIED
  const q4800 = tl.queryAt(4800)
  assert.equal(q4800.seatStates.get('101').dbStatusAtTime, 'OCCUPIED')
  assert.equal(q4800.seatStates.get('101').departurePending, true)

  // t=5000: seat_state_saved 시점 -> 출차 중, DB EMPTY
  const q5000 = tl.queryAt(5000)
  assert.equal(q5000.tracks[0].visualStatus, 'EXITING')
  assert.equal(q5000.seatStates.get('101').dbStatusAtTime, 'EMPTY')

  // 다시 t=2000으로 되감기: 과거 프레임 유지 & 미래 판정 제거
  const qRewind = tl.queryAt(2000)
  assert.equal(qRewind.tracks.length, 1)
  assert.equal(qRewind.tracks[0].visualStatus, 'PARKED')
  assert.equal(qRewind.seatStates.get('101').dbStatusAtTime, 'OCCUPIED')

  // 3) Canvas 렌더링: DPR=2 & 16:9 영상의 4:3 컨테이너(상하 레터박스) 정확 매핑 확인
  const canvas = createMockCanvas()
  const rect = renderWookExitOverlay({
    canvas,
    containerWidth: 800,
    containerHeight: 600,
    mediaWidth: 1920,
    mediaHeight: 1080,
    devicePixelRatio: 2,
    renderState: q0,
  })
  assert.equal(canvas.width, 1600)
  assert.equal(canvas.height, 1200)
  assert.deepEqual(rect, { x: 0, y: 75, width: 800, height: 450 })
  assert.ok(canvas.calls.some(([fn, text]) => fn === 'fillText' && String(text).includes('추적 #3') && String(text).includes('12가3456')))

  // 4) 추적 차량 연결 목록: 추적 ID와 DB 차량번호·vehicleId·recordId·주차면을 분리 표시 (차량번호를 추적 ID로 사용하지 않음)
  const tracked = buildWookExitTrackedVehicles({
    initialSnapshot: {
      vehicles: [
        { analysisVehicleId: 'AV-1', trackId: '3', vehicleId: '9', recordId: '501', plateNumber: '12가3456', originSeatId: '101', originSeatNo: 'A-01' },
        { analysisVehicleId: 'AV-2', trackId: null, vehicleId: '10', recordId: '502', plateNumber: '34나5678', originSeatId: '102', originSeatNo: 'A-02' },
      ],
    },
    logs: [],
    phase: 'analyzing',
  })
  assert.equal(tracked[0].trackId, '3')
  assert.equal(tracked[0].plateNumber, '12가3456')
  assert.equal(tracked[0].vehicleId, '9')
  assert.equal(tracked[0].recordId, '501')
  assert.equal(tracked[1].trackId, null)
  assert.notEqual(tracked[1].trackId, tracked[1].plateNumber)
})

/* ───────── 5. 스토어 수명주기: 실시간 수신 -> 완료 -> 복귀 -> 분석 종료 전/후 되돌리기 -> 409 충돌 & 타임라인 보존 ───────── */

test('스토어: 실시간 이벤트 수신, 분석 중 되돌리기 차단, 완료 후 단일 로그 되돌리기·중복 클릭 방지·원본 분석 유지·복귀 복원을 검증한다', async () => {
  const storage = memoryStorage()
  const undoGate = deferred()
  let undoCalls = 0
  let getSessionCalls = 0
  let timelineCalls = 0
  let occupancyEvents = []

  const completedSession = {
    sessionId: 'exit-live-1',
    status: 'COMPLETED',
    branchId: '1',
    floorId: '10',
    zoneId: '15',
    mediaUrl: '/api/admin/wook-exit/v1/sessions/exit-live-1/media',
    timelineUrl: '/api/admin/wook-exit/v1/sessions/exit-live-1/timeline',
    initialSnapshot: {
      valid: true,
      layout: null,
      seats: [
        { seatId: '101', seatNo: 'A-01', active: true, occupancyStatus: 'OCCUPIED', plateNumber: '12가3456', vehicleId: '1' },
        { seatId: '102', seatNo: 'A-02', active: true, occupancyStatus: 'OCCUPIED', plateNumber: '34나5678', vehicleId: '2' },
      ],
      vehicles: [
        { analysisVehicleId: 'AV-1', trackId: '1', vehicleId: '1', plateNumber: '12가3456', originSeatId: '101', originSeatNo: 'A-01' },
        { analysisVehicleId: 'AV-2', trackId: '2', vehicleId: '2', plateNumber: '34나5678', originSeatId: '102', originSeatNo: 'A-02' },
      ],
    },
    durationMs: 10000,
    processedFrames: 300,
    totalFrames: 300,
    processedUntilMs: 10000,
    progress: 100,
    message: null,
    lastEventSeq: 6,
    logs: [
      {
        rowKey: 'ev:ev-1',
        eventId: 'ev-1',
        version: 1,
        analysisVehicleId: 'AV-1',
        trackId: '1',
        vehicleId: '1',
        recordId: '501',
        plateNumber: '12가3456',
        originSeatId: '101',
        originSeatNo: 'A-01',
        departedVideoTimeMs: 4000,
        savedAt: '2026-12-25T21:10:00',
        undoneAt: null,
        recordStatus: 'EXITING',
        seatStatus: 'EMPTY',
        exitTime: null,
        applyStatus: 'SAVED',
        failureReason: null,
        canUndo: true,
        undoBlockReason: null,
        metrics: { vehicle_detection: 0.94, initial_seat_overlap: 0.87, current_seat_overlap: 0.0 },
        disappeared: false,
      },
      {
        rowKey: 'ev:ev-2',
        eventId: 'ev-2',
        version: 1,
        analysisVehicleId: 'AV-2',
        trackId: '2',
        vehicleId: '2',
        recordId: '502',
        plateNumber: '34나5678',
        originSeatId: '102',
        originSeatNo: 'A-02',
        departedVideoTimeMs: 7000,
        savedAt: '2026-12-25T21:10:03',
        undoneAt: null,
        recordStatus: 'EXITING',
        seatStatus: 'EMPTY',
        exitTime: null,
        applyStatus: 'SAVED',
        failureReason: null,
        canUndo: false,
        undoBlockReason: '다른 차량이 이미 해당 면에 입차했습니다.',
        metrics: { vehicle_detection: 0.9, initial_seat_overlap: 0.85, current_seat_overlap: 0.0 },
        disappeared: false,
      },
    ],
    error: null,
    validationMismatch: false,
  }

  const streamRelease = deferred()

  const store = createWookExitStore({
    createWookExitSession: async () => ({ sessionId: 'exit-live-1', status: 'VALIDATING', httpStatus: 202 }),
    streamWookExitEvents: async (_sid, { onEvent }) => {
      onEvent({
        session_id: 'exit-live-1',
        event_seq: 1,
        type: 'initial_validated',
        video_time_ms: 0,
        data: {
          valid: true,
          initial_snapshot: {
            seats: [
              { seat_id: 101, seat_no: 'A-01', active: true, occupancy_status: 'OCCUPIED', plate_number: '12가3456' },
            ],
            vehicles: [
              { analysis_vehicle_id: 'AV-1', track_id: '1', vehicle_id: 1, plate_number: '12가3456', origin_seat_id: 101, origin_seat_no: 'A-01' },
            ],
          },
        },
      })
      onEvent({
        session_id: 'exit-live-1',
        event_seq: 2,
        type: 'tracking_frame',
        video_time_ms: 4000,
        data: { pts_ms: 4000, tracks: [{ track_id: '1', analysis_vehicle_id: 'AV-1', bbox: [0.4, 0.3, 0.6, 0.6] }] },
      })
      onEvent({
        session_id: 'exit-live-1',
        event_seq: 3,
        type: 'seat_departed',
        video_time_ms: 4000,
        data: { event_id: 'ev-1', analysis_vehicle_id: 'AV-1', track_id: '1', plate_number: '12가3456', seat_id: 101, seat_no: 'A-01' },
      })
      onEvent({
        session_id: 'exit-live-1',
        event_seq: 4,
        type: 'seat_state_saved',
        video_time_ms: 4200,
        data: {
          event_id: 'ev-1',
          version: 1,
          analysis_vehicle_id: 'AV-1',
          plate_number: '12가3456',
          seat_id: 101,
          seat_no: 'A-01',
          saved_at: '2026-12-25T21:10:00',
          can_undo: true,
        },
      })
      await streamRelease.promise
      onEvent({ session_id: 'exit-live-1', event_seq: 6, type: 'complete', video_time_ms: 10000, data: {} })
      return { terminalReceived: true, stoppedByConsumer: true }
    },
    getWookExitSession: async () => {
      getSessionCalls += 1
      return completedSession
    },
    getLatestWookExitSession: async () => completedSession,
    getWookExitTimeline: async () => {
      timelineCalls += 1
      return {
        session_id: 'exit-live-1',
        duration_ms: 10000,
        frames: [
          { frame_index: 0, pts_ms: 0, tracks: [{ track_id: '1', analysis_vehicle_id: 'AV-1', bbox: [0.1, 0.2, 0.3, 0.5] }] },
          { frame_index: 120, pts_ms: 4200, tracks: [{ track_id: '1', analysis_vehicle_id: 'AV-1', bbox: [0.5, 0.3, 0.7, 0.6] }] },
        ],
        events: [
          { event_seq: 3, type: 'seat_departed', video_time_ms: 4000, data: { analysis_vehicle_id: 'AV-1', seat_id: 101 } },
          { event_seq: 4, type: 'seat_state_saved', video_time_ms: 4200, data: { analysis_vehicle_id: 'AV-1', seat_id: 101 } },
        ],
      }
    },
    undoWookExitEvent: async () => {
      undoCalls += 1
      return undoGate.promise
    },
    onOccupancyChanged: (ev) => { occupancyEvents.push(ev) },
    storage,
  })

  // 1) 분석 시작 -> 실시간 ANALYZING 진입 & seat_state_saved 즉시 반영
  store.setSelection({ floorId: '10', zoneId: '15' })
  store.setVideoFile(new Blob(['exit'], { type: 'video/mp4' }))
  await store.startAnalysis({ adminId: 7, branchId: 1 })
  await waitUntil(() => store.getSnapshot().logs.some((l) => l.applyStatus === 'SAVED'))

  assert.equal(store.getSnapshot().phase, 'analyzing')
  assert.equal(store.getSnapshot().analyzedUntilMs, 4000)

  // 2) 분석 종료 전에는 can_undo=true여도 되돌리기 차단!
  const beforeEndCheck = canUndoWookExitLog(store.getSnapshot().logs[0], store.getSnapshot().session.status)
  assert.equal(beforeEndCheck.allowed, false)
  await store.undoLog('ev-1')
  assert.equal(undoCalls, 0)

  // 3) 분석 완료 -> 불변 timeline 로드 & 재생 위치 저장/복원 검증
  streamRelease.resolve()
  await waitUntil(() => store.getSnapshot().phase === 'ready' && store.getSnapshot().timelineFinalized)
  assert.equal(getSessionCalls, 1)
  assert.equal(timelineCalls, 1)

  // 재생/되감기 중 DB API 재호출 없음
  const tl = store.getTimeline('exit-live-1')
  assert.equal(tl.finalized, true)
  assert.equal(tl.queryAt(4200).tracks[0].visualStatus, 'EXITING')
  assert.equal(tl.queryAt(0).tracks[0].visualStatus, 'PARKED')
  assert.equal(undoCalls, 0)

  // 4) 완료 후 server can_undo=false 로그(ev-2)는 차단 사유 유지
  const blockedCheck = canUndoWookExitLog(store.getSnapshot().logs[1], 'COMPLETED')
  assert.equal(blockedCheck.allowed, false)
  assert.equal(blockedCheck.reason, '다른 차량이 이미 해당 면에 입차했습니다.')
  await store.undoLog('ev-2')
  assert.equal(undoCalls, 0)

  // 5) 완료 후 ev-1 되돌리기 중복 클릭 차단 -> 1회만 요청, 단일 차량만 복원, 원본 로그·분석 타임라인 유지
  const p1 = store.undoLog('ev-1')
  const p2 = store.undoLog('ev-1')
  assert.equal(undoCalls, 1)

  undoGate.resolve({
    eventId: 'ev-1',
    version: 2,
    applyStatus: 'UNDONE',
    undoneAt: '2026-12-25T21:20:00',
    seatId: '101',
    seatNo: 'A-01',
    seatStatus: 'OCCUPIED',
    recordStatus: 'PARKED',
    vehicleId: '1',
    plateNumber: '12가3456',
  })
  await Promise.all([p1, p2])

  const afterUndoLogs = store.getSnapshot().logs
  assert.equal(afterUndoLogs.length, 2) // 원본 로그 삭제 안 함
  assert.equal(afterUndoLogs[0].applyStatus, 'UNDONE')
  assert.equal(afterUndoLogs[0].recordStatus, 'PARKED')
  assert.equal(afterUndoLogs[0].seatStatus, 'OCCUPIED')
  assert.equal(afterUndoLogs[1].applyStatus, 'SAVED') // 다른 차량 로그 영향 없음

  // 주차면 상태: 101만 OCCUPIED 복원, 102는 여전히 EMPTY
  const seatStates = buildWookExitSeatStates({
    zoneSeats: [{ seatId: '101', occupancyStatus: 'OCCUPIED' }, { seatId: '102', occupancyStatus: 'EMPTY' }],
    initialSnapshot: store.getSnapshot().session.initialSnapshot,
    logs: afterUndoLogs,
  })
  assert.equal(seatStates.find((s) => s.seatId === '101').dbOccupancyStatus, 'OCCUPIED')
  assert.equal(seatStates.find((s) => s.seatId === '102').dbOccupancyStatus, 'EMPTY')

  // 되돌리기 후에도 원래 불변 분석 타임라인은 그대로 EXITING 유지!
  assert.equal(tl.queryAt(4200).tracks[0].visualStatus, 'EXITING')
  assert.ok(occupancyEvents.some((e) => e.type === 'seat_undo_saved'))

  // 6) 페이지 이동 후 복귀: 재생 위치 보존 & 다른 계정/지점 전환 시 격리
  store.recordPlaybackState('exit-live-1', { timeMs: 4200, paused: true, ended: false })
  assert.equal(store.getPlaybackState('exit-live-1').timeMs, 4200)

  store.setScope(99, 2)
  assert.equal(store.getSnapshot().session, null)
  assert.equal(store.getSnapshot().logs.length, 0)
  assert.equal(store.getPlaybackState('exit-live-1').timeMs, 0)
})

test('되돌리기 오류·취소 종료 및 409 충돌: 서버 can_undo 판정과 충돌 시 차단 사유·재동기화를 준수한다', async () => {
  // FAILED/CANCELED 종료 시에도 서버 can_undo=true만 허용, false/null은 차단
  assert.equal(
    canUndoWookExitLog({ eventId: 'e1', version: 1, applyStatus: 'SAVED', canUndo: false, undoBlockReason: '정리 작업 미완료' }, 'FAILED').allowed,
    false,
  )
  assert.equal(
    canUndoWookExitLog({ eventId: 'e1', version: 1, applyStatus: 'SAVED', canUndo: null }, 'CANCELED').allowed,
    false,
  )
  assert.equal(
    canUndoWookExitLog({ eventId: 'e1', version: 1, applyStatus: 'SAVED', canUndo: true }, 'CANCELED').allowed,
    true,
  )

  // 409 충돌 시 서버 차단 사유 표시 + 최신 세션 재동기화
  let refreshed = false
  const store = createWookExitStore({
    getLatestWookExitSession: async () => ({
      sessionId: 'exit-409',
      status: 'COMPLETED',
      branchId: '1',
      floorId: '10',
      zoneId: '15',
      mediaUrl: '/api/admin/wook-exit/v1/sessions/exit-409/media',
      timelineUrl: '/api/admin/wook-exit/v1/sessions/exit-409/timeline',
      initialSnapshot: null,
      durationMs: 5000,
      logs: [
        {
          rowKey: 'ev:e9',
          eventId: 'e9',
          version: 1,
          plateNumber: '99하9999',
          originSeatId: '101',
          originSeatNo: 'A-01',
          applyStatus: 'SAVED',
          canUndo: true,
          undoBlockReason: null,
          metrics: null,
          departedVideoTimeMs: 2000,
          savedAt: '2026-12-25T21:00:00',
          undoneAt: null,
          recordStatus: 'EXITING',
          seatStatus: 'EMPTY',
          exitTime: null,
          failureReason: null,
          disappeared: false,
        },
      ],
      error: null,
      validationMismatch: false,
      lastEventSeq: 3,
    }),
    getWookExitTimeline: async () => ({ session_id: 'exit-409', duration_ms: 5000, frames: [], events: [] }),
    undoWookExitEvent: async () => {
      throw new WookExitApiError('이미 정산 완료된 기록이라 되돌릴 수 없습니다.', { status: 409, code: 'CONFLICT' })
    },
    getWookExitSession: async () => {
      refreshed = true
      return {
        sessionId: 'exit-409',
        status: 'COMPLETED',
        branchId: '1',
        floorId: '10',
        zoneId: '15',
        mediaUrl: '/api/admin/wook-exit/v1/sessions/exit-409/media',
        timelineUrl: '/api/admin/wook-exit/v1/sessions/exit-409/timeline',
        initialSnapshot: null,
        durationMs: 5000,
        logs: [
          {
            rowKey: 'ev:e9',
            eventId: 'e9',
            version: 2,
            plateNumber: '99하9999',
            originSeatId: '101',
            originSeatNo: 'A-01',
            applyStatus: 'SAVED',
            canUndo: false,
            undoBlockReason: '이미 정산 완료된 기록입니다.',
            metrics: null,
            departedVideoTimeMs: 2000,
            savedAt: '2026-12-25T21:00:00',
            undoneAt: null,
            recordStatus: 'EXITING',
            seatStatus: 'EMPTY',
            exitTime: null,
            failureReason: null,
            disappeared: false,
          },
        ],
        error: null,
        validationMismatch: false,
        lastEventSeq: 3,
      }
    },
    storage: memoryStorage(),
  })

  await store.syncWithServer({ adminId: 1, branchId: 1 })
  await store.undoLog('e9')
  assert.equal(refreshed, true)
  assert.equal(store.getSnapshot().undoStateByEventId.e9.error, '이미 정산 완료된 기록이라 되돌릴 수 없습니다.')
  assert.equal(store.getSnapshot().logs[0].canUndo, false)
  assert.equal(store.getSnapshot().logs[0].undoBlockReason, '이미 정산 완료된 기록입니다.')
})

/* ───────── 6. 신뢰도·겹침률 포맷 & SSR 렌더링 · 사이드바 회귀 검증 ───────── */

test('화면 렌더링: 출차하기 페이지, 불일치 문구, 실시간/완료 플레이어, 주차면·로그·신뢰도 표, 사이드바 메뉴 연결을 검증한다', async () => {
  // 제공된 지표만 표시, 누락 값은 생략, 정확도/확률 표현 미사용
  const items = formatWookExitMetricItems({
    vehicle_detection: 0.935,
    initial_seat_overlap: 0.88,
    current_seat_overlap: null,
  })
  assert.deepEqual(items.map((i) => [i.label, i.text]), [
    ['차량 탐지 신뢰도', '93.5%'],
    ['초기 차량·면 연결 겹침률', '88%'],
  ])

  const [{ createServer }, React, { renderToStaticMarkup }, { MemoryRouter }] = await Promise.all([
    import('vite'),
    import('react'),
    import('react-dom/server'),
    import('react-router-dom'),
  ])
  const server = await createServer({
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })

  try {
    const [
      {
        default: WookExitPage,
        WookExitSeatGrid,
        WookExitLogTable,
        WookExitValidationMismatchPanel,
        WookExitTrackedVehiclesPanel,
      },
      { default: WookExitVideoPlayer },
      { default: Sidebar },
    ] = await Promise.all([
      server.ssrLoadModule('/src/pages/WookExitPage.jsx'),
      server.ssrLoadModule('/src/pages/WookExitVideoPlayer.jsx'),
      server.ssrLoadModule('/src/components/layout/Sidebar.jsx'),
    ])

    // 1) 출차하기 메인 페이지 기본 렌더링 (불필요한 번호판 영상/OCR 입력 없음)
    const pageHtml = renderToStaticMarkup(React.createElement(WookExitPage))
    assert.match(pageHtml, /출차하기/)
    assert.match(pageHtml, /출차 영상 \(1개\)/)
    assert.match(pageHtml, /현재 DB 주차면 점유 상태/)
    assert.match(pageHtml, /추적 차량 · DB 연결 현황/)
    assert.match(pageHtml, /차량별 출차 처리 로그/)
    assert.doesNotMatch(pageHtml, /번호판 영상/)

    // 2) 초기 불일치 플레이어 및 상세 사유 표: '출차영상을 확인해주세요' + 서버 주차면별 실제 사유 표시, <video> 미노출
    const sampleMismatchDetails = {
      code: 'INITIAL_MISMATCH',
      summary: 'A-01 면의 DB 점유와 영상 감지 결과가 다릅니다.',
      mismatches: [
        {
          seatId: '101',
          seatNo: 'A-01',
          dbStatus: 'OCCUPIED',
          videoStatus: 'EMPTY',
          expectedPlate: '12가3456',
          recordId: '77',
          reason: 'DB 점유 차량(12가3456)이 첫 화면에 없습니다.',
        },
      ],
    }
    const mismatchHtml = renderToStaticMarkup(React.createElement(WookExitVideoPlayer, {
      sessionId: 's-bad',
      mediaUrl: null,
      phase: 'validation_failed',
      statusInfo: deriveWookExitStatus({ phase: 'validation_failed', validationMismatch: true }),
      validationDetails: sampleMismatchDetails,
      timeline: null,
    }))
    assert.match(mismatchHtml, /출차영상을 확인해주세요/)
    assert.match(mismatchHtml, /첫 화면 불일치/)
    assert.match(mismatchHtml, /DB 점유 차량\(12가3456\)이 첫 화면에 없습니다/)
    assert.doesNotMatch(mismatchHtml, /<video/i)

    const mismatchPanelHtml = renderToStaticMarkup(React.createElement(WookExitValidationMismatchPanel, {
      validationDetails: sampleMismatchDetails,
    }))
    assert.match(mismatchPanelHtml, /A-01/)
    assert.match(mismatchPanelHtml, /점유됨 \(OCCUPIED\)/)
    assert.match(mismatchPanelHtml, /빈자리 \(EMPTY\)/)
    assert.match(mismatchPanelHtml, /DB 점유 차량\(12가3456\)이 첫 화면에 없습니다/)

    // 2-1) 추적 차량 DB 연결 표: 추적 ID와 DB 차량번호·vehicleId·recordId·주차면 구분 표시
    const trackedHtml = renderToStaticMarkup(React.createElement(WookExitTrackedVehiclesPanel, {
      vehicles: buildWookExitTrackedVehicles({
        initialSnapshot: {
          vehicles: [
            { analysisVehicleId: 'AV-1', trackId: '3', vehicleId: '9', recordId: '501', plateNumber: '12가3456', originSeatId: '101', originSeatNo: 'A-01' },
          ],
        },
        phase: 'analyzing',
      }),
    }))
    assert.match(trackedHtml, /추적 #3/)
    assert.match(trackedHtml, /12가3456/)
    assert.match(trackedHtml, /vehicleId: 9/)
    assert.match(trackedHtml, /recordId: 501/)
    assert.match(trackedHtml, /A-01/)

    // 3) 분석 중(analyzing) 플레이어: 완료 전에도 <video> + <canvas> 실시간 표시
    const liveTl = createWookExitTimeline({ session_id: 's-live', duration_ms: 12000, finalized: false })
    const liveHtml = renderToStaticMarkup(React.createElement(WookExitVideoPlayer, {
      sessionId: 's-live',
      mediaUrl: '/api/admin/wook-exit/v1/sessions/s-live/media',
      phase: 'analyzing',
      durationMs: 12000,
      analyzedUntilMs: 4500,
      statusInfo: deriveWookExitStatus({ phase: 'analyzing' }),
      timeline: liveTl,
    }))
    assert.match(liveHtml, /<video[^>]*src="\/api\/admin\/wook-exit\/v1\/sessions\/s-live\/media"/)
    assert.match(liveHtml, /<canvas/)
    assert.match(liveHtml, /분석됨 00:04\.5/)
    assert.match(liveHtml, /-5초/)
    assert.match(liveHtml, /\+5초/)

    // 4) 주차면별 점유 상태: 사용 가능 / 점유 미확인(UNKNOWN) / 관리자 사용금지(읽기 전용) 구분
    const seatsHtml = renderToStaticMarkup(React.createElement(WookExitSeatGrid, {
      seats: buildWookExitSeatStates({
          zoneSeats: [
            { seatId: '1', seatNo: 'A-01', active: true, occupancyStatus: 'EMPTY', plateNumber: null },
            { seatId: '2', seatNo: 'A-02', active: false, occupancyStatus: 'EMPTY', plateNumber: null },
            { seatId: '3', seatNo: 'A-03', active: true, occupancyStatus: 'UNKNOWN', plateNumber: null },
          ],
        logs: [{ originSeatId: '1', originSeatNo: 'A-01', plateNumber: '12가3456', applyStatus: 'SAVED', savedAt: '2026-12-25T21:10:00' }],
      }),
    }))
    assert.match(seatsHtml, /사용 가능/)
    assert.match(seatsHtml, /점유 미확인/)
    assert.match(seatsHtml, /물리적 빈자리 · 사용금지/)
    assert.match(seatsHtml, /관리자 사용금지 설정 \(표시 전용\)/)

    // 5) 하단 로그 표: 신뢰도·겹침률 표시('정확도' 미사용), 분석 중 되돌리기 비활성화 & 완료 후 되돌림 완료 유지
    const sampleLogs = [
      {
        rowKey: 'ev:e1',
        eventId: 'e1',
        version: 1,
        analysisVehicleId: 'AV-1',
        trackId: '3',
        plateNumber: '12가3456',
        originSeatId: '101',
        originSeatNo: 'A-01',
        departedVideoTimeMs: 4200,
        savedAt: '2026-12-25T21:10:00',
        undoneAt: null,
        recordStatus: 'EXITING',
        seatStatus: 'EMPTY',
        exitTime: null,
        applyStatus: 'SAVED',
        failureReason: null,
        canUndo: true,
        undoBlockReason: null,
        metrics: { vehicle_detection: 0.92, initial_seat_overlap: 0.87, current_seat_overlap: 0.0 },
        disappeared: false,
      },
      {
        rowKey: 'ev:e2',
        eventId: 'e2',
        version: 2,
        analysisVehicleId: 'AV-2',
        trackId: '4',
        plateNumber: '34나5678',
        originSeatId: '102',
        originSeatNo: 'A-02',
        departedVideoTimeMs: 6500,
        savedAt: '2026-12-25T21:10:05',
        undoneAt: '2026-12-25T21:12:00',
        recordStatus: 'PARKED',
        seatStatus: 'OCCUPIED',
        exitTime: null,
        applyStatus: 'UNDONE',
        failureReason: null,
        canUndo: false,
        undoBlockReason: null,
        metrics: null,
        disappeared: false,
      },
    ]

    const analyzingLogsHtml = renderToStaticMarkup(React.createElement(WookExitLogTable, {
      logs: sampleLogs,
      sessionStatus: 'ANALYZING',
    }))
    assert.match(analyzingLogsHtml, /분석이 완전히 종료된 후 되돌릴 수 있습니다/)
    assert.match(analyzingLogsHtml, /disabled=""/)
    assert.match(analyzingLogsHtml, /차량 탐지 신뢰도.*92%/)
    assert.match(analyzingLogsHtml, /초기 차량·면 연결 겹침률.*87%/)
    assert.match(analyzingLogsHtml, /현재 원래 면과의 겹침률.*0%/)
    assert.match(analyzingLogsHtml, /측정값 없음/)
    assert.match(analyzingLogsHtml, /되돌림 완료/)
    assert.doesNotMatch(analyzingLogsHtml, /정확도/)

    // 6) 사이드바: 분석하기 -> 실시간 출차 분석(/admin/wook-exit) 활성 상태 및 하위 메뉴 구성 확인
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/admin/wook-exit'] },
        React.createElement(Sidebar),
      ),
    )
    assert.match(
      sidebarHtml,
      /aria-current="page" class="sidebar__sublink active" href="\/admin\/wook-exit"[^>]*>실시간 출차 분석<\/a>/,
    )
    assert.match(sidebarHtml, /href="\/admin\/wook-analysis\/v2"[^>]*>입차, 주차하기<\/a>/)
    assert.match(sidebarHtml, /href="\/admin\/wook-live-analysis"[^>]*>실시간 입차 분석<\/a>/)
    assert.match(sidebarHtml, /href="\/admin\/wook-parking-history"[^>]*>주차 현황 확인<\/a>/)
    assert.doesNotMatch(sidebarHtml, /href="\/admin\/wook-parking-only"/)
  } finally {
    await server.close()
  }
})
