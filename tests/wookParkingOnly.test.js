import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createParkingOnlySession,
  getLatestParkingOnlySession,
  getParkingOnlyFloors,
  getParkingOnlySeats,
  getParkingOnlySession,
  getParkingOnlyZones,
  ParkingOnlyApiError,
  saveParkingOnlyResult,
} from '../src/api/wookParkingOnlyApi.js'
import {
  buildOccupiedSeatIdSet,
  composeParkingOnlySeats,
  deriveParkingOnlyPipeline,
  evaluateParkingOnlyRowSave,
  extractParkingOnlyAnalysisLogs,
  extractSavedParkingLogs,
  groupParkingOnlySeatsIntoRows,
  normalizeLocalEntryTime,
  PARKING_ONLY_BRANCHES,
  parseVehicleRetentionSec,
  pickDefaultParkingOnlyFloorId,
  resolveParkingOnlyFloorId,
  sortParkingOnlyFloors,
  syncRowStatesWithResults,
} from '../src/pages/wookParkingOnlyState.js'
import { createWookParkingOnlyStore } from '../src/stores/wookParkingOnlyStoreCore.js'
import { createWookAnalysisStore } from '../src/stores/wookAnalysisStoreCore.js'

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

/* ───────── 1. API 계약 검증 ───────── */

test('지점별 층·구역·주차면 조회가 정확한 Spring 경로와 쿼리로 호출된다', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, credentials: init.credentials })
    if (url.includes('/floors')) return jsonResponse([{ floorId: 10, branchId: 2, floorName: 'B1', active: true }])
    if (url.includes('/zones')) return jsonResponse([{ zoneId: 20, floorId: 10, zoneName: 'A', active: true }])
    return jsonResponse({
      seats: [
        { seatId: 133, zoneId: 20, seatNo: 'A-05', active: true, occupancyStatus: 'EMPTY' },
        { seatId: 134, zoneId: 20, seatNo: 'A-06', active: true, occupancyStatus: 'OCCUPIED' },
      ],
      occupiedSeatIds: [134],
      occupiedRecords: [
        { recordId: 50, branchId: 2, seatId: 134, vehicleId: 700, plateNumber: '12가3456', entryTime: '2026-12-24T10:00:00', exitTime: null, status: 'PARKED' },
      ],
    })
  }

  const floors = await getParkingOnlyFloors(2, { fetchImpl })
  const zones = await getParkingOnlyZones(2, 10, { fetchImpl })
  const seats = await getParkingOnlySeats(2, 10, 20, { fetchImpl })

  assert.equal(floors.length, 1)
  assert.equal(zones[0].zoneId, 20)
  assert.deepEqual(seats.occupiedSeatIds, [134])
  assert.equal(seats.occupiedRecords[0].plateNumber, '12가3456')
  assert.match(calls[0].url, /\/api\/admin\/wook-parking-only\/floors\?branchId=2$/)
  assert.match(calls[1].url, /\/api\/admin\/wook-parking-only\/zones\?branchId=2&floorId=10$/)
  assert.match(calls[2].url, /\/api\/admin\/wook-parking-only\/seats\?branchId=2&floorId=10&zoneId=20$/)
  assert.ok(calls.every((call) => call.credentials === 'include'))
})

test('세션 생성은 주차 영상 1개와 필수 필드만 multipart로 전송하고 202 응답을 반환한다', async () => {
  let capturedUrl = ''
  let capturedBody = null
  const video = new File(['dummy-mp4'], 'parking.mp4', { type: 'video/mp4' })

  const created = await createParkingOnlySession(
    { branchId: '3', floorId: '11', zoneId: '22', parkingEngine: 'slot', parkingVideo: video },
    {
      fetchImpl: async (url, init) => {
        capturedUrl = url
        capturedBody = init.body
        assert.equal(init.method, 'POST')
        assert.equal(init.credentials, 'include')
        return jsonResponse({ sessionId: 'sess-park-1', status: 'RUNNING' }, 202)
      },
    },
  )

  assert.equal(created.sessionId, 'sess-park-1')
  assert.equal(created.status, 'RUNNING')
  assert.match(capturedUrl, /\/api\/admin\/wook-parking-only\/sessions$/)
  assert.equal(capturedBody.get('branchId'), '3')
  assert.equal(capturedBody.get('floorId'), '11')
  assert.equal(capturedBody.get('zoneId'), '22')
  assert.equal(capturedBody.get('parkingEngine'), 'slot')
  assert.equal(capturedBody.get('parkingVideo').name, 'parking.mp4')
  assert.equal(capturedBody.get('plateVideo'), null)
})

test('세션 조회 및 행별 저장 API와 409/400/404 오류 코드를 정확히 해석한다', async () => {
  const sessionData = await getParkingOnlySession('sess-1', {
    fetchImpl: async (url) => {
      assert.match(url, /\/api\/admin\/wook-parking-only\/sessions\/sess-1$/)
      return jsonResponse({ sessionId: 'sess-1', status: 'COMPLETED', stage: 'COMPLETED', results: [] })
    },
  })
  assert.equal(sessionData.status, 'COMPLETED')

  let savedPayload = null
  const saved = await saveParkingOnlyResult(
    'sess-1',
    'v-1',
    { plateNumber: '12가3456', entryTime: '2026-12-24T14:30:00' },
    {
      fetchImpl: async (url, init) => {
        assert.match(url, /\/api\/admin\/wook-parking-only\/sessions\/sess-1\/results\/v-1\/save$/)
        assert.equal(init.headers['Content-Type'], 'application/json')
        savedPayload = JSON.parse(init.body)
        return jsonResponse({
          recordId: 77,
          branchId: 1,
          seatId: 133,
          vehicleId: 501,
          plateNumber: '12가3456',
          entryTime: '2026-12-24T14:30:00',
          exitTime: null,
          status: 'PARKED',
        })
      },
    },
  )
  assert.deepEqual(savedPayload, { plateNumber: '12가3456', entryTime: '2026-12-24T14:30:00' })
  assert.equal(saved.vehicleId, 501)

  await assert.rejects(
    () => saveParkingOnlyResult('sess-1', 'v-1', { plateNumber: '12가3456', entryTime: '2026-12-24T14:30:00' }, {
      fetchImpl: async () => jsonResponse({ code: 'SEAT_OCCUPIED', message: '이미 점유된 주차면입니다.' }, 409),
    }),
    (err) => err instanceof ParkingOnlyApiError && err.status === 409 && err.code === 'SEAT_OCCUPIED',
  )

  await assert.rejects(
    () => saveParkingOnlyResult('sess-1', 'v-2', { plateNumber: '12가3456', entryTime: '2026-12-24T14:30:00' }, {
      fetchImpl: async () => jsonResponse({ code: 'VEHICLE_ALREADY_PARKED', message: '미출차 기록이 존재합니다.' }, 409),
    }),
    (err) => err instanceof ParkingOnlyApiError && err.status === 409 && err.code === 'VEHICLE_ALREADY_PARKED',
  )

  await assert.rejects(
    () => getParkingOnlySession('missing', {
      fetchImpl: async () => jsonResponse({ code: 'NOT_FOUND', message: '세션 없음' }, 404),
    }),
    (err) => err instanceof ParkingOnlyApiError && err.status === 404,
  )
})

/* ───────── 2. 도메인 상태·저장 제한·시각 정규화 ───────── */

test('층 정렬 및 기본 선택: B1→B2→...→B10 숫자 순으로 정렬하고 최초/지점 변경 시 B1 우선, 사용자 선택은 유지한다', () => {
  const rawFloors = [
    { floorId: 50, floorName: 'B5', active: true },
    { floorId: 20, floorName: 'B2', active: true },
    { floorId: 100, floorName: 'B10', active: true },
    { floorId: 10, floorName: 'B1', active: true },
    { floorId: 40, floorName: 'B4', active: true },
    { floorId: 30, floorName: 'B3', active: true },
  ]
  const sorted = sortParkingOnlyFloors(rawFloors)
  assert.deepEqual(sorted.map((f) => f.floorName), ['B1', 'B2', 'B3', 'B4', 'B5', 'B10'])
  assert.deepEqual(sorted.map((f) => f.floorId), [10, 20, 30, 40, 50, 100])

  // B1이 있으면 기본 선택
  assert.equal(pickDefaultParkingOnlyFloorId(rawFloors), '10')
  assert.equal(resolveParkingOnlyFloorId(rawFloors, ''), '10')

  // 사용자가 B3(30)를 선택한 뒤 재조회되어도 B1으로 되돌리지 않는다
  assert.equal(resolveParkingOnlyFloorId(rawFloors, '30'), '30')

  // B1이 비활성이거나 없으면 정렬된 첫 번째 선택 가능한 층 선택
  const noB1 = [
    { floorId: 31, floorName: 'B3', active: true },
    { floorId: 11, floorName: 'B1', active: false },
    { floorId: 21, floorName: 'B2', active: true },
  ]
  assert.equal(pickDefaultParkingOnlyFloorId(noB1), '21')
  assert.equal(resolveParkingOnlyFloorId(noB1, '30'), '21')
})

test('주차면 행 구분: A-01~A-07과 A-11~A-17을 두 행으로 나누고 실제 배치 정보가 있으면 우선 사용한다', () => {
  const aSeats = [
    'A-11', 'A-01', 'A-17', 'A-02', 'A-12', 'A-03', 'A-13',
    'A-04', 'A-14', 'A-05', 'A-15', 'A-06', 'A-16', 'A-07',
  ].map((seatNo, idx) => ({ seatId: 100 + idx, seatNo }))

  const rows = groupParkingOnlySeatsIntoRows(aSeats, 'A')
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0].map((s) => s.seatNo), ['A-01', 'A-02', 'A-03', 'A-04', 'A-05', 'A-06', 'A-07'])
  assert.deepEqual(rows[1].map((s) => s.seatNo), ['A-11', 'A-12', 'A-13', 'A-14', 'A-15', 'A-16', 'A-17'])

  // 다른 구역(예: C구역)과 임의 개수에서도 동일 규칙 동작, 없는 번호를 추가하지 않음
  const cSeats = ['C-01', 'C-02', 'C-03', 'C-11', 'C-12'].map((seatNo, idx) => ({ seatId: 200 + idx, seatNo }))
  const cRows = groupParkingOnlySeatsIntoRows(cSeats, 'C')
  assert.equal(cRows.length, 2)
  assert.deepEqual(cRows[0].map((s) => s.seatNo), ['C-01', 'C-02', 'C-03'])
  assert.deepEqual(cRows[1].map((s) => s.seatNo), ['C-11', 'C-12'])

  // 실제 배치 정보(rowIndex)가 있으면 우선 사용
  const explicitSeats = [
    { seatId: 1, seatNo: 'S-01', rowIndex: 2 },
    { seatId: 2, seatNo: 'S-02', rowIndex: 1 },
    { seatId: 3, seatNo: 'S-03', rowIndex: 1 },
  ]
  const explicitRows = groupParkingOnlySeatsIntoRows(explicitSeats, 'S')
  assert.equal(explicitRows.length, 2)
  assert.deepEqual(explicitRows[0].map((s) => s.seatNo), ['S-02', 'S-03'])
  assert.deepEqual(explicitRows[1].map((s) => s.seatNo), ['S-01'])
})

test('지점 상수는 강남점=1, 판교점=2, 부산점=3이며 입차 시각은 시간대 변환 없이 한국 현지 문자열로 정규화된다', () => {
  assert.deepEqual(PARKING_ONLY_BRANCHES, [
    { branchId: 1, name: '강남점' },
    { branchId: 2, name: '판교점' },
    { branchId: 3, name: '부산점' },
  ])
  assert.equal(normalizeLocalEntryTime('2026-12-24T14:30'), '2026-12-24T14:30:00')
  assert.equal(normalizeLocalEntryTime('2026-12-24T09:05:12'), '2026-12-24T09:05:12')
  assert.equal(normalizeLocalEntryTime(''), null)
  assert.equal(normalizeLocalEntryTime('2026-12-24 14:30'), null)
})

test('주차면 표시: occupancyStatus=OCCUPIED 또는 occupiedSeatIds만 빨간색(DB 점유)이고, 미저장 분석 결과는 DB 점유로 바꾸지 않는다', () => {
  const seats = [
    { seatId: 131, zoneId: 20, seatNo: 'A-01', active: true, occupancyStatus: 'OCCUPIED' },
    { seatId: 132, zoneId: 20, seatNo: 'A-02', active: true, occupancyStatus: 'EMPTY' },
    { seatId: 133, zoneId: 20, seatNo: 'A-03', active: true, occupancyStatus: 'EMPTY' },
  ]
  const occupiedSeatIds = [132]

  const occupiedSet = buildOccupiedSeatIdSet(seats, occupiedSeatIds)
  assert.deepEqual([...occupiedSet].sort(), ['131', '132'])

  const session = {
    sessionId: 's1',
    branchId: 1,
    floorId: 10,
    zoneId: 20,
    status: 'COMPLETED',
    results: [
      { analysisVehicleId: 'v-1', seatId: 133, seatNo: 'A-03', parkingStatus: 'PARKED', saveBlocked: false },
    ],
  }

  const beforeSave = composeParkingOnlySeats({
    seats,
    occupiedSeatIds,
    occupiedRecords: [
      { recordId: 1, seatId: 131, plateNumber: '1234', status: 'PARKED' },
    ],
    session,
    rowStates: {
      'v-1': { plateNumber: '99입력중9999', entryTime: '2026-12-24T14:30', record: null },
    },
    selectedBranchId: '1',
    selectedFloorId: '10',
    selectedZoneId: '20',
  })

  const a01 = beforeSave.find((s) => s.seatId === 131)
  const a02 = beforeSave.find((s) => s.seatId === 132)
  const a03 = beforeSave.find((s) => s.seatId === 133)
  assert.equal(a01.dbState, 'OCCUPIED')
  assert.equal(a01.cardLabel, '1234')
  assert.equal(a02.dbState, 'OCCUPIED')
  assert.equal(a02.cardLabel, '차량 정보 없음')
  assert.equal(a03.dbState, 'EMPTY')
  assert.equal(a03.cardLabel, '빈자리')
  assert.equal(a03.occupiedPlateNumber, null)
  assert.equal(a03.hasUnsavedAnalysisParked, true)

  // 저장 후 DB 재조회로 133이 occupiedSeatIds + occupiedRecords에 포함되면 빨간색과 저장한 차량번호로 반영
  const afterSave = composeParkingOnlySeats({
    seats,
    occupiedSeatIds: [132, 133],
    occupiedRecords: [
      { recordId: 1, seatId: 131, plateNumber: '1234', status: 'PARKED' },
      { recordId: 99, branchId: 1, seatId: 133, vehicleId: 501, plateNumber: '12가3456', entryTime: '2026-12-24T14:30:00', exitTime: null, status: 'PARKED' },
    ],
    session,
    rowStates: {
      'v-1': {
        record: { recordId: 99, branchId: 1, seatId: 133, vehicleId: 501, plateNumber: '12가3456', entryTime: '2026-12-24T14:30:00', exitTime: null, status: 'PARKED' },
      },
    },
    selectedBranchId: '1',
    selectedFloorId: '10',
    selectedZoneId: '20',
  })
  const a03After = afterSave.find((s) => s.seatId === 133)
  assert.equal(a03After.dbState, 'OCCUPIED')
  assert.equal(a03After.cardLabel, '12가3456')
  assert.equal(a03After.hasUnsavedAnalysisParked, false)
})

test('저장 제한: saveBlocked, 이미 점유된 좌석, 비정상 판정, 동일 좌석 다른 행 저장 시 저장을 차단한다', () => {
  const seats = [
    { seatId: 131, seatNo: 'A-01', active: true, occupancyStatus: 'OCCUPIED' },
    { seatId: 133, seatNo: 'A-03', active: true, occupancyStatus: 'EMPTY' },
  ]

  const blocked = evaluateParkingOnlyRowSave({
    result: { analysisVehicleId: 'v-b', seatId: 133, parkingStatus: 'PARKED', saveBlocked: true, saveBlockReason: '중복 점유 의심' },
    seats,
    occupiedSeatIds: [131],
  })
  assert.equal(blocked.canSave, false)
  assert.equal(blocked.reason, '중복 점유 의심')

  const alreadyOccupied = evaluateParkingOnlyRowSave({
    result: { analysisVehicleId: 'v-occ', seatId: 131, parkingStatus: 'PARKED', saveBlocked: false },
    seats,
    occupiedSeatIds: [131],
  })
  assert.equal(alreadyOccupied.canSave, false)
  assert.match(alreadyOccupied.reason, /이미 점유/)

  const notParked = evaluateParkingOnlyRowSave({
    result: { analysisVehicleId: 'v-move', seatId: 133, parkingStatus: 'MOVING', saveBlocked: false },
    seats,
    occupiedSeatIds: [131],
  })
  assert.equal(notParked.canSave, false)

  const ok = evaluateParkingOnlyRowSave({
    result: { analysisVehicleId: 'v-1', seatId: 133, parkingStatus: 'PARKED', saveBlocked: false },
    seats,
    occupiedSeatIds: [131],
  })
  assert.equal(ok.canSave, true)

  // 같은 주차면(133)을 가리키는 v-1이 저장 완료되면 v-2도 즉시 차단된다
  const siblingBlocked = evaluateParkingOnlyRowSave({
    result: { analysisVehicleId: 'v-2', seatId: 133, parkingStatus: 'PARKED', saveBlocked: false },
    seats,
    occupiedSeatIds: [131],
    rowStates: {
      'v-1': { record: { recordId: 10, seatId: 133, vehicleId: 777 } },
    },
  })
  assert.equal(siblingBlocked.canSave, false)
  assert.match(siblingBlocked.reason, /이미 저장 완료/)
})

test('행 상태 동기화 및 저장 로그 추출은 기존 입력을 보존하고 vehicleId와 출차시각(-)·PARKED를 정확히 표시한다', () => {
  const results = [
    { analysisVehicleId: 'v-1', seatId: 133, seatNo: 'A-03', parkingStatus: 'PARKED', saveBlocked: false, record: null },
    { analysisVehicleId: 'v-2', seatId: 134, seatNo: 'A-04', parkingStatus: 'PARKED', saveBlocked: false, record: null },
  ]
  const synced = syncRowStatesWithResults(
    { 'v-2': { plateNumber: '34나5678', entryTime: '2026-12-24T15:00', saving: false, error: '', errorCode: '', record: null } },
    results,
  )
  assert.equal(synced['v-2'].plateNumber, '34나5678')
  assert.equal(synced['v-1'].plateNumber, '')

  synced['v-1'].record = {
    recordId: 100,
    branchId: 2,
    seatId: 133,
    vehicleId: 9012,
    plateNumber: '12가3456',
    entryTime: '2026-12-24T14:30:00',
    exitTime: null,
    status: 'PARKED',
  }

  const logs = extractSavedParkingLogs(results, synced)
  assert.equal(logs.length, 1)
  assert.equal(logs[0].branchId, 2)
  assert.equal(logs[0].seatId, 133)
  assert.equal(logs[0].vehicleId, 9012)
  assert.equal(logs[0].entryTime, '2026-12-24 14:30:00')
  assert.equal(logs[0].exitTime, '-')
  assert.equal(logs[0].status, 'PARKED')
})

test('처리 흐름은 실제 서버 메시지와 진행률만 표시하고 가짜 진행률을 만들지 않는다', () => {
  const runningNullProgress = deriveParkingOnlyPipeline({
    phase: 'running',
    uploadProgress: 100,
    session: { sessionId: 'sess-abc12345', status: 'RUNNING', stage: 'ANALYZING', message: '프레임 분석 중', progress: null },
    results: [],
    rowStates: {},
  })
  assert.equal(runningNullProgress.length, 5)
  assert.equal(runningNullProgress[2].state, '프레임 분석 중')
  assert.doesNotMatch(runningNullProgress[2].state, /%/)

  const runningWithProgress = deriveParkingOnlyPipeline({
    phase: 'running',
    uploadProgress: 100,
    session: { sessionId: 'sess-abc12345', status: 'RUNNING', stage: 'ANALYZING', message: '프레임 분석 중', progress: 65 },
    results: [],
    rowStates: {},
  })
  assert.equal(runningWithProgress[2].state, '프레임 분석 중 (65%)')
})

/* ───────── 3. 실제 컴포넌트 렌더링 검증 ───────── */

test('화면 렌더링: 주차면 색상 구분, 완료 전 결과 숨김, 완료 후 행별 입력/차단/저장 완료 및 로그 표가 렌더링된다', async () => {
  const [{ createServer }, React, { renderToStaticMarkup }] = await Promise.all([
    import('vite'),
    import('react'),
    import('react-dom/server'),
  ])
  const server = await createServer({
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })

  try {
    const {
      default: WookParkingOnlyPage,
      ParkingOnlyPipeline,
      ParkingOnlySeatsPanel,
      ParkingOnlyResultsPanel,
      ParkingOnlyLogsPanel,
    } = await server.ssrLoadModule('/src/pages/WookParkingOnlyPage.jsx')

    const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props))

    // 0) 전체 페이지 렌더링: 차량 객체 유지 시간 입력란은 있고 번호판 전용 설정 3종은 포함하지 않는다
    const pageHtml = render(WookParkingOnlyPage, {})
    assert.match(pageHtml, /차량 객체 유지 시간 \(초\)/)
    assert.match(pageHtml, /미입력 시 1\.2초/)
    assert.doesNotMatch(pageHtml, /번호판 분석 프레임 간격/)
    assert.doesNotMatch(pageHtml, /번호판 추적 유실 허용 프레임/)
    assert.doesNotMatch(pageHtml, /차량당 최대 OCR 시도 횟수/)

    const seats = [
      { seatId: 131, zoneId: 20, seatNo: 'A-01', active: true, occupancyStatus: 'OCCUPIED' },
      { seatId: 133, zoneId: 20, seatNo: 'A-03', active: true, occupancyStatus: 'EMPTY' },
    ]
    const completedSession = {
      sessionId: 'sess-render-1',
      branchId: 1,
      floorId: 10,
      zoneId: 20,
      status: 'COMPLETED',
      stage: 'COMPLETED',
      message: '분석이 완료되었습니다.',
      progress: 100,
      results: [
        { analysisVehicleId: 'v-1', seatId: 133, seatNo: 'A-03', parkingStatus: 'PARKED', saveBlocked: false, saveBlockReason: null, record: null },
        { analysisVehicleId: 'v-2', seatId: 131, seatNo: 'A-01', parkingStatus: 'PARKED', saveBlocked: true, saveBlockReason: '이미 점유된 주차면', record: null },
      ],
      error: null,
    }

    // 1) 진행 중에는 최종 결과 표를 렌더링하지 않음
    const runningHtml = render(ParkingOnlyResultsPanel, {
      session: { ...completedSession, status: 'RUNNING', stage: 'ANALYZING', results: [] },
      isRunning: true,
      seats,
      occupiedSeatIds: [131],
      rowStates: {},
      onChangeRowField() {},
      onSaveRow() {},
    })
    assert.doesNotMatch(runningHtml, /<table/)
    assert.match(runningHtml, /분석 완료 후 최종 결과 표가 표시됩니다/)

    // 2) 주차면: 1~10 / 11~20 두 행 + 통로 구분, 내부 ID 비노출(title·data-seat-id 유지), A-01 빨강 / A-03 초록+분석 감지
    const twoRowSeats = [
      ...seats,
      { seatId: 141, zoneId: 20, seatNo: 'A-11', active: true, occupancyStatus: 'EMPTY' },
      { seatId: 142, zoneId: 20, seatNo: 'A-12', active: true, occupancyStatus: 'OCCUPIED' },
    ]
    const composedSeats = composeParkingOnlySeats({
      seats: twoRowSeats,
      occupiedSeatIds: [131, 142],
      occupiedRecords: [
        { recordId: 1, seatId: 131, plateNumber: '1234', status: 'PARKED' },
      ],
      session: completedSession,
      rowStates: {},
      selectedBranchId: '1',
      selectedFloorId: '10',
      selectedZoneId: '20',
    })
    const seatsHtml = render(ParkingOnlySeatsPanel, {
      branchName: '강남점',
      floor: { floorId: 10, floorName: 'B1' },
      zone: { zoneId: 20, zoneName: 'A', active: true },
      seatsState: {
        status: 'loaded',
        seats: twoRowSeats,
        occupiedSeatIds: [131, 142],
        occupiedRecords: [{ recordId: 1, seatId: 131, plateNumber: '1234', status: 'PARKED' }],
        error: '',
      },
      composedSeats,
      onRefresh() {},
    })
    assert.equal((seatsHtml.match(/class="wpo-seat-row"/g) ?? []).length, 2)
    assert.match(seatsHtml, /class="wpo-seat-aisle"/)
    assert.match(seatsHtml, /data-seat-id="131" data-db-state="OCCUPIED" class="wpo-seat-card is-occupied/)
    assert.match(seatsHtml, /data-seat-id="133" data-db-state="EMPTY" class="wpo-seat-card is-empty is-analysis-parked"/)
    assert.match(seatsHtml, /title="A-03 \(seatId: 133\)/)
    assert.doesNotMatch(seatsHtml, />ID 133</)
    assert.match(seatsHtml, />빈자리</)
    assert.match(seatsHtml, />1234</)
    assert.match(seatsHtml, />차량 정보 없음</)

    // 3) 완료 후 결과 표: 분석 식별자, seatId, datetime-local 입력, 출차 시각 입력 없음, 오류/차단 유지
    const rowStates = {
      'v-1': {
        plateNumber: '12가3456',
        entryTime: '2026-12-24T14:30',
        saving: false,
        error: '해당 번호판에 미출차 기록이 있습니다.',
        errorCode: 'VEHICLE_ALREADY_PARKED',
        record: null,
      },
      'v-2': { plateNumber: '', entryTime: '', saving: false, error: '', errorCode: '', record: null },
    }
    const resultsHtml = render(ParkingOnlyResultsPanel, {
      session: completedSession,
      isRunning: false,
      seats,
      occupiedSeatIds: [131],
      rowStates,
      onChangeRowField() {},
      onSaveRow() {},
    })
    assert.match(resultsHtml, /v-1/)
    assert.match(resultsHtml, /seatId: 133/)
    assert.match(resultsHtml, /type="datetime-local"/)
    assert.match(resultsHtml, /12가3456/)
    assert.match(resultsHtml, /미출차 기록/)
    assert.match(resultsHtml, /이미 점유된 주차면/)
    assert.doesNotMatch(resultsHtml, /출차 시각 입력/)

    // 4) 저장 완료 후 로그 표: branch_id, seat_id, 차량 ID(DB), 입차 시각, 출차 시각(-), 주차 상태(PARKED)
    const savedRowStates = {
      ...rowStates,
      'v-1': {
        ...rowStates['v-1'],
        error: '',
        record: {
          recordId: 55,
          branchId: 1,
          seatId: 133,
          vehicleId: 888,
          plateNumber: '12가3456',
          entryTime: '2026-12-24T14:30:00',
          exitTime: null,
          status: 'PARKED',
        },
      },
    }
    const savedResultsHtml = render(ParkingOnlyResultsPanel, {
      session: completedSession,
      isRunning: false,
      seats,
      occupiedSeatIds: [131, 133],
      rowStates: savedRowStates,
      onChangeRowField() {},
      onSaveRow() {},
    })
    assert.match(savedResultsHtml, /저장 완료/)
    assert.match(savedResultsHtml, />888</)

    const logsHtml = render(ParkingOnlyLogsPanel, {
      logs: extractSavedParkingLogs(completedSession.results, savedRowStates),
    })
    assert.match(logsHtml, /branch_id/)
    assert.match(logsHtml, /seat_id/)
    assert.match(logsHtml, /차량 ID/)
    assert.match(logsHtml, /입차 시각/)
    assert.match(logsHtml, /출차 시각/)
    assert.match(logsHtml, /주차 상태/)
    assert.match(logsHtml, />888</)
    assert.match(logsHtml, />-</)
    assert.match(logsHtml, /PARKED/)

    // 5) 처리 흐름 렌더링 확인
    const pipelineHtml = render(ParkingOnlyPipeline, {
      steps: deriveParkingOnlyPipeline({
        phase: 'completed',
        uploadProgress: 100,
        session: completedSession,
        results: completedSession.results,
        rowStates: savedRowStates,
      }),
      session: completedSession,
      sessionError: '',
    })
    assert.match(pipelineHtml, /React 업로드/)
    assert.match(pipelineHtml, /Spring 접수/)
    assert.match(pipelineHtml, /Python 주차 분석/)
    assert.match(pipelineHtml, /분석 완료/)
    assert.match(pipelineHtml, /행별 수동 저장/)

    // 6) 저장 중 상태 렌더링 확인 (중복 클릭 방지 disabled + 저장 중 문구, 타 행 입력 유지)
    const savingRowStates = {
      'v-1': { plateNumber: '12가3456', entryTime: '2026-12-24T14:30', saving: true, error: '', errorCode: '', record: null },
      'v-2': { plateNumber: '99하9999', entryTime: '2026-12-24T15:10', saving: false, error: '', errorCode: '', record: null },
    }
    const savingHtml = render(ParkingOnlyResultsPanel, {
      session: {
        ...completedSession,
        results: [
          completedSession.results[0],
          { analysisVehicleId: 'v-2', seatId: 134, seatNo: 'A-04', parkingStatus: 'PARKED', saveBlocked: false, saveBlockReason: null, record: null },
        ],
      },
      isRunning: false,
      seats: [...seats, { seatId: 134, zoneId: 20, seatNo: 'A-04', active: true, occupancyStatus: 'EMPTY' }],
      occupiedSeatIds: [131],
      rowStates: savingRowStates,
      onChangeRowField() {},
      onSaveRow() {},
    })
    assert.match(savingHtml, /disabled=""[^>]*>저장 중…<\/button>/)
    assert.match(savingHtml, /value="99하9999"/)

    // 7) 사이드바 실제 렌더링: 단독 주차하기 메뉴 제거 및 입차, 주차하기 활성 상태 확인
    const [{ MemoryRouter }, { default: Sidebar }] = await Promise.all([
      import('react-router-dom'),
      server.ssrLoadModule('/src/components/layout/Sidebar.jsx'),
    ])
    const renderSidebarAt = (path) => renderToStaticMarkup(
      React.createElement(MemoryRouter, { initialEntries: [path] }, React.createElement(Sidebar)),
    )

    const onV2 = renderSidebarAt('/admin/wook-analysis/v2')
    assert.doesNotMatch(onV2, /href="\/admin\/wook-parking-only"/)
    assert.match(onV2, /aria-label="분석하기 하위 메뉴" aria-expanded="true"/)
    assert.match(onV2, /aria-current="page" class="sidebar__sublink active" href="\/admin\/wook-analysis\/v2"[^>]*>입차, 주차하기<\/a>/)
    assert.match(onV2, /class="sidebar__sublink" href="\/admin\/wook-live-analysis"[^>]*>실시간 입차 분석<\/a>/)
    assert.match(onV2, /class="sidebar__sublink" href="\/admin\/wook-exit"[^>]*>실시간 출차 분석<\/a>/)
    assert.match(onV2, /class="sidebar__sublink" href="\/admin\/wook-parking-history"[^>]*>주차 현황 확인<\/a>/)
  } finally {
    await server.close()
  }
})

/* ───────── 4. 차량 객체 유지 시간 검증 및 multipart 계약 ───────── */

test('차량 객체 유지 시간: 미입력은 필드 생략, 1.2/2/2.4/3 허용, 0·음수·NaN·Infinity·범위 밖은 차단한다', async () => {
  assert.deepEqual(parseVehicleRetentionSec(''), { valid: true, omit: true, value: null, error: '' })
  assert.deepEqual(parseVehicleRetentionSec('   '), { valid: true, omit: true, value: null, error: '' })
  assert.deepEqual(parseVehicleRetentionSec(null), { valid: true, omit: true, value: null, error: '' })

  for (const [raw, expected] of [['1.2', 1.2], ['2', 2], ['2.4', 2.4], ['3', 3]]) {
    const parsed = parseVehicleRetentionSec(raw)
    assert.equal(parsed.valid, true)
    assert.equal(parsed.omit, false)
    assert.equal(parsed.value, expected)
  }

  for (const bad of ['0', '-1', '-1.2', '1.1', '3.01', '3.5', 'NaN', 'Infinity', '-Infinity', 'abc', NaN, Infinity, 0, -2]) {
    const parsed = parseVehicleRetentionSec(bad)
    assert.equal(parsed.valid, false, `expected invalid for ${String(bad)}`)
    assert.ok(parsed.error.length > 0)
  }

  // multipart: 빈 입력이면 vehicleRetentionSec 생략, 유효값(2.4)이면 문자열로 전달
  const video = new File(['vid'], 'park.mp4', { type: 'video/mp4' })
  let sentBodies = []
  const fetchImpl = async (_url, init) => {
    sentBodies.push(init.body)
    return jsonResponse({ sessionId: 's-opt', status: 'RUNNING', analysisOptions: { vehicleRetentionSec: 2.4 } }, 202)
  }

  await createParkingOnlySession(
    { branchId: '1', floorId: '10', zoneId: '20', parkingEngine: 'geometry', parkingVideo: video, vehicleRetentionSec: '' },
    { fetchImpl },
  )
  assert.equal(sentBodies[0].has('vehicleRetentionSec'), false)

  await createParkingOnlySession(
    { branchId: '1', floorId: '10', zoneId: '20', parkingEngine: 'geometry', parkingVideo: video, vehicleRetentionSec: 2.4 },
    { fetchImpl },
  )
  assert.equal(sentBodies[1].get('vehicleRetentionSec'), '2.4')
  assert.equal(sentBodies[1].has('plateFrameStep'), false)
  assert.equal(sentBodies[1].has('plateLostFrames'), false)
  assert.equal(sentBodies[1].has('plateMaxOcrRuns'), false)

  // 최신 세션 조회 200 / 204 / 404(미구현)
  const latest204 = await getLatestParkingOnlySession(1, {
    fetchImpl: async (url) => {
      assert.match(url, /\/api\/admin\/wook-parking-only\/sessions\/latest\?branchId=1$/)
      return new Response(null, { status: 204 })
    },
  })
  assert.equal(latest204, null)

  await assert.rejects(
    () => getLatestParkingOnlySession(1, {
      fetchImpl: async () => jsonResponse({ message: 'No static resource sessions/latest' }, 404),
    }),
    (err) => err instanceof ParkingOnlyApiError && err.code === 'ENDPOINT_NOT_IMPLEMENTED',
  )
})

/* ───────── 5. 전용 스토어: 업로드/분석/완료 후 이동·복귀 유지, 중복 폴링 방지, 자동 저장 금지, 기능 분리 ───────── */

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0))

test('주차하기 스토어: 업로드 중/분석 중/완료 후 이동·복귀 시 상태·영상·수동 입력을 유지하고 중복 폴링 및 자동 저장을 막는다', async () => {
  const uploadGate = createDeferred()
  let scheduledTimers = []
  let pollCalls = 0
  let saveCalls = 0
  let createdRequest = null
  let revokedUrls = []
  let latestServerSession = null
  let sessionPollResponse = {
    sessionId: 'po-sess-1',
    branchId: 1,
    floorId: 10,
    zoneId: 20,
    parkingEngine: 'slot',
    analysisOptions: { vehicleRetentionSec: 2.4 },
    analysisLogs: [{ id: 1, videoTimeSec: 3.5, message: '차량 v-1 주차 감지' }],
    status: 'RUNNING',
    stage: 'ANALYZING',
    message: '주차 분석 진행 중',
    progress: 40,
    results: [],
    error: null,
  }

  const store = createWookParkingOnlyStore({
    createObjectURL: () => 'blob:parking-only-preview',
    revokeObjectURL: (url) => revokedUrls.push(url),
    setTimer: (fn) => {
      const id = scheduledTimers.length + 1
      scheduledTimers.push({ id, fn, cleared: false })
      return id
    },
    clearTimer: (id) => {
      const item = scheduledTimers.find((t) => t.id === id)
      if (item) item.cleared = true
    },
    getParkingOnlyFloors: async () => [{ floorId: 10, branchId: 1, floorName: 'B1', active: true }],
    getParkingOnlyZones: async () => [{ zoneId: 20, floorId: 10, zoneName: 'A', active: true }],
    getParkingOnlySeats: async () => ({
      seats: [{ seatId: 133, zoneId: 20, seatNo: 'A-03', active: true, occupancyStatus: 'EMPTY' }],
      occupiedSeatIds: [],
      occupiedRecords: [],
    }),
    createParkingOnlySession: async (req) => {
      createdRequest = req
      return uploadGate.promise
    },
    getLatestParkingOnlySession: async () => latestServerSession,
    getParkingOnlySession: async () => {
      pollCalls += 1
      return sessionPollResponse
    },
    saveParkingOnlyResult: async () => {
      saveCalls += 1
      return { recordId: 99, branchId: 1, seatId: 133, vehicleId: 501, plateNumber: '12가3456', entryTime: '2026-12-24T14:30:00', exitTime: null, status: 'PARKED' }
    },
  })

  await store.loadFloors('1')
  store.setZoneId('20')
  await flushMicrotasks()
  store.setParkingEngine('slot')
  store.setVehicleRetentionSecInput('2.4')
  store.setVideoFile({ name: 'lot.mp4', size: 4096 })

  // 1) 페이지 구독 시작 후 업로드 시작
  const unsub1 = store.subscribe(() => {})
  const startPromise = store.startAnalysis({ adminId: 1, adminBranchId: 1 })
  assert.equal(store.getSnapshot().phase, 'uploading')
  assert.equal(createdRequest.vehicleRetentionSec, 2.4)

  // 시작 후 입력값을 바꿔도 이미 전송된 분석 요청에 영향 없음
  store.setVehicleRetentionSecInput('1.5')
  assert.equal(store.getSnapshot().submittedOptions.vehicleRetentionSec, 2.4)

  // 2) 업로드 중 다른 페이지 이동 (화면 구독 해제) -> 업로드 중단·URL 해제 안 함
  unsub1()
  assert.equal(revokedUrls.length, 0)
  assert.equal(store.getSnapshot().phase, 'uploading')

  // 업로드 중 복귀 시 latest=204가 와도 업로드를 덮어쓰지 않는다
  latestServerSession = null
  await store.syncWithServer({ adminId: 1, adminBranchId: 1, branchId: '1' })
  assert.equal(store.getSnapshot().phase, 'uploading')

  // 백그라운드 업로드 완료 -> RUNNING 및 단일 폴링 예약
  uploadGate.resolve({ sessionId: 'po-sess-1', status: 'RUNNING', analysisOptions: { vehicleRetentionSec: 2.4 } })
  await startPromise
  assert.equal(store.getSnapshot().phase, 'running')
  assert.equal(scheduledTimers.filter((t) => !t.cleared).length, 1)

  // 3) 분석 중 페이지 이동 후 복귀: latest=200(RUNNING) 동기화해도 중복 폴링을 만들지 않는다
  latestServerSession = sessionPollResponse
  await store.syncWithServer({ adminId: 1, adminBranchId: 1, branchId: '1' })
  assert.equal(scheduledTimers.filter((t) => !t.cleared).length, 1)

  // 폴링 실행으로 COMPLETED 전환
  sessionPollResponse = {
    ...sessionPollResponse,
    status: 'COMPLETED',
    stage: 'COMPLETED',
    progress: 100,
    results: [{ analysisVehicleId: 'v-1', seatId: 133, seatNo: 'A-03', parkingStatus: 'PARKED', saveBlocked: false, record: null }],
  }
  const activeTimer = scheduledTimers.find((t) => !t.cleared)
  await activeTimer.fn()
  assert.equal(pollCalls, 1)
  assert.equal(store.getSnapshot().phase, 'completed')
  assert.equal(extractParkingOnlyAnalysisLogs(store.getSnapshot().session).length, 1)
  assert.equal(saveCalls, 0) // 완료만으로 저장 API 호출 금지

  // 4) 완료 후 사용자가 번호판/입차 시각을 수동 입력하고 다른 페이지 다녀와도 결과와 미저장 입력이 유지된다
  store.changeRowField('v-1', 'plateNumber', '12가3456')
  store.changeRowField('v-1', 'entryTime', '2026-12-24T14:30')
  latestServerSession = sessionPollResponse
  await store.syncWithServer({ adminId: 1, adminBranchId: 1, branchId: '1' })
  assert.equal(store.getSnapshot().rowStates['v-1'].plateNumber, '12가3456')
  assert.equal(store.getSnapshot().rowStates['v-1'].entryTime, '2026-12-24T14:30')
  assert.equal(store.getSnapshot().video.url, 'blob:parking-only-preview')
  assert.equal(saveCalls, 0) // 페이지 복귀만으로 저장 API 호출 금지

  // 5) 다른 관리자/지점으로 전환되면 이전 사용자 결과가 노출되지 않고 미리보기 URL도 해제된다
  store.setScope(2, 2)
  assert.equal(store.getSnapshot().session, null)
  assert.equal(store.getSnapshot().video.file, null)
  assert.deepEqual(revokedUrls, ['blob:parking-only-preview'])
})

test('기능 분리: 주차하기 스토어와 번호판 매칭 분석 스토어는 입력·영상·세션·결과가 서로 섞이지 않는다', async () => {
  const parkingStore = createWookParkingOnlyStore({
    createObjectURL: () => 'blob:parking-only',
    revokeObjectURL: () => {},
    getLatestParkingOnlySession: async () => ({
      sessionId: 'po-only-99',
      branchId: 1,
      floorId: 10,
      zoneId: 20,
      parkingEngine: 'slot',
      analysisOptions: { vehicleRetentionSec: 2.0 },
      status: 'COMPLETED',
      results: [{ analysisVehicleId: 'po-v1', seatId: 133, seatNo: 'A-03', parkingStatus: 'PARKED', saveBlocked: false }],
    }),
  })
  const v2Store = createWookAnalysisStore({
    createObjectURL: () => 'blob:v2-video',
    revokeObjectURL: () => {},
    getLatestAnalysisSession: async () => ({
      session_id: 'v2-sess-77',
      branch_id: 1,
      zone_id: 12,
      status: 'COMPLETED',
      last_event_seq: 3,
      analysisOptions: { vehicleRetentionSec: 2.6, plateFrameStep: 4, plateLostFrames: 20, plateMaxOcrRuns: 10 },
      vehicles: [{ analysis_vehicle_id: 'V-77', plate: '88가8888', ocr_status: 'OK', match_status: 'MATCHED', parking_status: 'PARKED', seat_ids: [101], latest_version: 1 }],
    }),
  })

  parkingStore.setVehicleRetentionSecInput('2.0')
  parkingStore.setVideoFile({ name: 'only.mp4', size: 100 })
  v2Store.setSelection({ vehicleRetentionSec: '2.6', plateFrameStep: '4', plateLostFrames: '20', plateMaxOcrRuns: '10' })
  v2Store.setVideoFile('plate', { name: 'plate.mp4', size: 200 })

  await parkingStore.syncWithServer({ adminId: 1, adminBranchId: 1, branchId: '1' })
  await v2Store.syncWithServer({ adminId: 1, branchId: 1 })

  assert.equal(parkingStore.getSnapshot().session.sessionId, 'po-only-99')
  assert.equal(parkingStore.getSnapshot().selection.vehicleRetentionSecInput, '2.0')
  assert.equal(v2Store.getSnapshot().run.sessionId, 'v2-sess-77')
  assert.equal(v2Store.getSnapshot().selection.vehicleRetentionSec, '2.6')
  assert.equal(v2Store.getSnapshot().selection.plateFrameStep, '4')

  // 한쪽 결과를 초기화해도 다른 쪽 결과와 설정은 그대로 유지된다
  parkingStore.clearResults()
  assert.equal(parkingStore.getSnapshot().session, null)
  assert.equal(v2Store.getSnapshot().run.sessionId, 'v2-sess-77')
  assert.equal(v2Store.getSnapshot().run.vehicles['v:V-77'].match.plate, '88가8888')
})
