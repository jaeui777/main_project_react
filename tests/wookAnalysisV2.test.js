import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AnalysisApiError,
  cancelAnalysisSession,
  createAnalysisSession,
  createNdjsonDecoder,
  followSession,
  getAnalysisRecords,
  getLatestAnalysisSession,
  httpError,
  parseV2Line,
  saveAnalysisVehicle,
  subscribeSessionEvents,
} from '../src/api/wookAnalysisApiV2.js'
import {
  applySnapshot,
  analysisRows,
  buildPreSaveAnalysisLogs,
  composeZoneSeats,
  confidenceDisplayItems,
  describeSummaryEvent,
  evaluateSaveEligibility,
  finalAnalysisElapsedMs,
  formatConfidencePercent,
  initialRun,
  normalizeConfidence,
  parkingCell,
  plateCell,
  resolveLayoutGeometry,
  runReducer,
  sortedRows,
  validateV2AnalysisOptions,
  vehicleIdCell,
} from '../src/pages/wookAnalysisStateV2.js'
import { createWookAnalysisStore } from '../src/stores/wookAnalysisStoreCore.js'

const SID = 'sess-1'
const encoder = new TextEncoder()
let seqCounter = 0
const ev = (type, data = {}, extra = {}) => ({
  session_id: SID,
  event_seq: ++seqCounter,
  source: 'spring',
  seq: 1,
  type,
  video_time_sec: null,
  data,
  ...extra,
})

function ndjsonResponse(chunks, { failAfter = false, contentType = 'application/x-ndjson; charset=utf-8' } = {}) {
  let index = 0
  const body = new ReadableStream({
    pull(controller) {
      if (index < chunks.length) {
        const chunk = chunks[index++]
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      } else if (failAfter) {
        controller.error(new TypeError('network down'))
      } else {
        controller.close()
      }
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': contentType } })
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/* ───────── 1. NDJSON & API 오류 계약 ───────── */

test('NDJSON: UTF-8 분할 조각, 미완성 JSON, 한 조각 여러 줄, CRLF를 정확히 파싱한다', () => {
  const lines = []
  const decoder = createNdjsonDecoder((line) => { lines.push(JSON.parse(line)) })
  const bytes = encoder.encode('{"plate":"12가3456"}\r\n{"a":1}\n{"b":')
  const cut = bytes.indexOf(0xea) + 1
  decoder.push(bytes.slice(0, cut))
  assert.equal(lines.length, 0)
  decoder.push(bytes.slice(cut))
  assert.deepEqual(lines, [{ plate: '12가3456' }, { a: 1 }])
  assert.equal(decoder.pending, '{"b":')
  decoder.push('2}')
  decoder.end()
  assert.deepEqual(lines[2], { b: 2 })
})

test('오류 계약: 세션 소멸(404/ANALYSIS_SESSION_NOT_FOUND)과 경로 미구현(404/405/501), 409, 422를 구별한다', async () => {
  const missing = httpError(404, { status: 404, error: 'ANALYSIS_SESSION_NOT_FOUND', message: '세션 없음' }, '/api/admin/wook-analysis/v2/sessions/s1', { context: 'session' })
  assert.equal(missing.code, 'ANALYSIS_SESSION_NOT_FOUND')

  const unimplemented = httpError(404, { status: 404, error: 'NOT_FOUND', message: 'No static resource api/admin/wook-analysis/v2/sessions/latest' }, '/api/admin/wook-analysis/v2/sessions/latest', { context: 'latest' })
  assert.equal(unimplemented.code, 'ENDPOINT_NOT_IMPLEMENTED')

  const truncated = httpError(409, { status: 409, error: 'EVENT_HISTORY_TRUNCATED', message: 'truncated' }, '/api/admin/wook-analysis/v2/sessions/s1/events', { context: 'events' })
  assert.equal(truncated.code, 'EVENT_HISTORY_TRUNCATED')
  assert.equal(truncated.permanent, false)

  const conflict = httpError(409, { status: 409, error: 'CONFLICT', session_id: 's-running', message: '이미 실행 중' }, '/api/admin/wook-analysis/v2/sessions', { context: 'create' })
  assert.equal(conflict.code, 'SESSION_CONFLICT')

  const saveConflict = httpError(409, { status: 409, error: 'CONFLICT', message: 'version mismatch' }, '/api/admin/wook-analysis/v2/sessions/s1/vehicles/V1/save', { context: 'save' })
  assert.equal(saveConflict.code, 'SAVE_CONFLICT')

  const unprocessable = httpError(422, { status: 422, error: 'UNPROCESSABLE_ENTITY', message: '조건 미충족' }, '/api/admin/wook-analysis/v2/sessions/s1/vehicles/V1/save', { context: 'save' })
  assert.equal(unprocessable.code, 'UNPROCESSABLE')

  // latest 204 -> null
  const emptyLatest = await getLatestAnalysisSession(5, {
    fetchImpl: async (url, init) => {
      assert.match(url, /\/sessions\/latest\?branchId=5$/)
      assert.equal(init.credentials, 'include')
      return new Response(null, { status: 204 })
    },
  })
  assert.equal(emptyLatest, null)

  // save API는 expected_version만 전송한다
  let sentBody = null
  const saved = await saveAnalysisVehicle('s1', 'V1', 3, {
    fetchImpl: async (url, init) => {
      assert.match(url, /\/sessions\/s1\/vehicles\/V1\/save$/)
      assert.equal(init.method, 'POST')
      assert.equal(init.credentials, 'include')
      sentBody = JSON.parse(init.body)
      return new Response(JSON.stringify({
        session_id: 's1',
        analysis_vehicle_id: 'V1',
        saved_version: 3,
        record_id: 77,
        save_status: 'SAVED',
        zone_id: 12,
        seat: { seat_id: 101, seat_no: 'A-01', occupancy_status: 'OCCUPIED' },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  assert.deepEqual(sentBody, { expected_version: 3 })
  assert.equal(saved.record_id, 77)
  assert.equal(parseV2Line('{bad').ok, false)
})

test('재연결 및 EVENT_HISTORY_TRUNCATED: 스냅샷 재동기화 후 새 last_event_seq부터 재구독한다', async () => {
  const afterCalls = []
  let resynced = 0
  let step = 0
  const subscribe = async (_id, { after, onEvent }) => {
    afterCalls.push(after)
    step += 1
    if (step === 1) {
      onEvent({ session_id: SID, event_seq: 1, source: 'spring', seq: 1, type: 'session_started', data: {} })
      throw httpError(409, { error: 'EVENT_HISTORY_TRUNCATED', message: 'truncated' }, '/sessions/sess-1/events', { context: 'events' })
    }
    onEvent({ session_id: SID, event_seq: 6, source: 'spring', seq: 6, type: 'complete', data: { status: 'COMPLETED' } })
    return { complete: true }
  }

  const received = []
  const result = await followSession(SID, {
    onEvent: (e) => received.push(e.event_seq),
    onTruncated: async () => {
      resynced += 1
      return { lastSeq: 5, finished: false }
    },
    subscribe,
    wait: async () => {},
  })
  assert.deepEqual(afterCalls, [0, 5])
  assert.equal(resynced, 1)
  assert.deepEqual(received, [1, 6])
  assert.equal(result.lastSeq, 6)
})

test('subscribeSessionEvents + followSession: 완료 전 끊기면 마지막 event_seq 이후로 재연결하고 complete에서 종료한다', async () => {
  const afterCalls = []
  const responses = [
    () => ndjsonResponse([
      `${JSON.stringify({ session_id: SID, event_seq: 1, source: 'spring', seq: 1, type: 'session_started', data: {} })}\n` +
      `${JSON.stringify({ session_id: SID, event_seq: 2, source: 'plate', seq: 1, type: 'plate_result', data: { entry_order: 1, plate: '12가3456', ocr_status: 'OK' } })}\n`,
    ], { failAfter: true }),
    () => ndjsonResponse([
      `${JSON.stringify({ session_id: SID, event_seq: 2, source: 'plate', seq: 1, type: 'plate_result', data: { entry_order: 1, plate: '12가3456', ocr_status: 'OK' } })}\n` +
      `${JSON.stringify({ session_id: SID, event_seq: 3, source: 'spring', seq: 2, type: 'complete', data: { status: 'COMPLETED' } })}\n`,
    ]),
  ]
  const fetchImpl = async (url, init) => {
    assert.equal(init.credentials, 'include')
    afterCalls.push(Number(new URL(url, 'http://localhost').searchParams.get('after')))
    return responses[afterCalls.length - 1]()
  }
  const seqs = []
  const result = await followSession(SID, {
    onEvent: (e) => seqs.push(e.event_seq),
    subscribe: (id, opts) => subscribeSessionEvents(id, { ...opts, fetchImpl }),
    wait: async () => {},
  })
  assert.deepEqual(afterCalls, [0, 2])
  assert.equal(result.lastSeq, 3)
  assert.deepEqual(seqs, [1, 2, 2, 3])
})

test('subscribeSessionEvents: 404 ANALYSIS_SESSION_NOT_FOUND 시 재시도하지 않고 세션 소멸을 전달한다', async () => {
  let calls = 0
  await assert.rejects(
    followSession(SID, {
      onEvent() {},
      subscribe: (id, opts) => {
        calls += 1
        return subscribeSessionEvents(id, {
          ...opts,
          fetchImpl: async () => new Response(JSON.stringify({ status: 404, error: 'ANALYSIS_SESSION_NOT_FOUND', message: 'gone' }), { status: 404 }),
        })
      },
      wait: async () => {},
    }),
    (error) => error instanceof AnalysisApiError && error.code === 'ANALYSIS_SESSION_NOT_FOUND',
  )
  assert.equal(calls, 1)
})

/* ───────── 2. 상태: 중복/역순/스냅샷 복원/핵심 3항목/요약 이벤트/소요시간 ───────── */

test('상태: 중복·역순 이벤트와 snapshot 복원 후 차량 중복이 없고 최신 버전을 유지한다', () => {
  seqCounter = 0
  let state = runReducer(initialRun(), { type: 'start', config: { branchId: 2, zoneId: 12, parkingEngine: 'geometry', execution: 'parallel', persist: false } })
  state = runReducer(state, { type: 'accepted', sessionId: SID, serverInstanceId: 'srv-A', httpStatus: 202 })

  const e1 = ev('vehicle_entered', { entry_order: 1, analysis_vehicle_id: 'V1', initial_track_id: '7' }, { source: 'parking' })
  const e2 = ev('parking_changed', { analysis_vehicle_id: 'V1', version: 2, parking_status: 'PARKED', seat_ids: [101], seat_nos: ['A-01'] }, { source: 'parking' })
  const stale = ev('parking_changed', { analysis_vehicle_id: 'V1', version: 1, parking_status: 'NOT_PARKED', seat_ids: [], seat_nos: [] }, { source: 'parking' })
  const dup = { ...e2 }
  const wrongSession = { ...e2, session_id: 'other', event_seq: 99 }

  for (const event of [e1, e2, stale, dup, wrongSession]) {
    state = runReducer(state, { type: 'event', event })
  }
  assert.equal(Object.keys(state.vehicles).length, 1)
  assert.equal(state.vehicles['v:V1'].parking.parking_status, 'PARKED')
  assert.deepEqual(state.rejected, { wrongSession: 1, duplicate: 1, stale: 1, invalid: 0 })

  // 같은 세션 스냅샷을 다시 적용해도 차량이 중복 생성되지 않고 더 오래된 버전으로 덮이지 않는다
  state = applySnapshot(state, {
    session_id: SID,
    server_instance_id: 'srv-A',
    branch_id: 2,
    zone_id: 12,
    status: 'COMPLETED',
    last_event_seq: 5,
    metrics: { plate_elapsed_ms: 2100, parking_elapsed_ms: 3500, analysis_elapsed_ms: 3820 },
    vehicles: [
      {
        entry_order: 1,
        analysis_vehicle_id: 'V1',
        initial_track_id: '7',
        plate: '12가3456',
        ocr_status: 'OK',
        match_status: 'MATCHED',
        parking_status: 'NOT_PARKED', // 구버전(1)이므로 현재 v2(PARKED)를 덮으면 안 됨
        seat_ids: [],
        seat_nos: [],
        latest_version: 1,
      },
    ],
  })
  assert.equal(Object.keys(state.vehicles).length, 1)
  const row = sortedRows(state.vehicles)[0]
  assert.deepEqual(plateCell(row), ['12가3456', 'ok'])
  assert.deepEqual(vehicleIdCell(row), ['V1', 'ok'])
  assert.deepEqual(parkingCell(row), ['주차됨', 'ok'])
  // 최종 소요시간은 Python 두 소스 합산(5600)이 아니라 metrics.analysis_elapsed_ms(3820)만 사용
  assert.equal(finalAnalysisElapsedMs(state), 3820)
})

test('핵심 요약 이벤트: 주차 위치 문자열을 기본 노출하지 않고 metrics/layout_ready는 기본 목록에서 제외한다', () => {
  const parkedEvent = {
    session_id: SID,
    event_seq: 10,
    source: 'parking',
    type: 'parking_changed',
    data: { analysis_vehicle_id: 'V1', version: 1, parking_status: 'PARKED', seat_ids: [101], seat_nos: ['A-01'] },
  }
  const summary = describeSummaryEvent(parkedEvent)
  assert.deepEqual(summary, ['차량 V1 · 주차됨', 'ok'])
  assert.equal(summary[0].includes('A-01'), false)
  assert.equal(summary[0].includes('101'), false)

  assert.equal(describeSummaryEvent({ type: 'metrics', data: { analysis_elapsed_ms: 100 } }), null)
  assert.equal(describeSummaryEvent({ type: 'layout_ready', data: { seats: [] } }), null)
})

/* ───────── 3. 주차면 합성(seat_id), 다른 구역 격리, 정규화 polygon ───────── */

test('주차면 합성: PARKED의 실제 seat_id 칸만 주차됨 표시하고, 기존 OCCUPIED를 비우지 않으며, 다른 구역 분석은 무시한다', () => {
  const dbSeats = [
    { seatId: 101, zoneId: 12, seatNo: 'A-01', seatType: 'NORMAL', active: true, occupancyStatus: 'EMPTY' },
    { seatId: 102, zoneId: 12, seatNo: 'A-02', seatType: 'EV', active: true, occupancyStatus: 'OCCUPIED' },
    { seatId: 103, zoneId: 12, seatNo: 'A-03', seatType: 'NORMAL', active: false, occupancyStatus: 'EMPTY' },
  ]
  const run = applySnapshot(initialRun(), {
    session_id: SID,
    zone_id: 12,
    status: 'COMPLETED',
    last_event_seq: 4,
    vehicles: [
      { entry_order: 1, analysis_vehicle_id: 'V1', plate: '12가3456', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'PARKED', seat_ids: ['101'], seat_nos: ['A-01'], latest_version: 2 },
      { entry_order: 2, analysis_vehicle_id: 'V2', plate: '34나5678', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'WRONG_PARKING', seat_ids: [103], seat_nos: ['A-03'], latest_version: 1 },
    ],
  })

  // 같은 구역(12): 101만 analysisParked=true, 기존 점유 102는 OCCUPIED 유지, 비활성 103은 INACTIVE
  const composedSame = composeZoneSeats(dbSeats, { floorActive: true, zoneActive: true, selectedZoneId: '12', run })
  assert.equal(composedSame[0].analysisParked, true)
  assert.equal(composedSame[0].serverStatus, 'EMPTY')
  assert.equal(composedSame[1].analysisParked, false)
  assert.equal(composedSame[1].serverStatus, 'OCCUPIED')
  assert.equal(composedSame[2].analysisParked, false)
  assert.equal(composedSame[2].serverStatus, 'INACTIVE')

  // 다른 구역(99): zone_id 12의 분석 이벤트가 절대 적용되지 않는다
  const composedOther = composeZoneSeats(dbSeats, { floorActive: true, zoneActive: true, selectedZoneId: 99, run })
  assert.equal(composedOther.some((s) => s.analysisParked), false)
})

test('레이아웃 polygon: 0~1 정규화 좌표를 reference_width/height로 변환하고, 없으면 가짜 좌표를 만들지 않는다', () => {
  assert.equal(resolveLayoutGeometry(null), null)
  assert.equal(resolveLayoutGeometry({ seats: [{ seat_id: 101 }] }), null)

  const geo = resolveLayoutGeometry({
    zone_id: 12,
    reference_width: 1280,
    reference_height: 720,
    seats: [{ seat_id: 101, seat_no: 'A-01', polygon: [[0.1, 0.25], [0.2, 0.25], [0.2, 0.5], [0.1, 0.5]] }],
  })
  assert.equal(geo.width, 1280)
  assert.equal(geo.height, 720)
  assert.equal(geo.isNormalized, true)
  assert.deepEqual(geo.seats[0].polygon[0], [128, 180])
  assert.equal(geo.seats[0].seat_id, '101')
})

test('저장 조건 판정: 운영 주차기록 조건과 OCR 실패 분석 이력 저장을 구별한다', () => {
  const seats = [
    { seatId: 101, active: true, occupancyStatus: 'EMPTY' },
    { seatId: 102, active: false, occupancyStatus: 'EMPTY' },
  ]
  const partialRun = applySnapshot(initialRun(), {
    session_id: SID,
    zone_id: 12,
    status: 'PARTIAL',
    last_event_seq: 10,
    vehicles: [
      { entry_order: 1, analysis_vehicle_id: 'OK1', plate: '12가3456', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'PARKED', seat_ids: [101], latest_version: 2 },
      { entry_order: 2, analysis_vehicle_id: 'OCR', plate: null, ocr_status: 'OCR_ERROR', match_status: 'OCR_ERROR', parking_status: 'PARKED', seat_ids: [101], latest_version: 1 },
      { entry_order: 3, analysis_vehicle_id: 'MULTI', plate: '55다1111', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'PARKED', seat_ids: [101, 102], latest_version: 1 },
      { entry_order: 4, analysis_vehicle_id: 'INACT', plate: '66라2222', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'PARKED', seat_ids: [102], latest_version: 1 },
      { entry_order: 5, analysis_vehicle_id: 'WRONG', plate: '77마3333', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'WRONG_PARKING', seat_ids: [101], latest_version: 1 },
    ],
  })

  // 분석 중에는 조건 충족 차량도 비활성화
  const runningRun = { ...partialRun, finalStatus: null, status: 'streaming' }
  assert.equal(evaluateSaveEligibility(partialRun.vehicles['v:OK1'], runningRun, { zoneSeats: seats }).allowed, false)

  // PARTIAL 종료 후 개별 조건 검증
  const okRes = evaluateSaveEligibility(partialRun.vehicles['v:OK1'], partialRun, { zoneSeats: seats })
  assert.equal(okRes.allowed, true)
  assert.equal(okRes.expectedVersion, 2)
  // OCR 실패도 같은 실제 API로 분석 이력 저장을 요청한다. 운영 점유 저장과 구분한다.
  const ocrSave = evaluateSaveEligibility(partialRun.vehicles['v:OCR'], partialRun, { zoneSeats: seats })
  assert.equal(ocrSave.allowed, true)
  assert.equal(evaluateSaveEligibility(partialRun.vehicles['v:MULTI'], partialRun, { zoneSeats: seats }).allowed, false)
  assert.equal(evaluateSaveEligibility(partialRun.vehicles['v:INACT'], partialRun, { zoneSeats: seats }).allowed, false)
  assert.equal(evaluateSaveEligibility(partialRun.vehicles['v:WRONG'], partialRun, { zoneSeats: seats }).allowed, false)
})

/* ───────── 4. 전역 스토어 통합 시나리오 (구역 전환 / 페이지 이탈·복귀 / 저장·점유 반영 / 재시작) ───────── */

test('스토어: 빠른 구역 전환 시 이전 응답이 새 선택을 덮지 않는다', async () => {
  const first = deferred()
  const second = deferred()
  const store = createWookAnalysisStore({
    getParkingSeats: (zoneId) => (Number(zoneId) === 10 ? first.promise : second.promise),
  })

  const p1 = store.loadZoneSeats(10)
  const p2 = store.loadZoneSeats(20)
  assert.equal(store.getSnapshot().zoneSeats.zoneId, '20')
  assert.equal(store.getSnapshot().zoneSeats.status, 'loading')

  // 두 번째 구역 응답 먼저 도착 -> 반영
  second.resolve([{ seatId: 201, zoneId: 20, seatNo: 'B-01', active: true, occupancyStatus: 'EMPTY' }])
  await p2
  assert.equal(store.getSnapshot().zoneSeats.zoneId, '20')
  assert.deepEqual(store.getSnapshot().zoneSeats.seats.map((s) => s.seatId), [201])

  // 첫 번째 구역 응답이 뒤늦게 도착해도 새 선택(20)을 덮지 않는다
  first.resolve([{ seatId: 101, zoneId: 10, seatNo: 'A-01', active: true, occupancyStatus: 'OCCUPIED' }])
  await p1
  assert.equal(store.getSnapshot().zoneSeats.zoneId, '20')
  assert.deepEqual(store.getSnapshot().zoneSeats.seats.map((s) => s.seatId), [201])
})

test('스토어: 업로드 중 페이지 이동 → latest=204 무시 → 접수·분석 지속 → 복귀·결과 복원 → 차량 저장 및 점유 반영 → Spring 재시작', async () => {
  const uploadGate = deferred()
  const streamGate = deferred()
  let createdRequest = null
  let latestResponse = null
  let savedSeatOccupied = false
  let occupancyNotifications = 0
  let streamCalls = 0

  const store = createWookAnalysisStore({
    createObjectURL: () => 'blob:preview',
    revokeObjectURL: () => {},
    createAnalysisSession: async (opts) => {
      createdRequest = opts
      return uploadGate.promise
    },
    getLatestAnalysisSession: async () => latestResponse,
    getAnalysisRecords: async () => savedSeatOccupied ? [{
      analysis_record_id: 9001, analysis_vehicle_id: 'V1', record_id: 5001,
      plate_number: '12가3456', save_status: 'SAVED', latest_version: 2,
      seat_ids: [101], seat_nos: ['A-01'],
    }] : [],
    getAnalysisSession: async (sessionId) => ({
      session_id: sessionId,
      server_instance_id: 'srv-1',
      branch_id: 3,
      zone_id: 12,
      status: 'COMPLETED',
      last_event_seq: 4,
      metrics: { analysis_elapsed_ms: 4210 },
      vehicles: [
        {
          entry_order: 1,
          analysis_vehicle_id: 'V1',
          initial_track_id: '11',
          plate: '12가3456',
          ocr_status: 'OK',
          match_status: 'MATCHED',
          parking_status: 'PARKED',
          seat_ids: [101],
          seat_nos: ['A-01'],
          latest_version: 2,
        },
      ],
    }),
    followSession: async (sessionId, { onEvent }) => {
      streamCalls += 1
      await streamGate.promise
      onEvent({ session_id: sessionId, event_seq: 1, source: 'parking', type: 'vehicle_entered', data: { entry_order: 1, analysis_vehicle_id: 'V1', initial_track_id: '11' } })
      onEvent({ session_id: sessionId, event_seq: 2, source: 'parking', type: 'parking_changed', data: { analysis_vehicle_id: 'V1', version: 2, parking_status: 'PARKED', seat_ids: [101], seat_nos: ['A-01'] } })
      onEvent({ session_id: sessionId, event_seq: 3, source: 'spring', type: 'match_result', data: { entry_order: 1, analysis_vehicle_id: 'V1', plate: '12가3456', ocr_status: 'OK', match_status: 'MATCHED' } })
      onEvent({ session_id: sessionId, event_seq: 4, source: 'spring', type: 'complete', data: { status: 'COMPLETED', metrics: { analysis_elapsed_ms: 4210 } } })
      return { lastSeq: 4 }
    },
    saveAnalysisVehicle: async (sessionId, vehicleId, expectedVersion) => {
      assert.equal(sessionId, 'sess-live')
      assert.equal(vehicleId, 'V1')
      assert.equal(expectedVersion, 2)
      savedSeatOccupied = true
      return {
        session_id: sessionId,
        analysis_vehicle_id: vehicleId,
        saved_version: 2,
        record_id: 5001,
        save_status: 'SAVED',
        zone_id: 12,
        seat: { seat_id: 101, seat_no: 'A-01', occupancy_status: 'OCCUPIED' },
      }
    },
    getParkingSeats: async () => [
      { seatId: 101, zoneId: 12, seatNo: 'A-01', seatType: 'NORMAL', active: true, occupancyStatus: savedSeatOccupied ? 'OCCUPIED' : 'EMPTY' },
    ],
    notifyParkingOccupancyChanged: () => { occupancyNotifications += 1 },
  })

  // 1) 구역 선택 + 영상 선택 + 분석 시작 (기본 execution=parallel, persist=false)
  store.setSelection({ floorId: '1', zoneId: '12', parkingEngine: 'slot' })
  await store.loadZoneSeats('12')
  store.setVideoFile('plate', { name: 'plate.mp4', size: 1000 })
  store.setVideoFile('parking', { name: 'parking.mp4', size: 2000 })

  const unsubView = store.subscribe(() => {})
  const startPromise = store.startAnalysis({ adminId: 7, branchId: 3, zoneId: '12', parkingEngine: 'slot' })
  assert.equal(store.getSnapshot().run.status, 'uploading')
  assert.equal(store.getSnapshot().busy, true)
  assert.equal(createdRequest.execution, 'parallel')
  assert.equal(createdRequest.persist, false)
  assert.equal(createdRequest.parkingEngine, 'slot')

  // 2) 업로드 중 다른 페이지로 이동 (뷰 구독 해제) & 복귀 시 latest=204가 와도 업로드를 덮어쓰지 않음
  unsubView()
  latestResponse = null
  await store.syncWithServer({ adminId: 7, branchId: 3 })
  assert.equal(store.getSnapshot().run.status, 'uploading')

  // 3) 백그라운드에서 202 접수 완료 -> 스트림 자동 시작 -> 완료
  uploadGate.resolve({ sessionId: 'sess-live', status: 'ACCEPTED', serverInstanceId: 'srv-1', httpStatus: 202 })
  await startPromise
  assert.equal(store.getSnapshot().run.sessionId, 'sess-live')
  assert.equal(streamCalls, 1)

  streamGate.resolve()
  await flush()
  await flush()
  assert.equal(store.getSnapshot().run.status, 'completed')
  assert.equal(finalAnalysisElapsedMs(store.getSnapshot().run), 4210)
  assert.equal(store.getSnapshot().busy, false)

  // 4) 차량 저장 -> /get_seats 재조회로 101번 칸 OCCUPIED 확인 + 공통 점유 알림 발송
  await store.saveVehicle('V1', 2)
  assert.equal(store.getSnapshot().run.vehicles['v:V1'].record.record_id, 5001)
  assert.equal(store.getSnapshot().zoneSeats.seats[0].occupancyStatus, 'OCCUPIED')
  assert.equal(store.getSnapshot().records.items[0].record_id, 5001)
  assert.equal(occupancyNotifications, 1)

  // 5) Spring 재시작 후 latest=204 -> 임시 분석 결과는 비워지지만, 저장된 운영 점유(OCCUPIED)는 DB에서 그대로 유지된다
  latestResponse = null
  await store.syncWithServer({ adminId: 7, branchId: 3 })
  assert.equal(store.getSnapshot().run.sessionId, null)
  assert.equal(Object.keys(store.getSnapshot().run.vehicles).length, 0)
  const seatsAfterRestart = await store.loadZoneSeats('12', { force: true })
  assert.equal(seatsAfterRestart[0].occupancyStatus, 'OCCUPIED')
})

test('스토어: 최신 결과 한 개 유지·교체, server_instance_id 변경 격리, 로그아웃 정리를 보장한다', async () => {
  let latestSnapshot = {
    session_id: 'sess-old',
    server_instance_id: 'srv-1',
    branch_id: 3,
    zone_id: 12,
    status: 'COMPLETED',
    last_event_seq: 3,
    metrics: { analysis_elapsed_ms: 1500 },
    vehicles: [{ entry_order: 1, analysis_vehicle_id: 'OLD', plate: '11가1111', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'PARKED', seat_ids: [101], latest_version: 1 }],
  }
  const store = createWookAnalysisStore({
    getLatestAnalysisSession: async () => latestSnapshot,
  })

  await store.syncWithServer({ adminId: 7, branchId: 3 })
  assert.deepEqual(Object.keys(store.getSnapshot().run.vehicles), ['v:OLD'])

  // server_instance_id가 바뀐 새 세션 스냅샷이 오면 이전 차량(OLD)을 섞지 않고 교체한다
  latestSnapshot = {
    session_id: 'sess-new',
    server_instance_id: 'srv-2',
    branch_id: 3,
    zone_id: 12,
    status: 'COMPLETED',
    last_event_seq: 2,
    metrics: { analysis_elapsed_ms: 900 },
    vehicles: [{ entry_order: 1, analysis_vehicle_id: 'NEW', plate: '22나2222', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'PARKED', seat_ids: [102], latest_version: 1 }],
  }
  await store.syncWithServer({ adminId: 7, branchId: 3 })
  assert.equal(store.getSnapshot().run.sessionId, 'sess-new')
  assert.equal(store.getSnapshot().run.serverInstanceId, 'srv-2')
  assert.deepEqual(Object.keys(store.getSnapshot().run.vehicles), ['v:NEW'])

  // 로그아웃(reset) 시 다른 사용자에게 이전 결과가 노출되지 않도록 초기화된다
  store.reset()
  assert.equal(store.getSnapshot().run.sessionId, null)
  assert.equal(store.getSnapshot().scopeKey, null)
  assert.deepEqual(store.getSnapshot().run.vehicles, {})
})

test('스토어: 차량 저장 409 충돌 시 최신 snapshot과 주차면을 재조회하고 실패를 숨기지 않는다', async () => {
  let snapshotFetches = 0
  let seatFetches = 0
  const store = createWookAnalysisStore({
    getLatestAnalysisSession: async () => ({
      session_id: 'sess-c',
      server_instance_id: 'srv-1',
      branch_id: 3,
      zone_id: 12,
      status: 'COMPLETED',
      last_event_seq: 2,
      vehicles: [{ entry_order: 1, analysis_vehicle_id: 'V1', plate: '12가3456', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'PARKED', seat_ids: [101], latest_version: 2 }],
    }),
    saveAnalysisVehicle: async () => {
      throw httpError(409, { status: 409, error: 'CONFLICT', message: '이미 다른 차량이 점유 중입니다.' }, '/sessions/sess-c/vehicles/V1/save', { context: 'save' })
    },
    getAnalysisSession: async () => {
      snapshotFetches += 1
      return {
        session_id: 'sess-c',
        server_instance_id: 'srv-1',
        branch_id: 3,
        zone_id: 12,
        status: 'COMPLETED',
        last_event_seq: 3,
        vehicles: [{ entry_order: 1, analysis_vehicle_id: 'V1', plate: '12가3456', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'PARKED', seat_ids: [101], latest_version: 3 }],
      }
    },
    getParkingSeats: async () => {
      seatFetches += 1
      return [{ seatId: 101, zoneId: 12, seatNo: 'A-01', active: true, occupancyStatus: 'OCCUPIED' }]
    },
  })

  await store.syncWithServer({ adminId: 7, branchId: 3 })
  await store.loadZoneSeats('12')
  const prevSeatFetches = seatFetches
  await store.saveVehicle('V1', 2)

  assert.equal(snapshotFetches, 1)
  assert.equal(seatFetches, prevSeatFetches + 1)
  assert.match(store.getSnapshot().run.vehicles['v:V1'].saveError, /이미 다른 차량이 점유 중/)
  assert.equal(store.getSnapshot().run.vehicles['v:V1'].latestVersion, 3)
})

/* 독립 소스, 실제 저장·취소 및 지연 응답 회귀 검증 */

function liveRun() {
  return runReducer(runReducer(initialRun(), {
    type: 'start', config: { zoneId: 12, execution: 'parallel', persist: false },
  }), { type: 'accepted', sessionId: SID })
}

const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json' },
})

test('실제 multipart: 두 영상을 하나의 POST에 담고 parallel/persist=false를 전송한다', async (t) => {
  const original = globalThis.XMLHttpRequest
  const requests = []
  globalThis.XMLHttpRequest = class {
    upload = {}
    headers = {}
    open(method, url) { this.method = method; this.url = url }
    setRequestHeader(name, value) { this.headers[name] = value }
    send(body) {
      requests.push({ method: this.method, url: this.url, body, headers: this.headers })
      this.status = 202
      this.responseText = JSON.stringify({ session_id: SID, status: 'ACCEPTED' })
      this.onload()
    }
  }
  t.after(() => {
    if (original === undefined) delete globalThis.XMLHttpRequest
    else globalThis.XMLHttpRequest = original
  })
  const result = await createAnalysisSession({
    plateVideo: new Blob(['plate-video'], { type: 'video/mp4' }),
    parkingVideo: new Blob(['parking-video'], { type: 'video/mp4' }),
    zoneId: 12, parkingEngine: 'slot', execution: 'parallel', persist: false,
  })
  assert.equal(result.sessionId, SID)
  assert.equal(requests.length, 1)
  const request = requests[0]
  assert.equal(request.method, 'POST')
  assert.match(request.url, /^\/api\/admin\/wook-analysis\/v2\/sessions$/)
  assert.deepEqual([...request.body.keys()], ['plateVideo', 'parkingVideo', 'zoneId', 'parkingEngine', 'execution', 'persist'])
  assert.equal(await request.body.get('plateVideo').text(), 'plate-video')
  assert.equal(await request.body.get('parkingVideo').text(), 'parking-video')
  assert.equal(request.body.get('execution'), 'parallel')
  assert.equal(request.body.get('persist'), 'false')
  assert.equal(request.headers['Content-Type'], undefined)
})

test('독립 결과: 같은 entry_order만으로 연결하지 않고 Spring detection_id 매칭 후에만 합친다', () => {
  let run = liveRun()
  run = runReducer(run, { type: 'event', event: ev('plate_result', {
    detection_id: 'D-1', entry_order: 1, plate: '12가3456', ocr_status: 'OK',
  }, { source: 'plate' }) })
  assert.equal(analysisRows(run).length, 1)
  assert.equal(plateCell(analysisRows(run)[0])[0], '12가3456')

  run = runReducer(run, { type: 'event', event: ev('parking_changed', {
    entry_order: 1, analysis_vehicle_id: 'V-other', version: 1,
    parking_status: 'PARKED', seat_ids: [102], seat_nos: ['B-02'],
  }, { source: 'parking' }) })
  assert.equal(analysisRows(run).length, 2)
  assert.equal(run.vehicles['v:V-other'].match, null)
  let seats = composeZoneSeats([{ seatId: 101, active: true }, { seatId: 102, active: true }], { selectedZoneId: 12, run })
  assert.equal(seats[0].analysisParked, false)
  assert.equal(seats[1].analysisParked, true)
  assert.equal(seats[1].analysisLabel, '매칭 대기')

  run = runReducer(run, { type: 'event', event: ev('match_result', {
    detection_id: 'D-1', analysis_vehicle_id: 'V-other', plate: '12가3456',
    ocr_status: 'OK', match_status: 'MATCHED',
  }) })
  assert.equal(analysisRows(run).length, 1)
  assert.equal(plateCell(analysisRows(run)[0])[0], '12가3456')
  run = runReducer(run, { type: 'event', event: ev('parking_changed', {
    analysis_vehicle_id: 'V-other', version: 2, parking_status: 'PARKED', seat_ids: [101],
  }, { source: 'parking' }) })
  assert.equal(analysisRows(run).length, 1)
  seats = composeZoneSeats([{ seatId: 101, active: true }, { seatId: 102, active: true }], { selectedZoneId: 12, run })
  assert.equal(seats[0].analysisParked, true)
  assert.equal(seats[0].analysisLabel, '12가3456')
  assert.equal(seats[1].analysisParked, false)
})

test('OCR 실패·개별 오류 이후 정상 차량을 계속 반영하고 동일 탐지 실패 알림은 한 번만 남긴다', () => {
  let run = liveRun()
  const failure = ev('plate_result', { detection_id: 'D-fail', entry_order: 1, plate: null, ocr_status: 'OCR_ERROR' }, { source: 'plate' })
  for (const event of [failure, failure, { ...failure, event_seq: ++seqCounter },
    ev('error', { fatal: false, message: '이 차량 처리 실패' }, { source: 'parking' }),
    ev('match_result', { detection_id: 'D-fail', analysis_vehicle_id: 'V-fail', plate: null, ocr_status: 'OCR_ERROR', match_status: 'OCR_ERROR' }),
    ev('parking_changed', { analysis_vehicle_id: 'V-fail', version: 1, parking_status: 'PARKED', seat_ids: [101] }, { source: 'parking' }),
    ev('plate_result', { detection_id: 'D-ok', entry_order: 2, plate: '34나5678', ocr_status: 'OK' }, { source: 'plate' }),
    ev('parking_changed', { analysis_vehicle_id: 'V-ok', version: 1, parking_status: 'PARKED', seat_ids: [102] }, { source: 'parking' }),
    ev('match_result', { detection_id: 'D-ok', analysis_vehicle_id: 'V-ok', plate: '34나5678', ocr_status: 'OK', match_status: 'MATCHED' }),
  ]) run = runReducer(run, { type: 'event', event })
  run = applySnapshot(run, {
    session_id: SID, zone_id: 12, status: 'COMPLETED', last_event_seq: seqCounter,
    plates: [{ detection_id: 'D-fail', entry_order: 1, plate: null, ocr_status: 'OCR_ERROR', matched: true, matched_analysis_vehicle_id: 'V-fail' }],
    vehicles: [{ analysis_vehicle_id: 'V-fail', plate: null, ocr_status: 'OCR_ERROR', match_status: 'OCR_ERROR', parking_status: 'PARKED', seat_ids: [101], latest_version: 1 }],
  })
  assert.equal(analysisRows(run).length, 2)
  assert.equal(plateCell(run.vehicles['v:V-fail'])[0], '인식실패')
  assert.equal(run.vehicles['v:V-fail'].match.plate, null)
  assert.equal(plateCell(run.vehicles['v:V-ok'])[0], '34나5678')
  const seats = composeZoneSeats([{ seatId: 101, active: true }, { seatId: 102, active: true }], { selectedZoneId: 12, run })
  assert.equal(seats[0].analysisLabel, '인식실패')
  assert.equal(seats[1].analysisLabel, '34나5678')
  assert.equal(run.summaryEvents.filter((item) => /인식실패|인식 실패|OCR 실패/.test(item.text)).length, 1)
})

test('서로 다른 OCR 실패 탐지·차량을 각각 유지한다', () => {
  let run = liveRun()
  for (let i = 1; i <= 2; i += 1) {
    run = runReducer(run, { type: 'event', event: ev('plate_result', {
      detection_id: `D-${i}`, entry_order: i, plate: null, ocr_status: 'OCR_ERROR',
    }, { source: 'plate' }) })
  }
  assert.equal(analysisRows(run).length, 2)
  for (let i = 1; i <= 2; i += 1) {
    run = runReducer(run, { type: 'event', event: ev('match_result', {
      detection_id: `D-${i}`, analysis_vehicle_id: `V-${i}`, plate: null, ocr_status: 'OCR_ERROR', match_status: 'OCR_ERROR',
    }) })
  }
  assert.equal(analysisRows(run).length, 2)
  assert.equal(Object.keys(run.vehicles).length, 2)
})

test('소스 실패는 다른 소스 수신을 막지 않고 최종 완료나 재동기화로 성공 상태로 바뀌지 않는다', () => {
  let run = liveRun()
  for (const event of [
    ev('error', { stage: 'plate', fatal: true, message: '번호판 소스 실패' }),
    ev('parking_changed', { analysis_vehicle_id: 'V-next', version: 1, parking_status: 'PARKED', seat_ids: [101] }, { source: 'parking' }),
    ev('source_complete', { status: 'COMPLETED' }, { source: 'parking' }),
    ev('complete', { status: 'PARTIAL' }),
  ]) run = runReducer(run, { type: 'event', event })
  assert.equal(run.sources.plate.state, 'error')
  assert.equal(run.sources.parking.state, 'done')
  assert.equal(Object.keys(run.vehicles).length, 1)
  assert.equal(run.finalStatus, 'PARTIAL')
  run = applySnapshot(run, { session_id: SID, zone_id: 12, status: 'PARTIAL', last_event_seq: seqCounter,
    plate_status: 'FAILED', parking_status: 'COMPLETED', plate_completed: false, parking_completed: true })
  assert.equal(run.sources.plate.state, 'error')
  assert.equal(run.sources.parking.state, 'done')
  run = applySnapshot(run, { session_id: SID, zone_id: 12, status: 'RUNNING', last_event_seq: seqCounter - 1,
    plate_status: 'RUNNING', parking_status: 'RUNNING' })
  assert.equal(run.finalStatus, 'PARTIAL')
  assert.equal(run.sources.plate.state, 'error')
  assert.equal(run.sources.parking.state, 'done')
})

test('API records 조회와 cancel은 Spring 경로를 사용하고 누락된 구현·불완전 저장을 성공으로 처리하지 않는다', async () => {
  const records = await getAnalysisRecords(SID, { fetchImpl: async (url, init) => {
    assert.match(url, /\/sessions\/sess-1\/records$/)
    assert.equal(init.method, 'GET')
    assert.equal(init.credentials, 'include')
    return jsonResponse({ session_id: SID, records: [{ analysis_vehicle_id: 'V1', analysis_record_id: 10, save_status: 'LOG_ONLY' }] })
  } })
  assert.equal(records[0].save_status, 'LOG_ONLY')
  await cancelAnalysisSession(SID, { fetchImpl: async (url, init) => {
    assert.match(url, /\/sessions\/sess-1\/cancel$/)
    assert.equal(init.method, 'POST')
    assert.equal(init.credentials, 'include')
    return jsonResponse({ session_id: SID, status: 'CANCELED', canceled: true })
  } })
  await assert.rejects(cancelAnalysisSession(SID, { fetchImpl: async () => jsonResponse({ message: 'No static resource /cancel' }, 404) }),
    (error) => error.code === 'ENDPOINT_NOT_IMPLEMENTED')
  await assert.rejects(cancelAnalysisSession(SID, { fetchImpl: async () => jsonResponse({ session_id: SID, canceled: false, status: 'RUNNING' }) }))
  await assert.rejects(saveAnalysisVehicle(SID, 'V1', 1, { fetchImpl: async () => jsonResponse({ session_id: SID, analysis_vehicle_id: 'V1' }) }))
  const conflict = httpError(409, { session_id: SID, code: 'STALE_VERSION', message: '다른 버전' }, '/save', { context: 'save' })
  assert.equal(conflict.code, 'SAVE_CONFLICT')
})

const seatFixture = () => [{ seatId: 101, zoneId: 12, seatNo: 'A-01', active: true, occupancyStatus: 'EMPTY' }]
const completedFixture = (sessionId = SID, ocrError = false) => ({
  session_id: sessionId, branch_id: 3, zone_id: 12, status: 'COMPLETED', last_event_seq: 3,
  plate_status: 'COMPLETED', parking_status: 'COMPLETED',
  vehicles: [{ analysis_vehicle_id: 'V1', plate: ocrError ? null : '12가3456',
    ocr_status: ocrError ? 'OCR_ERROR' : 'OK', match_status: ocrError ? 'OCR_ERROR' : 'MATCHED',
    parking_status: 'PARKED', seat_ids: [101], seat_nos: ['A-01'], latest_version: 2 }],
})
function fixtureStore(overrides = {}) {
  return createWookAnalysisStore({
    createObjectURL: () => 'blob:fixture', revokeObjectURL: () => {},
    getParkingSeats: async () => seatFixture(), getAnalysisRecords: async () => [],
    getLatestAnalysisSession: async () => completedFixture(),
    getAnalysisSession: async (id) => completedFixture(id),
    cancelAnalysisSession: async (id) => ({ session_id: id, status: 'CANCELED', canceled: true }),
    ...overrides,
  })
}
function pickVideos(store) {
  store.setSelection({ floorId: '1', zoneId: '12', parkingEngine: 'slot' })
  store.setVideoFile('plate', { name: 'plate.mp4' })
  store.setVideoFile('parking', { name: 'parking.mp4' })
}
const startOptions = { adminId: 7, branchId: 3, zoneId: 12, parkingEngine: 'slot' }

test('시작 중복 차단·시작 직전 불변 스냅샷은 완료/DB 저장/주차면 재조회 후에도 유지된다', async () => {
  const upload = deferred()
  const stream = deferred()
  let onEvent
  let creates = 0
  let occupied = false
  const store = fixtureStore({
    getParkingSeats: async () => [{ ...seatFixture()[0], occupancyStatus: occupied ? 'OCCUPIED' : 'EMPTY' }],
    createAnalysisSession: async () => { creates += 1; return upload.promise },
    followSession: async (_id, options) => { onEvent = options.onEvent; await stream.promise },
    saveAnalysisVehicle: async () => {
      occupied = true
      return { session_id: SID, analysis_vehicle_id: 'V1', saved_version: 2, record_id: 700, save_status: 'SAVED', zone_id: 12 }
    },
    getAnalysisRecords: async () => occupied ? [{ analysis_vehicle_id: 'V1', record_id: 700, save_status: 'SAVED' }] : [],
  })
  pickVideos(store)
  const first = store.startAnalysis(startOptions)
  const second = store.startAnalysis(startOptions)
  await flush()
  assert.equal(creates, 1)
  upload.resolve({ sessionId: SID, httpStatus: 202 })
  await Promise.all([first, second])
  const before = store.getSnapshot().run.beforeSeats
  assert.equal(before[0].occupancyStatus, 'EMPTY')
  assert.equal(Object.isFrozen(before), true)
  assert.equal(Object.isFrozen(before[0]), true)
  onEvent(ev('parking_changed', { analysis_vehicle_id: 'V1', version: 2, parking_status: 'PARKED', seat_ids: [101] }, { source: 'parking' }))
  onEvent(ev('match_result', { analysis_vehicle_id: 'V1', plate: '12가3456', ocr_status: 'OK', match_status: 'MATCHED' }))
  onEvent(ev('complete', { status: 'COMPLETED' }))
  stream.resolve()
  await flush()
  await store.saveVehicle('V1', 2)
  assert.equal(store.getSnapshot().run.beforeSeats, before)
  assert.equal(store.getSnapshot().run.beforeSeats[0].occupancyStatus, 'EMPTY')
  assert.equal(store.getSnapshot().zoneSeats.seats[0].occupancyStatus, 'OCCUPIED')
  assert.equal(store.getSnapshot().records.items[0].record_id, 700)
  store.reset()
})

test('저장 중복·커밋 전 성공 표시를 막고 LOG_ONLY 분석 이력을 records API로 재확인한다', async () => {
  const saveGate = deferred()
  let calls = 0
  let committed = false
  let recordReads = 0
  const store = fixtureStore({
    getLatestAnalysisSession: async () => completedFixture(SID, true),
    saveAnalysisVehicle: async (_id, vehicleId, version) => {
      calls += 1
      assert.equal(vehicleId, 'V1')
      assert.equal(version, 2)
      return saveGate.promise
    },
    getAnalysisRecords: async () => {
      recordReads += 1
      return committed ? [{ analysis_record_id: 701, analysis_vehicle_id: 'V1', plate_number: null,
        ocr_status: 'OCR_ERROR', save_status: 'LOG_ONLY', latest_version: 2 }] : []
    },
  })
  await store.syncWithServer(startOptions)
  await store.loadZoneSeats(12)
  const priorReads = recordReads
  const first = store.saveVehicle('V1', 2)
  await store.saveVehicle('V1', 2)
  assert.equal(calls, 1)
  assert.equal(store.getSnapshot().run.vehicles['v:V1'].record, null)
  assert.equal(store.getSnapshot().run.vehicles['v:V1'].saving, true)
  committed = true
  saveGate.resolve({ session_id: SID, analysis_vehicle_id: 'V1', saved_version: 2,
    analysis_record_id: 701, record_id: null, save_status: 'LOG_ONLY' })
  await first
  assert.equal(store.getSnapshot().run.vehicles['v:V1'].record.save_status, 'LOG_ONLY')
  assert.equal(store.getSnapshot().records.items[0].analysis_record_id, 701)
  assert.ok(recordReads > priorReads)
  assert.equal(store.getSnapshot().zoneSeats.seats[0].occupancyStatus, 'EMPTY')
  await store.saveVehicle('V1', 2)
  assert.equal(calls, 1)
})

test('한 행 저장 실패와 불완전 응답을 표시하고 다른 차량 저장은 계속한다', async () => {
  const fixture = completedFixture()
  fixture.vehicles.push({ ...fixture.vehicles[0], analysis_vehicle_id: 'V2' })
  const store = fixtureStore({
    getLatestAnalysisSession: async () => fixture,
    saveAnalysisVehicle: async (_sessionId, vehicleId) => vehicleId === 'V1'
      ? { session_id: SID, analysis_vehicle_id: 'V1', saved_version: 2, save_status: 'SAVED' }
      : { session_id: SID, analysis_vehicle_id: 'V2', saved_version: 2, record_id: 702, save_status: 'SAVED' },
  })
  await store.syncWithServer(startOptions)
  await store.saveVehicle('V1', 2)
  assert.ok(store.getSnapshot().run.vehicles['v:V1'].saveError)
  assert.equal(store.getSnapshot().run.vehicles['v:V1'].record, null)
  await store.saveVehicle('V2', 2)
  assert.equal(store.getSnapshot().run.vehicles['v:V2'].record.record_id, 702)
})

test('세션 생성 중 중지: 늦은 생성 응답의 세션을 실제 취소하고 이벤트·latest 복원을 차단한다', async () => {
  const upload = deferred()
  const cancelGate = deferred()
  const canceled = []
  let subscriptions = 0
  let creates = 0
  const store = fixtureStore({
    createAnalysisSession: async () => { creates += 1; return upload.promise },
    followSession: async () => { subscriptions += 1 },
    cancelAnalysisSession: async (id) => { canceled.push(id); return cancelGate.promise },
    getLatestAnalysisSession: async () => ({ ...completedFixture(), status: 'RUNNING' }),
  })
  pickVideos(store)
  const start = store.startAnalysis(startOptions)
  await flush()
  const stopping = store.cancelAnalysis()
  assert.equal(store.getSnapshot().run.sessionId, null)
  assert.deepEqual(store.getSnapshot().run.vehicles, {})
  assert.equal(store.getSnapshot().cancel.pending, true)
  assert.equal(canceled.length, 0)
  await store.startAnalysis(startOptions)
  assert.equal(creates, 1)
  upload.resolve({ sessionId: SID, httpStatus: 202 })
  await flush()
  assert.deepEqual(canceled, [SID])
  assert.equal(subscriptions, 0)
  assert.equal(store.getSnapshot().run.sessionId, null)
  cancelGate.resolve({ session_id: SID, status: 'CANCELED', canceled: true })
  await Promise.all([start, stopping])
  await store.syncWithServer(startOptions)
  assert.equal(store.getSnapshot().run.sessionId, null)
  assert.equal(store.getSnapshot().cancel.pending, false)
})

test('중지 후 지연 이벤트·records·저장 응답은 초기화된 화면을 채우지 않는다', async () => {
  const stream = deferred()
  const recordGate = deferred()
  const saveGate = deferred()
  let onEvent
  let recordPending = false
  const store = fixtureStore({
    createAnalysisSession: async () => ({ sessionId: SID, httpStatus: 202 }),
    followSession: async (_id, opts) => { onEvent = opts.onEvent; await stream.promise },
    getAnalysisRecords: async () => recordPending ? recordGate.promise : [],
    saveAnalysisVehicle: async () => saveGate.promise,
  })
  pickVideos(store)
  await store.startAnalysis(startOptions)
  onEvent(ev('parking_changed', { analysis_vehicle_id: 'V1', version: 2, parking_status: 'PARKED', seat_ids: [101] }, { source: 'parking' }))
  onEvent(ev('match_result', { analysis_vehicle_id: 'V1', plate: '12가3456', ocr_status: 'OK', match_status: 'MATCHED' }))
  onEvent(ev('complete', { status: 'COMPLETED' }))
  recordPending = true
  const records = store.loadRecords()
  const saving = store.saveVehicle('V1', 2)
  await store.cancelAnalysis()
  onEvent(ev('parking_changed', { analysis_vehicle_id: 'LATE', version: 1, parking_status: 'PARKED', seat_ids: [101] }, { source: 'parking' }))
  onEvent(ev('complete', { status: 'COMPLETED' }))
  recordGate.resolve([{ analysis_vehicle_id: 'V1', record_id: 800 }])
  saveGate.resolve({ session_id: SID, analysis_vehicle_id: 'V1', saved_version: 2, save_status: 'SAVED', record_id: 800 })
  stream.resolve()
  await Promise.all([records, saving])
  await flush()
  const after = store.getSnapshot()
  assert.equal(after.run.sessionId, null)
  assert.deepEqual(after.run.vehicles, {})
  assert.deepEqual(after.run.plates, {})
  assert.deepEqual(after.run.summaryEvents, [])
  assert.equal(after.run.beforeSeats, null)
  assert.deepEqual(after.records.items, [])
})

test('취소 API 실패는 성공으로 숨기지 않고 같은 세션의 서버 취소를 재시도한다', async () => {
  let calls = 0
  const store = fixtureStore({
    cancelAnalysisSession: async (id) => {
      calls += 1
      if (calls === 1) throw httpError(501, { message: 'cancel unsupported' }, '/cancel', { context: 'cancel' })
      return { session_id: id, status: 'CANCELED', canceled: true }
    },
  })
  await store.syncWithServer(startOptions)
  await store.cancelAnalysis()
  assert.match(store.getSnapshot().cancel.error, /서버 분석 중지 실패/)
  assert.equal(store.getSnapshot().run.sessionId, null)
  await store.cancelAnalysis()
  assert.equal(calls, 2)
  assert.equal(store.getSnapshot().cancel.error, '')
})

test('중지 뒤 재시작은 새 세션이고 이전 스트림은 같은 차량 ID가 있어도 새 결과를 덮지 않는다', async () => {
  const streams = new Map()
  const gates = []
  let creates = 0
  const store = fixtureStore({
    createAnalysisSession: async () => ({ sessionId: `new-session-${++creates}`, httpStatus: 202 }),
    followSession: async (id, opts) => {
      streams.set(id, opts)
      const gate = deferred()
      gates.push(gate)
      await gate.promise
    },
  })
  pickVideos(store)
  await store.startAnalysis(startOptions)
  const oldStream = streams.get('new-session-1')
  await store.cancelAnalysis()
  await store.startAnalysis(startOptions)
  const currentStream = streams.get('new-session-2')
  currentStream.onEvent({ ...ev('parking_changed', { analysis_vehicle_id: 'SAME', version: 1, parking_status: 'PARKED', seat_ids: [102] }), session_id: 'new-session-2' })
  oldStream.onEvent({ ...ev('parking_changed', { analysis_vehicle_id: 'SAME', version: 10, parking_status: 'PARKED', seat_ids: [101] }), session_id: 'new-session-1' })
  oldStream.onEvent({ ...ev('complete', { status: 'FAILED' }), session_id: 'new-session-1' })
  assert.equal(creates, 2)
  assert.equal(store.getSnapshot().run.sessionId, 'new-session-2')
  assert.deepEqual(store.getSnapshot().run.vehicles['v:SAME'].parking.seat_ids, ['102'])
  assert.equal(store.getSnapshot().run.finalStatus, null)
  store.reset()
  gates.forEach((gate) => gate.resolve())
})

test('구버전 match_result는 기존 세션 GET으로 Spring의 명시적 연결을 즉시 보강한다', async () => {
  const snapshotGate = deferred()
  const streamGate = deferred()
  let onEvent
  let snapshotReads = 0
  const store = fixtureStore({
    createAnalysisSession: async () => ({ sessionId: SID, httpStatus: 202 }),
    followSession: async (_id, opts) => { onEvent = opts.onEvent; await streamGate.promise },
    getAnalysisSession: async (id) => { assert.equal(id, SID); snapshotReads += 1; return snapshotGate.promise },
  })
  pickVideos(store)
  await store.startAnalysis(startOptions)
  onEvent(ev('plate_result', { entry_order: 7, plate: null, ocr_status: 'OCR_ERROR' }, { source: 'plate' }))
  onEvent(ev('parking_changed', { entry_order: 1, analysis_vehicle_id: 'V1', version: 2, parking_status: 'PARKED', seat_ids: [101] }, { source: 'parking' }))
  assert.equal(analysisRows(store.getSnapshot().run).length, 2)
  onEvent(ev('match_result', { entry_order: 1, analysis_vehicle_id: 'V1', plate: null, ocr_status: 'OCR_ERROR', match_status: 'OCR_ERROR' }))
  assert.equal(snapshotReads, 1)
  snapshotGate.resolve({
    session_id: SID, zone_id: 12, status: 'RUNNING', last_event_seq: seqCounter,
    plates: [{ entry_order: 7, plate: null, ocr_status: 'OCR_ERROR', matched: true, matched_analysis_vehicle_id: 'V1' }],
    vehicles: [{ analysis_vehicle_id: 'V1', entry_order: 1, plate: null, ocr_status: 'OCR_ERROR', match_status: 'OCR_ERROR',
      parking_status: 'PARKED', seat_ids: [101], latest_version: 2 }],
  })
  await flush()
  assert.equal(store.getSnapshot().run.finalStatus, null)
  const rows = analysisRows(store.getSnapshot().run)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].plateResult.entry_order, 7)
  assert.equal(rows[0].analysis_vehicle_id, 'V1')
  assert.equal(plateCell(rows[0])[0], '인식실패')
  store.reset()
  streamGate.resolve()
})

test('중지와 서버 완료가 경합하면 이미 종료된 상태를 명시하고 재시작을 막지 않는다', async () => {
  const store = fixtureStore({
    cancelAnalysisSession: async (id) => ({ session_id: id, status: 'COMPLETED', canceled: false }),
  })
  await store.syncWithServer(startOptions)
  await store.cancelAnalysis()
  assert.equal(store.getSnapshot().run.sessionId, null)
  assert.equal(store.getSnapshot().cancel.error, '')
  assert.match(store.getSnapshot().cancel.notice, /이미 종료/)
  assert.equal(store.getSnapshot().busy, false)
})

test('번호판 단독 미매칭도 Spring 탐지 참조를 받아 표시하고 같은 정상 번호판의 다른 차량을 합치지 않는다', () => {
  let run = liveRun()
  for (let i = 1; i <= 2; i += 1) {
    run = runReducer(run, { type: 'event', event: ev('plate_result', {
      detection_id: `SAME-${i}`, entry_order: i, plate: '12가3456', ocr_status: 'OK',
    }, { source: 'plate' }) })
  }
  run = runReducer(run, { type: 'event', event: ev('match_result', {
    detection_id: 'SAME-1', analysis_vehicle_id: null, plate: '12가3456', ocr_status: 'OK', match_status: 'UNMATCHED',
  }) })
  const rows = analysisRows(run)
  assert.equal(rows.length, 2)
  assert.equal(rows.find((row) => row.plateResult.detection_id === 'SAME-1').match.match_status, 'UNMATCHED')
  assert.equal(rows.find((row) => row.plateResult.detection_id === 'SAME-2').match, null)
  const final = applySnapshot(run, {
    session_id: SID, zone_id: 12, status: 'COMPLETED', last_event_seq: seqCounter,
    plates: [{ detection_id: 'SAME-2', entry_order: 2, plate: '12가3456', ocr_status: 'OK', matched: false }],
  })
  assert.equal(analysisRows(final).find((row) => row.plateResult.detection_id === 'SAME-2').match.match_status, 'UNMATCHED')
})

test('화면 렌더링: 독립 결과·주차면 문구·전후 비교·DB 분석 이력 상태가 실제 컴포넌트에 보인다', async () => {
  const [{ createServer }, React, { renderToStaticMarkup }] = await Promise.all([
    import('vite'), import('react'), import('react-dom/server'),
  ])
  const server = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' })
  try {
    const { default: WookAnalysisPageV2, VehicleResults, ZoneSeatsPanel, ParkingRecordsPanel, PreSaveAnalysisLogsPanel } = await server.ssrLoadModule('/src/pages/WookAnalysisPageV2.jsx')
    const { MemoryRouter } = await import('react-router-dom')
    const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props))

    const pageHtml = renderToStaticMarkup(
      React.createElement(MemoryRouter, null, React.createElement(WookAnalysisPageV2)),
    )
    assert.match(pageHtml, /차량 객체 유지 시간 \(초\)/)
    assert.match(pageHtml, /번호판 분석 프레임 간격/)
    assert.match(pageHtml, /번호판 추적 유실 허용 프레임/)
    assert.match(pageHtml, /차량당 최대 OCR 시도 횟수/)
    assert.match(pageHtml, /저장 전 분석 로그/)
    const seats = [...seatFixture(), { ...seatFixture()[0], seatId: 102, seatNo: 'A-02' }, { ...seatFixture()[0], seatId: 103, seatNo: 'A-03' }]
    const zoneSeats = { zoneId: '12', status: 'loaded', seats, error: '' }
    const common = { zoneSeats, floorActive: true, zoneActive: true, selectedZoneId: 12, onSave() {} }
    let run = liveRun()
    run = runReducer(run, { type: 'event', event: ev('plate_result', {
      detection_id: 'D-alone', entry_order: 1, plate: '12가3456', ocr_status: 'OK',
    }, { source: 'plate' }) })
    const plateOnly = render(VehicleResults, { ...common, run })
    assert.match(plateOnly, /12가3456/)
    assert.match(plateOnly, /D-alone/)
    assert.match(plateOnly, /번호판 분석/)
    assert.match(plateOnly, /주차 분석/)
    assert.equal((plateOnly.match(/class="wa2-vrow"/g) ?? []).length, 1)

    run = runReducer(liveRun(), { type: 'event', event: ev('parking_changed', {
      analysis_vehicle_id: 'V-parking', version: 1, parking_status: 'PARKED', seat_ids: [103], seat_nos: ['A-03'],
    }, { source: 'parking' }) })
    const parkingOnly = render(VehicleResults, { ...common, run })
    assert.match(parkingOnly, /V-parking/)
    assert.match(parkingOnly, /A-03/)
    assert.match(parkingOnly, /매칭 대기/)
    assert.equal((parkingOnly.match(/class="wa2-vrow"/g) ?? []).length, 1)
    const waitingSeats = render(ZoneSeatsPanel, { run, zoneSeats, floor: { floorName: '1층', active: true }, zone: { zoneId: 12, zoneName: 'A', active: true } })
    assert.match(waitingSeats, /매칭 대기/)

    run = runReducer(run, { type: 'event', event: ev('match_result', {
      analysis_vehicle_id: 'V-parking', plate: null, ocr_status: 'OCR_ERROR', match_status: 'OCR_ERROR',
    }) })
    run = runReducer(run, { type: 'event', event: ev('parking_changed', {
      analysis_vehicle_id: 'V-normal', version: 1, parking_status: 'PARKED', seat_ids: [101], seat_nos: ['A-01'],
    }, { source: 'parking' }) })
    run = runReducer(run, { type: 'event', event: ev('match_result', {
      analysis_vehicle_id: 'V-normal', plate: '34나5678', ocr_status: 'OK', match_status: 'MATCHED',
    }) })
    run = runReducer(run, { type: 'event', event: ev('complete', { status: 'PARTIAL' }) })
    run = { ...run, beforeSeats: Object.freeze(seats.map((seat) => Object.freeze({ ...seat }))), beforeZoneId: '12' }
    const compared = render(ZoneSeatsPanel, { run, zoneSeats, floor: { floorName: '1층', active: true }, zone: { zoneId: 12, zoneName: 'A', active: true } })
    assert.match(compared, /분석 전/)
    assert.match(compared, /분석 후/)
    assert.match(compared, /인식실패/)
    assert.match(compared, /34나5678/)
    assert.match(compared, /부분/)
    assert.match(compared, /is-free/)

    const history = render(ParkingRecordsPanel, { ...common, run, onReload() {}, records: {
      sessionId: SID, status: 'loaded', error: '',
      items: [{ analysis_vehicle_id: 'V-parking', analysis_record_id: 900, plate_number: null,
        ocr_status: 'OCR_ERROR', save_status: 'LOG_ONLY', seat_ids: [103], seat_nos: ['A-03'] }],
    } })
    assert.match(history, /analysis_vehicle_id/)
    assert.match(history, /V-parking/)
    assert.match(history, /인식실패/)
    assert.match(history, /분석 이력 DB 확인/)
    assert.match(history, /A-03/)

    const preLogsHtml = render(PreSaveAnalysisLogsPanel, { run })
    assert.match(preLogsHtml, /인식실패/)
    assert.match(preLogsHtml, /34나5678/)
    assert.match(preLogsHtml, /저장 전 \(미저장\)/)
  } finally {
    await server.close()
  }
})

/* ───────── 5. 차량 유지 시간 + 번호판 3개 프레임 옵션 + 저장 전 분석 로그 + 명시적 초기화 ───────── */

test('번호판 매칭 분석 옵션 검증: 미입력 생략, 소수/정수 허용 범위, 범위 밖·0·음수·NaN·Infinity 차단', async (t) => {
  const empty = validateV2AnalysisOptions({ vehicleRetentionSec: '', plateFrameStep: ' ', plateLostFrames: '', plateMaxOcrRuns: '' })
  assert.equal(empty.valid, true)
  assert.deepEqual(empty.payload, {})

  const valid = validateV2AnalysisOptions({ vehicleRetentionSec: '2.4', plateFrameStep: '3', plateLostFrames: '20', plateMaxOcrRuns: '12' })
  assert.equal(valid.valid, true)
  assert.deepEqual(valid.payload, {
    vehicleRetentionSec: 2.4,
    plateFrameStep: 3,
    plateLostFrames: 20,
    plateMaxOcrRuns: 12,
  })

  // 경계값 확인
  assert.equal(validateV2AnalysisOptions({ vehicleRetentionSec: '1.2', plateFrameStep: '1', plateLostFrames: '1', plateMaxOcrRuns: '1' }).valid, true)
  assert.equal(validateV2AnalysisOptions({ vehicleRetentionSec: '3', plateFrameStep: '30', plateLostFrames: '120', plateMaxOcrRuns: '60' }).valid, true)

  // 오류값 확인
  for (const bad of [
    { vehicleRetentionSec: '0' },
    { vehicleRetentionSec: '-1.2' },
    { vehicleRetentionSec: '1.1' },
    { vehicleRetentionSec: '3.1' },
    { vehicleRetentionSec: 'NaN' },
    { vehicleRetentionSec: 'Infinity' },
    { plateFrameStep: '0' },
    { plateFrameStep: '31' },
    { plateFrameStep: '2.5' },
    { plateLostFrames: '0' },
    { plateLostFrames: '121' },
    { plateMaxOcrRuns: '0' },
    { plateMaxOcrRuns: '61' },
  ]) {
    const res = validateV2AnalysisOptions(bad)
    assert.equal(res.valid, false, `expected invalid for ${JSON.stringify(bad)}`)
  }

  // 실제 multipart 전송 필드 검증
  const original = globalThis.XMLHttpRequest
  const requests = []
  globalThis.XMLHttpRequest = class {
    upload = {}
    headers = {}
    open(method, url) { this.method = method; this.url = url }
    setRequestHeader(name, value) { this.headers[name] = value }
    send(body) {
      requests.push(body)
      this.status = 202
      this.responseText = JSON.stringify({
        session_id: SID,
        status: 'ACCEPTED',
        analysisOptions: { vehicleRetentionSec: 2.4, plateFrameStep: 3, plateLostFrames: 20, plateMaxOcrRuns: 10 },
      })
      this.onload()
    }
  }
  t.after(() => {
    if (original === undefined) delete globalThis.XMLHttpRequest
    else globalThis.XMLHttpRequest = original
  })

  const accepted = await createAnalysisSession({
    plateVideo: new Blob(['p'], { type: 'video/mp4' }),
    parkingVideo: new Blob(['k'], { type: 'video/mp4' }),
    zoneId: 12,
    parkingEngine: 'geometry',
    execution: 'parallel',
    persist: false,
    vehicleRetentionSec: 2.4,
    plateFrameStep: 3,
    plateLostFrames: 20,
    plateMaxOcrRuns: 10,
  })
  assert.equal(requests[0].get('vehicleRetentionSec'), '2.4')
  assert.equal(requests[0].get('plateFrameStep'), '3')
  assert.equal(requests[0].get('plateLostFrames'), '20')
  assert.equal(requests[0].get('plateMaxOcrRuns'), '10')
  assert.equal(requests[0].get('persist'), 'false')
  assert.deepEqual(accepted.analysisOptions, {
    vehicleRetentionSec: 2.4,
    plateFrameStep: 3,
    plateLostFrames: 20,
    plateMaxOcrRuns: 10,
  })
})

test('번호판 매칭 스토어: 진행 중 재동기화 시 중복 구독 방지, 완료 후 자동 저장 금지, 시작 옵션 고정, 결과 초기화와 분석중지 구분', async () => {
  const streamGate = deferred()
  let streamSubscriptions = 0
  let saveCalls = 0
  let sentPayload = null
  const runningSnap = {
    session_id: 'sess-bg',
    server_instance_id: 'srv-1',
    branch_id: 3,
    zone_id: 12,
    status: 'RUNNING',
    last_event_seq: 1,
    analysisOptions: { vehicleRetentionSec: 2.4, plateFrameStep: 4, plateLostFrames: 18, plateMaxOcrRuns: 9 },
    vehicles: [],
  }
  let latestSnap = runningSnap

  const store = fixtureStore({
    createAnalysisSession: async (opts) => {
      sentPayload = opts
      return { sessionId: 'sess-bg', status: 'ACCEPTED', serverInstanceId: 'srv-1', analysisOptions: runningSnap.analysisOptions, httpStatus: 202 }
    },
    followSession: async (_id, { onEvent }) => {
      streamSubscriptions += 1
      await streamGate.promise
      onEvent({ session_id: 'sess-bg', event_seq: 2, source: 'plate', video_time_sec: 4.2, type: 'plate_result', data: { detection_id: 'D1', entry_order: 1, plate: null, ocr_status: 'OCR_ERROR' } })
      onEvent({ session_id: 'sess-bg', event_seq: 3, source: 'parking', video_time_sec: 8.5, type: 'parking_changed', data: { analysis_vehicle_id: 'V-unmatched', version: 1, parking_status: 'NOT_PARKED', seat_ids: [] } })
      onEvent({ session_id: 'sess-bg', event_seq: 4, source: 'spring', type: 'complete', data: { status: 'COMPLETED' } })
      return { lastSeq: 4 }
    },
    getLatestAnalysisSession: async () => latestSnap,
    getAnalysisSession: async () => latestSnap,
    saveAnalysisVehicle: async () => {
      saveCalls += 1
      throw new Error('should not auto-save')
    },
  })

  pickVideos(store)
  store.setSelection({ vehicleRetentionSec: '2.4', plateFrameStep: '4', plateLostFrames: '18', plateMaxOcrRuns: '9' })
  await store.startAnalysis(startOptions)
  assert.equal(sentPayload.vehicleRetentionSec, 2.4)
  assert.equal(sentPayload.plateFrameStep, 4)
  assert.equal(sentPayload.plateLostFrames, 18)
  assert.equal(sentPayload.plateMaxOcrRuns, 9)
  assert.equal(sentPayload.persist, false)
  assert.equal(streamSubscriptions, 1)

  // 분석 진행 중 페이지 복귀 시 syncWithServer가 중복 구독을 생성하지 않는다
  await store.syncWithServer(startOptions)
  assert.equal(streamSubscriptions, 1)

  // 실행 중 clearResults는 무시되어 진행 중 작업을 망가뜨리지 않는다
  store.clearResults()
  assert.equal(store.getSnapshot().run.sessionId, 'sess-bg')

  // 분석 완료 -> 저장 전 분석 로그에 OCR 실패, 매칭 대기, 주차면 미확정이 모두 포함되며 자동 저장은 호출되지 않는다
  latestSnap = { ...runningSnap, status: 'COMPLETED', last_event_seq: 4 }
  streamGate.resolve()
  await flush()
  await flush()
  assert.equal(saveCalls, 0)
  const preLogs = buildPreSaveAnalysisLogs(store.getSnapshot().run)
  assert.equal(preLogs.length, 2)
  assert.ok(preLogs.some((item) => item.ocrStatusText === '인식실패' && item.videoTimeText === '4.2초' && item.saveStateText === '저장 전 (미저장)'))
  assert.ok(preLogs.some((item) => item.analysisVehicleId === 'V-unmatched' && item.seatText === '주차면 미확정' && item.matchText === '매칭 대기' && item.videoTimeText === '8.5초'))

  // 완료 후 복귀해도 저장 API 호출 안 함
  await store.syncWithServer(startOptions)
  assert.equal(saveCalls, 0)

  // 완료 후 명시적 결과 초기화는 서버 cancel 없이 로컬 결과만 지우고, 같은 완료 세션이 복귀 시 되살아나지 않는다
  store.clearResults()
  assert.equal(store.getSnapshot().run.sessionId, null)
  await store.syncWithServer(startOptions)
  assert.equal(store.getSnapshot().run.sessionId, null)
})

/* ───────── 6. 선택적 신뢰도(confidence) 표시 및 기존 동작 보존 검증 ───────── */

test('신뢰도 정규화·병합: 유효 0~1 숫자만 표시하고 null·누락·잘못된 값에 100%를 만들어 넣지 않으며 저장 조건을 바꾸지 않는다', () => {
  // 정상값 변환
  assert.deepEqual(normalizeConfidence({
    vehicle_detection: 0.91,
    plate_detection: 0.88,
    ocr_vote_agreement: 0.75,
  }), {
    vehicle_detection: 0.91,
    plate_detection: 0.88,
    ocr_vote_agreement: 0.75,
  })
  assert.equal(formatConfidencePercent(0.91), '91%')
  assert.equal(formatConfidencePercent(0), '0%')

  // 누락·null·범위 밖·문자열·NaN·Infinity는 null 처리
  assert.equal(normalizeConfidence(undefined), null)
  assert.equal(normalizeConfidence(null), null)
  assert.equal(normalizeConfidence({ vehicle_detection: null, plate_detection: -0.1, ocr_vote_agreement: 1.5 }), null)
  assert.deepEqual(normalizeConfidence({
    vehicle_detection: '0.91',
    plate_detection: Number.NaN,
    ocr_vote_agreement: 0.75,
  }), {
    vehicle_detection: null,
    plate_detection: null,
    ocr_vote_agreement: 0.75,
  })
  assert.equal(formatConfidencePercent(Number.POSITIVE_INFINITY), null)

  // 표시 항목: 명칭에 '정확도'가 없고, 누락 시 생략 또는 '측정값 없음'
  const partialItems = confidenceDisplayItems({ vehicle_detection: 0.91, plate_detection: null, ocr_vote_agreement: 0.75 })
  assert.deepEqual(partialItems.map((i) => [i.label, i.value]), [
    ['차량 탐지 신뢰도', '91%'],
    ['OCR 투표 일치율', '75%'],
  ])
  const withMissing = confidenceDisplayItems({ vehicle_detection: 0.91, plate_detection: null }, { includeMissing: true })
  assert.deepEqual(withMissing.map((i) => [i.label, i.value]), [
    ['차량 탐지 신뢰도', '91%'],
    ['번호판 탐지 신뢰도', '측정값 없음'],
    ['OCR 투표 일치율', '측정값 없음'],
  ])
  assert.equal(withMissing.some((i) => i.label.includes('정확도')), false)

  // plate_result + parking_changed + match_result 병합 및 과거 응답(confidence 없음)의 저장 조건 불변 확인
  let run = liveRun()
  run = runReducer(run, {
    type: 'event',
    event: ev('plate_result', {
      detection_id: 'D-conf',
      entry_order: 1,
      plate: '12가3456',
      ocr_status: 'OK',
      confidence: { plate_detection: 0.88, ocr_vote_agreement: 0.75 },
    }, { source: 'plate' }),
  })
  run = runReducer(run, {
    type: 'event',
    event: ev('parking_changed', {
      analysis_vehicle_id: 'V-conf',
      version: 1,
      parking_status: 'PARKED',
      seat_ids: [101],
      seat_nos: ['A-01'],
      confidence: { vehicle_detection: 0.91 },
    }, { source: 'parking' }),
  })
  run = runReducer(run, {
    type: 'event',
    event: ev('match_result', {
      detection_id: 'D-conf',
      analysis_vehicle_id: 'V-conf',
      plate: '12가3456',
      ocr_status: 'OK',
      match_status: 'MATCHED',
    }),
  })
  // confidence가 전혀 없는 과거 형식 차량(매칭 완료·주차 완료)
  run = runReducer(run, {
    type: 'event',
    event: ev('parking_changed', {
      analysis_vehicle_id: 'V-legacy',
      version: 1,
      parking_status: 'PARKED',
      seat_ids: [102],
      seat_nos: ['A-02'],
    }, { source: 'parking' }),
  })
  run = runReducer(run, {
    type: 'event',
    event: ev('match_result', {
      analysis_vehicle_id: 'V-legacy',
      plate: '34나5678',
      ocr_status: 'OK',
      match_status: 'MATCHED',
    }),
  })
  run = runReducer(run, { type: 'event', event: ev('complete', { status: 'COMPLETED' }) })

  const rows = analysisRows(run)
  const confRow = rows.find((r) => r.analysis_vehicle_id === 'V-conf')
  const legacyRow = rows.find((r) => r.analysis_vehicle_id === 'V-legacy')
  assert.deepEqual(confRow.confidence, {
    vehicle_detection: 0.91,
    plate_detection: 0.88,
    ocr_vote_agreement: 0.75,
  })
  // 매칭 성공·주차 완료여도 confidence가 없으면 null 유지 (100% 임의 생성 금지)
  assert.equal(legacyRow.confidence, null)

  const seats = [
    { seatId: 101, active: true, occupancyStatus: 'EMPTY' },
    { seatId: 102, active: true, occupancyStatus: 'EMPTY' },
  ]
  assert.equal(evaluateSaveEligibility(confRow, run, { zoneSeats: seats }).allowed, true)
  assert.equal(evaluateSaveEligibility(legacyRow, run, { zoneSeats: seats }).allowed, true)
})

test('화면 렌더링: 차량 분석 결과에 신뢰도 보조 문구가 정확히 표시되고 정확도 명칭이나 가짜 100%를 쓰지 않는다', async () => {
  const [{ createServer }, React, { renderToStaticMarkup }] = await Promise.all([
    import('vite'), import('react'), import('react-dom/server'),
  ])
  const server = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' })
  try {
    const { VehicleResults } = await server.ssrLoadModule('/src/pages/WookAnalysisPageV2.jsx')
    const run = applySnapshot(initialRun(), {
      session_id: SID,
      zone_id: 12,
      status: 'COMPLETED',
      last_event_seq: 5,
      vehicles: [
        {
          entry_order: 1,
          analysis_vehicle_id: 'V-C1',
          plate: '12가3456',
          ocr_status: 'OK',
          match_status: 'MATCHED',
          parking_status: 'PARKED',
          seat_ids: [101],
          seat_nos: ['A-01'],
          latest_version: 1,
          confidence: { vehicle_detection: 0.91, plate_detection: 0.88, ocr_vote_agreement: 0.75 },
        },
        {
          entry_order: 2,
          analysis_vehicle_id: 'V-C2',
          plate: '34나5678',
          ocr_status: 'OK',
          match_status: 'MATCHED',
          parking_status: 'PARKED',
          seat_ids: [102],
          seat_nos: ['A-02'],
          latest_version: 1,
          confidence: { vehicle_detection: null, plate_detection: 2.5, ocr_vote_agreement: null },
        },
      ],
    })
    const html = renderToStaticMarkup(React.createElement(VehicleResults, {
      run,
      zoneSeats: { zoneId: '12', status: 'loaded', seats: seatFixture(), error: '' },
      floorActive: true,
      zoneActive: true,
      selectedZoneId: 12,
      onSave() {},
    }))
    assert.match(html, /차량 탐지 신뢰도.*91%/)
    assert.match(html, /번호판 탐지 신뢰도.*88%/)
    assert.match(html, /OCR 투표 일치율.*75%/)
    assert.match(html, /측정값 없음/)
    assert.doesNotMatch(html, /정확도/)
    assert.doesNotMatch(html, /100%/)
  } finally {
    await server.close()
  }
})
