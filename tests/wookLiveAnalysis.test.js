import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WOOK_LIVE_API_BASE_PATH,
  WookLiveAnalysisApiError,
  cancelLiveAnalysisSession,
  createLiveAnalysisSession,
  createLiveNdjsonDecoder,
  getLatestLiveAnalysisSession,
  getLiveAnalysisSession,
  getLiveAnalysisTimeline,
  parseLiveEventLine,
  saveLiveAnalysisVehicle,
} from '../src/api/wookLiveAnalysisApi.js'
import {
  WOOK_LIVE_TIMELINE_CONFIG,
  createWookLiveTimeline,
  deriveLiveAnalysisStatus,
  formatLiveConfidenceItems,
  normalizeLocalEntryTimeInput,
} from '../src/pages/wookLiveAnalysisBuffer.js'
import {
  computeContainRect,
  mapNormalizedBboxToCanvas,
  mapNormalizedPointToCanvas,
  renderLiveOverlay,
  syncCanvasBackingSize,
} from '../src/pages/wookLiveOverlayRenderer.js'
import { createWookLiveAnalysisStore } from '../src/stores/wookLiveAnalysisStoreCore.js'

const encoder = new TextEncoder()

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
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

/* ───────── 1. Spring API 계약 검증 ───────── */

test('API 계약: sessions(POST), latest(200/204), status(GET/410만료), timeline(GET), save(POST), cancel(POST)을 계약대로 호출한다', async () => {
  assert.equal(WOOK_LIVE_API_BASE_PATH, '/api/admin/wook-live-analysis/v1')

  // POST /sessions (multipart)
  let createInit = null
  const created = await createLiveAnalysisSession(
    {
      plateVideo: new Blob(['plate'], { type: 'video/mp4' }),
      parkingVideo: new Blob(['parking'], { type: 'video/mp4' }),
      zoneId: 12,
    },
    {
      fetchImpl: async (url, init) => {
        assert.match(url, /\/api\/admin\/wook-live-analysis\/v1\/sessions$/)
        createInit = init
        return jsonResponse({ session_id: 'live-1', status: 'ACCEPTED' }, 202)
      },
    },
  )
  assert.equal(created.sessionId, 'live-1')
  assert.equal(createInit.credentials, 'include')
  assert.deepEqual([...createInit.body.keys()], ['plateVideo', 'parkingVideo', 'zoneId'])

  // GET /sessions/latest?branchId=3 -> 204 returns null
  const emptyLatest = await getLatestLiveAnalysisSession(3, {
    fetchImpl: async (url, init) => {
      assert.match(url, /\/sessions\/latest\?branchId=3$/)
      assert.equal(init.credentials, 'include')
      return new Response(null, { status: 204 })
    },
  })
  assert.equal(emptyLatest, null)

  // GET /sessions/{id} -> COMPLETED normalized
  const detail = await getLiveAnalysisSession('live-1', {
    originOverride: '',
    fetchImpl: async (url, init) => {
      assert.match(url, /\/sessions\/live-1$/)
      assert.equal(init.cache, 'no-store')
      return jsonResponse({
        session_id: 'live-1',
        status: 'COMPLETED',
        stage: 'PARKING',
        branch_id: 3,
        floor_id: 1,
        zone_id: 12,
        duration_ms: 15000,
        media_url: '/api/admin/wook-live-analysis/v1/sessions/live-1/media/parking',
        timeline_url: '/api/admin/wook-live-analysis/v1/sessions/live-1/timeline',
        result_rows: [
          {
            analysis_vehicle_id: 'AV-1',
            track_id: '3',
            plate: '123가4567',
            ocr_status: 'OK',
            match_status: 'MATCHED',
            parking_status: 'PARKED',
            seat_ids: [101],
            seat_nos: ['A-01'],
            confidence: { vehicle_detection: 0.91, plate_detection: 0.88, ocr_vote_agreement: 0.75 },
            version: 1,
            can_save: true,
          },
        ],
      })
    },
  })
  assert.equal(detail.mediaUrl, '/api/admin/wook-live-analysis/v1/sessions/live-1/media/parking')
  assert.equal(detail.timelineUrl, '/api/admin/wook-live-analysis/v1/sessions/live-1/timeline')
  assert.equal(detail.resultRows.length, 1)
  assert.equal(detail.resultRows[0].version, 1)

  // 보관 만료(HTTP 410) 시 expired=true 오류
  await assert.rejects(
    () => getLiveAnalysisSession('live-expired', {
      fetchImpl: async () => jsonResponse({ code: 'SESSION_EXPIRED', message: '보관 기간이 만료되었습니다.' }, 410),
    }),
    (err) => err instanceof WookLiveAnalysisApiError && err.expired === true,
  )

  // GET /sessions/{id}/timeline
  const timelineRaw = await getLiveAnalysisTimeline('live-1', {
    fetchImpl: async (url) => {
      assert.match(url, /\/sessions\/live-1\/timeline$/)
      return jsonResponse({ session_id: 'live-1', duration_ms: 15000, layout: null, frames: [], events: [] })
    },
  })
  assert.equal(timelineRaw.session_id, 'live-1')

  // POST /sessions/{id}/vehicles/{analysisVehicleId}/save
  let sentSaveBody = null
  const saved = await saveLiveAnalysisVehicle(
    'live-1',
    'AV-1',
    {
      requestId: 'req-uuid-1',
      expectedVersion: 1,
      plateNumber: '123가4567',
      seatId: 101,
      entryTime: '2026-12-25T14:30:00',
    },
    {
      fetchImpl: async (url, init) => {
        assert.match(url, /\/sessions\/live-1\/vehicles\/AV-1\/save$/)
        assert.equal(init.method, 'POST')
        assert.equal(init.credentials, 'include')
        sentSaveBody = JSON.parse(init.body)
        return jsonResponse({
          session_id: 'live-1',
          analysis_vehicle_id: 'AV-1',
          version: 2,
          record: {
            recordId: 8801,
            vehicleId: 33,
            seatId: 101,
            seatNo: 'A-01',
            plateNumber: '123가4567',
            entryTime: '2026-12-25T14:30:00',
            status: 'PARKED',
          },
        })
      },
    },
  )
  assert.deepEqual(sentSaveBody, {
    request_id: 'req-uuid-1',
    expected_version: 1,
    plate_number: '123가4567',
    seat_id: 101,
    entry_time: '2026-12-25T14:30:00',
  })
  assert.equal(saved.version, 2)
  assert.equal(saved.record.recordId, 8801)

  // POST /sessions/{id}/cancel
  const canceled = await cancelLiveAnalysisSession('live-1', {
    fetchImpl: async (url, init) => {
      assert.match(url, /\/sessions\/live-1\/cancel$/)
      assert.equal(init.method, 'POST')
      return jsonResponse({ session_id: 'live-1', status: 'CANCELED' })
    },
  })
  assert.equal(canceled.status, 'CANCELED')

  // NDJSON UTF-8 청크 분할 파싱 유지 확인
  const lines = []
  const dec = createLiveNdjsonDecoder((line) => lines.push(parseLiveEventLine(line)))
  const raw = encoder.encode(`${JSON.stringify({ session_id: 's1', event_seq: 1, source: 'plate', type: 'plate_result', video_time_ms: 100, data: { plate: '12가3456' } })}\r\n`)
  const cut = raw.indexOf(0xea) + 1
  dec.push(raw.slice(0, cut))
  dec.push(raw.slice(cut))
  dec.end()
  assert.equal(lines.length, 1)
  assert.equal(lines[0].event.data.plate, '12가3456')
})

/* ───────── 2. 불변 타임라인 & 앞뒤 탐색 · 체크포인트 · 미래 결과 차단 · 잔상 제거 ───────── */

test('불변 타임라인: 앞으로·뒤로 탐색과 재재생 시 박스·번호판·주차 상태를 정확히 복원하고 미래 결과를 미리 표시하지 않는다', () => {
  const timeline = createWookLiveTimeline({
    session_id: 'sess-seek',
    duration_ms: 12000,
    layout: {
      source_width: 1920,
      source_height: 1080,
      seats: [{ seat_id: 102, seat_no: 'A-02', polygon: [[0.1, 0.2], [0.3, 0.2], [0.3, 0.5], [0.1, 0.5]] }],
    },
    frames: [
      {
        frame_index: 30,
        pts_ms: 1000,
        source_width: 1920,
        source_height: 1080,
        tracks: [
          { track_id: '3', analysis_vehicle_id: 'AV-1', bbox: [0.1, 0.2, 0.25, 0.45], observed: true, parking_status: 'NOT_PARKED', seat_ids: [], seat_nos: [] },
          { track_id: '3', analysis_vehicle_id: 'AV-OTHER', bbox: [0.6, 0.2, 0.75, 0.45], observed: true, parking_status: 'NOT_PARKED', seat_ids: [], seat_nos: [] },
        ],
      },
      {
        frame_index: 150,
        pts_ms: 5000,
        source_width: 1920,
        source_height: 1080,
        tracks: [
          { track_id: '3', analysis_vehicle_id: 'AV-1', bbox: [0.2, 0.3, 0.35, 0.55], observed: true, parking_status: 'NOT_PARKED', seat_ids: [], seat_nos: [] },
          { track_id: '3', analysis_vehicle_id: 'AV-OTHER', bbox: [0.62, 0.22, 0.77, 0.47], observed: false, parking_status: 'NOT_PARKED', seat_ids: [], seat_nos: [] },
        ],
      },
      {
        frame_index: 240,
        pts_ms: 8000,
        source_width: 1920,
        source_height: 1080,
        tracks: [
          { track_id: '3', analysis_vehicle_id: 'AV-1', bbox: [0.22, 0.32, 0.36, 0.56], observed: true, parking_status: 'PARKED', seat_ids: [102], seat_nos: ['A-02'] },
        ],
      },
      {
        frame_index: 300,
        pts_ms: 10000,
        source_width: 1920,
        source_height: 1080,
        tracks: [],
      },
    ],
    events: [
      {
        event_seq: 1,
        type: 'match_result',
        video_time_ms: 5000,
        data: { analysis_vehicle_id: 'AV-1', track_id: '3', plate: '123가4567', ocr_status: 'OK', match_status: 'MATCHED', queue_total: 2, queue_consumed: 1 },
      },
      {
        event_seq: 2,
        type: 'parking_changed',
        video_time_ms: 8000,
        data: { analysis_vehicle_id: 'AV-1', version: 1, parking_status: 'PARKED', seat_ids: [102], seat_nos: ['A-02'] },
      },
    ],
  })

  // 1) 끝까지 순방향 이동 -> 8000ms 주차 완료, 10000ms 차량 소실
  let state = timeline.queryAt(8200)
  assert.equal(state.tracks.length, 1)
  assert.equal(state.tracks[0].displayLabel, '123가4567 / A-02 / 주차 완료')
  assert.equal(state.occupiedSeatIds.has('102'), true)

  state = timeline.queryAt(10000)
  assert.equal(state.tracks.length, 0)

  // 2) 뒤로 탐색(5500ms): 8000ms의 주차 완료가 사라지고 5000ms의 번호판 매칭만 적용, observed=false 제외
  state = timeline.queryAt(5500)
  assert.equal(state.tracks.length, 1)
  assert.equal(state.tracks[0].displayLabel, '123가4567')
  assert.equal(state.tracks[0].parkingStatus, 'NOT_PARKED')

  // 3) 더 뒤로 탐색(1200ms): 5000ms 번호판 매칭 전이므로 '추적 ID: 3'으로 정확히 복원 + analysis_vehicle_id 격리
  state = timeline.queryAt(1200)
  assert.equal(state.tracks.length, 2)
  assert.equal(state.tracks.find((t) => t.analysisVehicleId === 'AV-1').displayLabel, '추적 ID: 3')
  assert.equal(state.tracks.find((t) => t.analysisVehicleId === 'AV-OTHER').displayLabel, '추적 ID: 3')

  // 4) 실제 분석이 없는 긴 구간(1000ms 프레임 이후 3500ms: 2500ms > MAX_FRAME_HOLD_MS) -> 오래된 박스 잔상 금지
  state = timeline.queryAt(3500)
  assert.equal(state.tracks.length, 0)
  assert.equal(state.frame, null)

  // 5) 다시 앞으로 탐색(8000ms): 불변 타임라인이므로 동일한 주차 완료 상태로 재복원
  state = timeline.queryAt(8000)
  assert.equal(state.tracks[0].displayLabel, '123가4567 / A-02 / 주차 완료')
})

test('불변 타임라인: 체크포인트 경계를 넘는 다수 이벤트(80건)와 대량 프레임(4,000개)에서도 한도 실패 없이 앞뒤 탐색을 복원한다', () => {
  const frames = []
  for (let i = 0; i < 4000; i += 1) {
    frames.push({
      frame_index: i,
      pts_ms: i * 100,
      tracks: [{ track_id: '1', analysis_vehicle_id: 'AV-BIG', bbox: [0.1, 0.1, 0.2, 0.2], observed: true, parking_status: 'NOT_PARKED', seat_ids: [], seat_nos: [] }],
    })
  }
  const events = []
  for (let i = 1; i <= 80; i += 1) {
    events.push({
      event_seq: i,
      type: 'match_result',
      video_time_ms: i * 1000,
      data: {
        analysis_vehicle_id: i === 50 ? 'AV-BIG' : `AV-AUX-${i}`,
        track_id: String(i),
        plate: i === 50 ? '50가5050' : `10가${1000 + i}`,
        ocr_status: 'OK',
        match_status: 'MATCHED',
        queue_total: 80,
        queue_consumed: i,
      },
    })
  }

  const tl = createWookLiveTimeline({ session_id: 'sess-big', duration_ms: 400000, frames, events })
  assert.equal(tl.frameCount, 4000)
  assert.ok(tl.checkpointCount >= 2)
  assert.equal(WOOK_LIVE_TIMELINE_CONFIG.SEEK_STEP_MS, 5000)

  // 75초(체크포인트 2 이후) -> AV-BIG 매칭됨
  assert.equal(tl.queryAt(75000).tracks[0].displayLabel, '50가5050')
  assert.equal(tl.queryAt(75000).plateQueueConsumed, 75)
  // 20초(체크포인트 0 이전)로 역탐색 -> AV-BIG은 아직 추적 ID
  assert.equal(tl.queryAt(20000).tracks[0].displayLabel, '추적 ID: 1')
  assert.equal(tl.queryAt(20000).plateQueueConsumed, 20)
  // 50초로 정방향 점프 -> 정확히 매칭 시점
  assert.equal(tl.queryAt(50000).tracks[0].displayLabel, '50가5050')
})

/* ───────── 3. 좌표 변환 & Canvas 오버레이 유지 검증 ───────── */

test('좌표 변환: object-fit contain 여백·원본 비율·DPR을 정확히 유지한다', () => {
  const letterbox = computeContainRect({ containerWidth: 800, containerHeight: 600, mediaWidth: 1920, mediaHeight: 1080 })
  assert.deepEqual(letterbox, { x: 0, y: 75, width: 800, height: 450 })
  assert.deepEqual(mapNormalizedPointToCanvas([0.5, 0.5], letterbox), [400, 300])
  assert.deepEqual(mapNormalizedBboxToCanvas([0.1, 0.2, 0.3, 0.6], letterbox), { x: 80, y: 165, width: 160, height: 180 })

  const calls = []
  const ctx = {
    save() {}, restore() {},
    setTransform(...args) { calls.push(['setTransform', args]) },
    clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {},
    fill() {}, stroke() {}, fillRect() {},
    strokeRect(...args) { calls.push(['strokeRect', args]) },
    measureText: (txt) => ({ width: txt.length * 8 }),
    fillText(text) { calls.push(['fillText', text]) },
  }
  const canvas = { width: 0, height: 0, getContext: () => ctx }
  assert.equal(syncCanvasBackingSize(canvas, 800, 600, 2).backingWidth, 1600)
  renderLiveOverlay({
    canvas, containerWidth: 800, containerHeight: 600, mediaWidth: 1920, mediaHeight: 1080, devicePixelRatio: 2,
    renderState: {
      layout: null,
      occupiedSeatIds: new Set(),
      occupiedSeatNos: new Set(),
      tracks: [{ bbox: [0.1, 0.2, 0.3, 0.6], matchedPlate: '123가4567', parkingStatus: 'PARKED', displayLabel: '123가4567 / A-02 / 주차 완료' }],
    },
  })
  assert.deepEqual(calls.find(([op]) => op === 'strokeRect'), ['strokeRect', [80, 165, 160, 180]])
  assert.ok(calls.some(([op, text]) => op === 'fillText' && text === '123가4567 / A-02 / 주차 완료'))
})

/* ───────── 4. 전용 스토어: 완료 후 재생, 이동/복귀, 새로고침, 계정·지점 격리, 수동 저장 ───────── */

test('스토어: 분석 완료 전 재생 차단 → 페이지 이동 중 백그라운드 분석 지속 → 완료 후 타임라인·복귀·새로고침·재생 위치 복원', async () => {
  const storage = memoryStorage()
  let pollStep = 0
  let cancelCalls = 0
  let timelineCalls = 0

  const completedSession = {
    sessionId: 'sess-full',
    status: 'COMPLETED',
    stage: 'PARKING',
    branchId: '3',
    floorId: '1',
    zoneId: '12',
    durationMs: 20000,
    processedFrames: 600,
    totalFrames: 600,
    processedUntilMs: 20000,
    progress: 100,
    message: null,
    plateQueueTotal: 1,
    plateQueueConsumed: 1,
    mediaUrl: '/api/admin/wook-live-analysis/v1/sessions/sess-full/media/parking',
    timelineUrl: '/api/admin/wook-live-analysis/v1/sessions/sess-full/timeline',
    resultRows: [
      {
        analysisVehicleId: 'AV-1',
        trackId: '3',
        entryOrder: 1,
        detectionId: 'D-1',
        plate: '123가4567',
        ocrStatus: 'OK',
        matchStatus: 'MATCHED',
        parkingStatus: 'PARKED',
        seatIds: ['101'],
        seatNos: ['A-01'],
        confidence: { vehicle_detection: 0.91, plate_detection: 0.88, ocr_vote_agreement: 0.75 },
        version: 1,
        canSave: true,
        saveBlockReason: null,
        saveStatus: null,
        record: null,
      },
    ],
    error: null,
  }

  const timelinePayload = {
    session_id: 'sess-full',
    duration_ms: 20000,
    layout: null,
    frames: [{ frame_index: 1, pts_ms: 1000, tracks: [] }],
    events: [],
  }

  const makeDeps = () => ({
    storage,
    pollIntervalMs: 15,
    createLiveAnalysisSession: async () => ({ sessionId: 'sess-full', status: 'ACCEPTED', httpStatus: 202 }),
    getLiveAnalysisSession: async () => {
      pollStep += 1
      if (pollStep === 1) {
        return { ...completedSession, status: 'RUNNING', stage: 'PLATE', processedFrames: 20, totalFrames: 100, mediaUrl: null, timelineUrl: null, resultRows: [] }
      }
      if (pollStep === 2) {
        return { ...completedSession, status: 'RUNNING', stage: 'PARKING', processedFrames: 150, totalFrames: 600, mediaUrl: null, timelineUrl: null, resultRows: [] }
      }
      return completedSession
    },
    getLatestLiveAnalysisSession: async () => completedSession,
    getLiveAnalysisTimeline: async () => {
      timelineCalls += 1
      return timelinePayload
    },
    getParkingSeats: async () => [{ seatId: 101, seatNo: 'A-01', active: true }],
    cancelLiveAnalysisSession: async () => {
      cancelCalls += 1
      return { status: 'CANCELED' }
    },
  })

  const store = createWookLiveAnalysisStore(makeDeps())
  store.setSelection({ floorId: '1', zoneId: '12' })
  store.setVideoFile('plate', { name: 'plate.mp4', size: 1000 })
  store.setVideoFile('parking', { name: 'parking.mp4', size: 2000 })

  const unsub = store.subscribe(() => {})
  await store.startAnalysis({ adminId: 7, branchId: 3, floorId: '1', zoneId: '12' })

  // 분석 중에는 재생 불가 (phase=running, timeline=null, mediaUrl=null)
  assert.equal(store.getSnapshot().phase, 'running')
  assert.equal(store.getTimeline(), null)
  assert.equal(store.getSnapshot().session.mediaUrl, null)
  assert.equal(deriveLiveAnalysisStatus({ phase: 'running', session: store.getSnapshot().session }).label, '번호판 분석 중')

  // 다른 메뉴로 이동 (화면 구독 해제) -> 서버 cancel 호출 안 함, 백그라운드 분석 계속 진행!
  unsub()
  await waitUntil(() => store.getSnapshot().phase === 'ready')
  assert.equal(cancelCalls, 0)
  assert.equal(store.getSnapshot().phase, 'ready')
  assert.equal(store.getTimeline()?.sessionId, 'sess-full')
  assert.equal(timelineCalls, 1)

  // 재생 위치 7.5초 + 일시정지 기록 후 복귀 -> 위치·일시정지 유지, 타임라인 중복 재조회 없음
  store.recordPlaybackState('sess-full', { timeMs: 7500, paused: true, ended: false })
  await store.syncWithServer({ adminId: 7, branchId: 3 })
  assert.equal(store.getSnapshot().phase, 'ready')
  assert.equal(timelineCalls, 1)
  assert.deepEqual(store.getPlaybackState('sess-full'), { timeMs: 7500, paused: true, ended: false })

  // 브라우저 새로고침 시뮬레이션 (새 스토어 인스턴스 + 같은 sessionStorage) -> 서버 latest + timeline + 재생 위치 복원
  const refreshedStore = createWookLiveAnalysisStore(makeDeps())
  await refreshedStore.syncWithServer({ adminId: 7, branchId: 3 })
  assert.equal(refreshedStore.getSnapshot().phase, 'ready')
  assert.equal(refreshedStore.getTimeline()?.sessionId, 'sess-full')
  assert.deepEqual(refreshedStore.getPlaybackState('sess-full'), { timeMs: 7500, paused: true, ended: false })

  // 다른 계정/지점 전환 시 이전 상태와 재생 위치가 절대 섞이지 않는다
  await refreshedStore.syncWithServer({ adminId: 99, branchId: 2 })
  assert.equal(refreshedStore.getSnapshot().scopeKey, '99:2')
  assert.equal(refreshedStore.getSnapshot().session, null)
  assert.deepEqual(refreshedStore.getPlaybackState('sess-full'), { timeMs: 0, paused: true, ended: false })
})

test('스토어: 명시적 분석 중지에서만 cancel API 호출(업로드 중 포함) 및 행별 수동 저장·중복 클릭 차단·409 충돌·복원을 검증한다', async () => {
  const uploadGate = deferred()
  const canceledIds = []
  const storeCancel = createWookLiveAnalysisStore({
    createLiveAnalysisSession: async () => uploadGate.promise,
    cancelLiveAnalysisSession: async (sid) => {
      canceledIds.push(sid)
      return { session_id: sid, status: 'CANCELED' }
    },
  })
  storeCancel.setSelection({ floorId: '1', zoneId: '12' })
  storeCancel.setVideoFile('plate', { name: 'p.mp4', size: 100 })
  storeCancel.setVideoFile('parking', { name: 'k.mp4', size: 200 })

  const startP = storeCancel.startAnalysis({ adminId: 7, branchId: 3 })
  await storeCancel.cancelAnalysis()
  assert.equal(storeCancel.getSnapshot().phase, 'canceled')
  uploadGate.resolve({ sessionId: 'late-202', status: 'ACCEPTED', httpStatus: 202 })
  await startP
  await flush(10)
  assert.deepEqual(canceledIds, ['late-202'])

  // 행별 수동 저장 검증: 원본 AI 결과 보호, 중복 클릭 방지, 저장 후 복원, 409 충돌
  const saveGate = deferred()
  let saveCalls = 0
  let savedRecord = null
  let currentVersion = 1

  const buildSession = () => ({
    sessionId: 'sess-save',
    status: 'COMPLETED',
    stage: 'PARKING',
    branchId: '3',
    floorId: '1',
    zoneId: '12',
    durationMs: 10000,
    mediaUrl: '/api/admin/wook-live-analysis/v1/sessions/sess-save/media/parking',
    timelineUrl: '/api/admin/wook-live-analysis/v1/sessions/sess-save/timeline',
    resultRows: [
      {
        analysisVehicleId: 'AV-1',
        trackId: '3',
        entryOrder: 1,
        detectionId: 'D-1',
        plate: '12가3456',
        ocrStatus: 'OK',
        matchStatus: 'MATCHED',
        parkingStatus: 'PARKED',
        seatIds: ['101'],
        seatNos: ['A-01'],
        confidence: { vehicle_detection: 0.91, plate_detection: 0.88, ocr_vote_agreement: 0.75 },
        version: currentVersion,
        canSave: true,
        saveBlockReason: null,
        saveStatus: savedRecord ? 'SAVED' : null,
        record: savedRecord,
      },
      {
        analysisVehicleId: 'AV-BLOCKED',
        trackId: '4',
        entryOrder: 2,
        detectionId: null,
        plate: null,
        ocrStatus: 'OCR_ERROR',
        matchStatus: 'OCR_ERROR',
        parkingStatus: 'NOT_PARKED',
        seatIds: [],
        seatNos: [],
        confidence: null,
        version: 1,
        canSave: false,
        saveBlockReason: '미주차 차량은 저장할 수 없습니다.',
        saveStatus: null,
        record: null,
      },
    ],
    error: null,
  })

  const storeSave = createWookLiveAnalysisStore({
    createRequestId: () => 'uuid-fixed-1',
    getLatestLiveAnalysisSession: async () => buildSession(),
    getLiveAnalysisSession: async () => buildSession(),
    getLiveAnalysisTimeline: async () => ({ session_id: 'sess-save', duration_ms: 10000, frames: [], events: [] }),
    getParkingSeats: async () => [
      { seatId: 101, seatNo: 'A-01', active: true },
      { seatId: 102, seatNo: 'A-02', active: true },
    ],
    saveLiveAnalysisVehicle: async (_sid, vid, payload) => {
      saveCalls += 1
      assert.equal(vid, 'AV-1')
      assert.equal(payload.requestId, 'uuid-fixed-1')
      assert.equal(payload.expectedVersion, 1)
      assert.equal(payload.plateNumber, '99하9999')
      assert.equal(payload.seatId, 102)
      assert.equal(payload.entryTime, '2026-12-25T14:30:00')
      return saveGate.promise
    },
  })

  await storeSave.syncWithServer({ adminId: 7, branchId: 3 })
  await flush(10)

  // 입차 시각은 영상 시각에서 자동 채우지 않는다
  assert.equal(storeSave.getSnapshot().rowDrafts['AV-1'].entryTime, '')
  assert.equal(normalizeLocalEntryTimeInput('2026-12-25T14:30'), '2026-12-25T14:30:00')

  // 입차 시각 누락 시 저장 요청 차단
  await storeSave.saveVehicleRow('AV-1')
  assert.equal(saveCalls, 0)
  assert.match(storeSave.getSnapshot().rowDrafts['AV-1'].error, /입차/)

  // Spring이 차단한 행은 저장 불가
  await storeSave.saveVehicleRow('AV-BLOCKED')
  assert.equal(saveCalls, 0)

  // 사용자가 번호판·주차면·입차 시각을 보정 입력해도 원본 AI resultRow는 절대 변하지 않는다
  storeSave.updateRowDraft('AV-1', 'plateNumber', '99하9999')
  storeSave.updateRowDraft('AV-1', 'seatId', '102')
  storeSave.updateRowDraft('AV-1', 'entryTime', '2026-12-25T14:30')
  assert.equal(storeSave.getSnapshot().session.resultRows[0].plate, '12가3456')
  assert.deepEqual(storeSave.getSnapshot().session.resultRows[0].seatNos, ['A-01'])

  // 중복 클릭 차단: 동시 2회 호출 시 API는 1번만 호출된다
  const firstSave = storeSave.saveVehicleRow('AV-1')
  const secondSave = storeSave.saveVehicleRow('AV-1')
  assert.equal(saveCalls, 1)
  assert.equal(storeSave.getSnapshot().rowDrafts['AV-1'].saving, true)

  savedRecord = {
    recordId: 777,
    vehicleId: 22,
    seatId: 102,
    seatNo: 'A-02',
    plateNumber: '99하9999',
    entryTime: '2026-12-25T14:30:00',
    status: 'PARKED',
  }
  currentVersion = 2
  saveGate.resolve({ sessionId: 'sess-save', analysisVehicleId: 'AV-1', version: 2, record: savedRecord })
  await Promise.all([firstSave, secondSave])

  assert.equal(storeSave.getSnapshot().session.resultRows[0].version, 2)
  assert.equal(storeSave.getSnapshot().session.resultRows[0].record.recordId, 777)
  // 원본 AI plate는 저장 후에도 여전히 '12가3456'으로 보존
  assert.equal(storeSave.getSnapshot().session.resultRows[0].plate, '12가3456')

  // 복귀(syncWithServer) 후에도 저장 상태와 기록 ID가 유지된다
  await storeSave.syncWithServer({ adminId: 7, branchId: 3 })
  assert.equal(storeSave.getSnapshot().session.resultRows[0].record.recordId, 777)
})

/* ───────── 5. 페이지·플레이어·하단 2영역·사이드바 SSR 렌더링 검증 ───────── */

test('화면 렌더링: 완료 전 재생 차단, 완료 후 탐색 컨트롤, 차량 분석 결과/저장 패널, 사이드바 메뉴 정리를 검증한다', async () => {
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
      { default: WookLiveAnalysisPage, LiveAnalysisResultsPanel, LiveAnalysisSavePanel },
      { default: WookLiveVideoPlayer },
      { default: Sidebar },
    ] = await Promise.all([
      server.ssrLoadModule('/src/pages/WookLiveAnalysisPage.jsx'),
      server.ssrLoadModule('/src/pages/WookLiveVideoPlayer.jsx'),
      server.ssrLoadModule('/src/components/layout/Sidebar.jsx'),
    ])

    // 1) 페이지 기본 렌더링
    const pageHtml = renderToStaticMarkup(React.createElement(WookLiveAnalysisPage))
    assert.match(pageHtml, /실시간 분석/)
    assert.match(pageHtml, /차량 분석 결과/)
    assert.match(pageHtml, /주차 기록 저장/)
    assert.match(pageHtml, /분석 시작/)
    assert.match(pageHtml, /분석 중지/)

    // 2) 완료 전 플레이어: <video>와 탐색 컨트롤 미노출, 진행 상태만 표시
    const beforeReadyHtml = renderToStaticMarkup(React.createElement(WookLiveVideoPlayer, {
      sessionId: 's1',
      mediaUrl: null,
      phase: 'running',
      durationMs: 0,
      statusInfo: deriveLiveAnalysisStatus({
        phase: 'running',
        session: { stage: 'PARKING', processedFrames: 120, totalFrames: 600 },
      }),
      timeline: null,
    }))
    assert.doesNotMatch(beforeReadyHtml, /<video/i)
    assert.match(beforeReadyHtml, /주차 분석 중/)
    assert.match(beforeReadyHtml, /주차 분석 단계 120 \/ 600 프레임 \(20%\)/)

    // 3) 완료 후 플레이어: <video src=Spring media API> + <canvas> + 재생/-5초/+5초/탐색 바
    const readyTl = createWookLiveTimeline({ session_id: 's1', duration_ms: 15000, frames: [], events: [] })
    const readyHtml = renderToStaticMarkup(React.createElement(WookLiveVideoPlayer, {
      sessionId: 's1',
      mediaUrl: '/api/admin/wook-live-analysis/v1/sessions/s1/media/parking',
      phase: 'ready',
      durationMs: 15000,
      statusInfo: deriveLiveAnalysisStatus({ phase: 'ready' }),
      timeline: readyTl,
    }))
    assert.match(readyHtml, /<video[^>]*src="\/api\/admin\/wook-live-analysis\/v1\/sessions\/s1\/media\/parking"/)
    assert.match(readyHtml, /<canvas/)
    assert.match(readyHtml, /-5초/)
    assert.match(readyHtml, /\+5초/)
    assert.match(readyHtml, /type="range"/)
    assert.match(readyHtml, /재생/)

    // 4) 하단 A. 차량 분석 결과: 신뢰도 표시, '정확도' 미사용
    const sampleRows = [
      {
        analysisVehicleId: 'AV-1',
        trackId: '3',
        plate: '123가4567',
        ocrStatus: 'OK',
        matchStatus: 'MATCHED',
        parkingStatus: 'PARKED',
        seatIds: ['101'],
        seatNos: ['A-01'],
        confidence: { vehicle_detection: 0.91, plate_detection: 0.88, ocr_vote_agreement: 0.75 },
        version: 2,
        canSave: true,
        saveBlockReason: null,
        saveStatus: 'SAVED',
        record: { recordId: 5001, plateNumber: '99하9999', seatId: 102, seatNo: 'A-02', entryTime: '2026-12-25T14:30:00' },
      },
    ]
    assert.equal(formatLiveConfidenceItems(sampleRows[0].confidence).length, 3)
    const resultsHtml = renderToStaticMarkup(React.createElement(LiveAnalysisResultsPanel, {
      resultRows: sampleRows,
      sessionCompleted: true,
    }))
    assert.match(resultsHtml, /AV-1/)
    assert.match(resultsHtml, /추적 ID: 3/)
    assert.match(resultsHtml, /123가4567/)
    assert.match(resultsHtml, /A-01/)
    assert.match(resultsHtml, /차량 탐지 신뢰도.*91%/)
    assert.match(resultsHtml, /번호판 탐지 신뢰도.*88%/)
    assert.match(resultsHtml, /OCR 투표 일치율.*75%/)
    assert.doesNotMatch(resultsHtml, /정확도/)

    // 5) 하단 B. 주차 기록 저장: 저장 완료 및 기록 ID 표시
    const saveHtml = renderToStaticMarkup(React.createElement(LiveAnalysisSavePanel, {
      session: { sessionId: 's1', status: 'COMPLETED', resultRows: sampleRows },
      rowDrafts: {},
      zoneSeats: { status: 'loaded', seats: [{ seatId: 101, seatNo: 'A-01', active: true }] },
      onChangeDraft() {},
      onSaveRow() {},
      onRetrySeats() {},
    }))
    assert.match(saveHtml, /저장 완료/)
    assert.match(saveHtml, /기록 ID: 5001/)
    assert.match(saveHtml, /99하9999/)

    // 6) 사이드바: '실시간 주차분석' 제거, '실시간 입차 분석' 유지
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/admin/wook-live-analysis'] },
        React.createElement(Sidebar),
      ),
    )
    assert.doesNotMatch(sidebarHtml, /href="\/admin\/wook-live-parking"/)
    assert.match(
      sidebarHtml,
      /aria-current="page" class="sidebar__sublink active" href="\/admin\/wook-live-analysis"[^>]*>실시간 입차 분석<\/a>/,
    )
  } finally {
    await server.close()
  }
})
