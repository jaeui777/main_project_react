import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeZonePhoto,
  createManagedFloor,
  createManagedZone,
  forceExitSeat,
  getManagedFloors,
  getManagedZones,
  getParkingHistory,
  getZoneLayout,
  replaceZoneLayout,
  WookParkingApiError,
} from '../src/api/wookParkingManagementApi.js'
import {
  buildInitialSeatMappings,
  defaultHistoryDateRange,
  evaluateLayoutReplaceCommit,
  formatHistoryDuration,
  formatHistoryExitType,
  formatHistoryLocation,
  suggestNextBasementFloor,
  validateNewFloorInput,
  validatePhotoAnalysisResult,
} from '../src/hooks/useWookParkingManagement.js'

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

/* ───────── 1. 층 추가 (B5 존재 시 B6 제안 & 중복 검사) ───────── */

test('B5가 이미 존재해도 B6(-6)을 기본 제안하고 중복 층 이름과 서버 409 충돌을 처리한다', async () => {
  const existing = [
    { floorId: 1, floorName: 'B1', floorOrder: -1 },
    { floorId: 2, floorName: 'B2', floorOrder: -2 },
    { floorId: 3, floorName: 'B3', floorOrder: -3 },
    { floorId: 4, floorName: 'B4', floorOrder: -4 },
    { floorId: 5, floorName: 'B5', floorOrder: -5 },
  ]
  const suggested = suggestNextBasementFloor(existing)
  assert.equal(suggested.floorName, 'B6')
  assert.equal(suggested.floorOrder, -6)
  assert.equal(suggested.floorType, 'NORMAL')

  assert.match(validateNewFloorInput({ floorName: 'B5', floorOrder: -5, floorType: 'NORMAL', description: '' }, existing), /이미 등록/)
  assert.equal(validateNewFloorInput({ floorName: 'B6', floorOrder: -6, floorType: 'VIP_ONLY', description: '신규층' }, existing), '')

  let capturedBody = null
  const created = await createManagedFloor(
    { requestId: 'req-floor-6', floorName: 'B6', floorOrder: -6, floorType: 'VIP_ONLY', description: '신규층' },
    {
      fetchImpl: async (url, init) => {
        assert.match(url, /\/api\/admin\/wook-parking\/floors$/)
        assert.equal(init.method, 'POST')
        assert.equal(init.credentials, 'include')
        capturedBody = JSON.parse(init.body)
        return jsonResponse({ floorId: 60, floorName: 'B6', floorOrder: -6, floorType: 'VIP_ONLY', description: '신규층', active: true }, 201)
      },
    },
  )
  assert.equal(created.floorId, 60)
  assert.equal(capturedBody.floorOrder, -6)
  assert.equal(capturedBody.branchId, undefined)

  await assert.rejects(
    () => createManagedFloor(
      { requestId: 'req-dup', floorName: 'B6', floorOrder: -6, floorType: 'NORMAL', description: '' },
      { fetchImpl: async () => jsonResponse({ code: 'FLOOR_DUPLICATE', message: '동일한 층 이름이 이미 존재합니다.' }, 409) },
    ),
    (err) => err instanceof WookParkingApiError && err.status === 409 && err.code === 'FLOOR_DUPLICATE',
  )
})

/* ───────── 2. 사진 교체 분석 검증·응답 역전·매핑·충돌 차단 ───────── */

test('사진 분석 응답 검증: 0개 검출, isLatest=false(역전 응답), 구역/리비전 불일치, 잘못된 좌표를 거부한다', () => {
  const validAnalysis = {
    analysisId: 'ana-2',
    zoneId: 20,
    baseRevision: 3,
    isLatest: true,
    imageSize: { width: 1280, height: 720 },
    seats: [
      { detectedId: 'd-1', seatNo: 'A-01', row: 1, polygon: [[0, 0], [10, 0], [10, 10]], occupancyStatus: 'UNKNOWN' },
    ],
    diff: { added: [], retained: [{ detectedId: 'd-1', existingSeatId: 101, seatNo: 'A-01' }], removed: [] },
    conflicts: [],
    mappingRequiresReview: false,
  }

  assert.equal(validatePhotoAnalysisResult(validAnalysis, { expectedZoneId: 20, expectedRevision: 3 }).valid, true)
  assert.equal(validatePhotoAnalysisResult({ ...validAnalysis, isLatest: false }, { expectedZoneId: 20, expectedRevision: 3 }).valid, false)
  assert.equal(validatePhotoAnalysisResult({ ...validAnalysis, zoneId: 99 }, { expectedZoneId: 20, expectedRevision: 3 }).valid, false)
  assert.equal(validatePhotoAnalysisResult({ ...validAnalysis, baseRevision: 2 }, { expectedZoneId: 20, expectedRevision: 3 }).valid, false)
  assert.equal(validatePhotoAnalysisResult({ ...validAnalysis, seats: [] }, { expectedZoneId: 20, expectedRevision: 3 }).valid, false)
  assert.equal(
    validatePhotoAnalysisResult(
      { ...validAnalysis, seats: [{ detectedId: 'd-1', polygon: [[0, 0], [1, 1]] }] },
      { expectedZoneId: 20, expectedRevision: 3 },
    ).valid,
    false,
  )
})

test('사진 교체 저장: 주차 충돌 또는 매핑 미검토 시 저장을 막고, PUT 요청에 polygon·차량·점유 상태를 보내지 않는다', async () => {
  const existingSeats = [
    { seatId: 101, seatNo: 'A-01' },
    { seatId: 102, seatNo: 'A-02' },
  ]
  const analysis = {
    analysisId: 'ana-10',
    zoneId: 20,
    baseRevision: 4,
    isLatest: true,
    seats: [
      { detectedId: 'd-1', seatNo: 'A-01', polygon: [[0, 0], [10, 0], [10, 10]], occupancyStatus: 'UNKNOWN' },
      { detectedId: 'd-2', seatNo: 'A-03', polygon: [[20, 0], [30, 0], [30, 10]], occupancyStatus: 'UNKNOWN' },
    ],
    diff: {
      added: [{ detectedId: 'd-2', seatNo: 'A-03' }],
      retained: [{ detectedId: 'd-1', existingSeatId: 101, seatNo: 'A-01' }],
      removed: [{ existingSeatId: 102, seatNo: 'A-02' }],
    },
    conflicts: [{ seatId: 102, recordId: 901, plateNumber: '12가3456', reason: '미출차 차량 점유 중' }],
    mappingRequiresReview: true,
  }

  const mappings = buildInitialSeatMappings(analysis, existingSeats)
  assert.deepEqual(mappings, { 'd-1': 101, 'd-2': null })

  // 충돌 있으면 차단
  assert.equal(
    evaluateLayoutReplaceCommit({ analysis, mappings, existingSeats, currentRevision: 4, reviewConfirmed: true }).allowed,
    false,
  )

  // 충돌 해소 후에도 mappingRequiresReview=true인데 미확정이면 차단
  const noConflict = { ...analysis, conflicts: [] }
  assert.equal(
    evaluateLayoutReplaceCommit({ analysis: noConflict, mappings, existingSeats, currentRevision: 4, reviewConfirmed: false }).allowed,
    false,
  )
  assert.equal(
    evaluateLayoutReplaceCommit({ analysis: noConflict, mappings, existingSeats, currentRevision: 4, reviewConfirmed: true }).allowed,
    true,
  )

  // 중복 seatId 매핑 차단
  assert.equal(
    evaluateLayoutReplaceCommit({
      analysis: noConflict,
      mappings: { 'd-1': 101, 'd-2': 101 },
      existingSeats,
      currentRevision: 4,
      reviewConfirmed: true,
    }).allowed,
    false,
  )

  // 실제 API 호출 계약 확인
  let sentPhotoForm = null
  const file = new File(['img'], 'lot.jpg', { type: 'image/jpeg' })
  await analyzeZonePhoto(20, { file, requestId: 'req-ana-1', expectedRevision: 4 }, {
    fetchImpl: async (url, init) => {
      assert.match(url, /\/api\/admin\/wook-parking\/zones\/20\/photo-analyses$/)
      sentPhotoForm = init.body
      return jsonResponse(noConflict)
    },
  })
  assert.equal(sentPhotoForm.get('requestId'), 'req-ana-1')
  assert.equal(sentPhotoForm.get('expectedRevision'), '4')

  let sentPutBody = null
  await replaceZoneLayout(20, {
    requestId: 'req-put-1',
    analysisId: 'ana-10',
    expectedRevision: 4,
    mappings: [
      { detectedId: 'd-1', existingSeatId: 101 },
      { detectedId: 'd-2', existingSeatId: null },
    ],
  }, {
    fetchImpl: async (url, init) => {
      assert.match(url, /\/api\/admin\/wook-parking\/zones\/20\/layout$/)
      assert.equal(init.method, 'PUT')
      sentPutBody = JSON.parse(init.body)
      return jsonResponse({ zoneId: 20, revision: 5, addedCount: 1, retainedCount: 1, retiredCount: 1, seats: [] })
    },
  })
  assert.deepEqual(sentPutBody, {
    requestId: 'req-put-1',
    analysisId: 'ana-10',
    expectedRevision: 4,
    mappings: [
      { detectedId: 'd-1', existingSeatId: 101 },
      { detectedId: 'd-2', existingSeatId: null },
    ],
  })
})

/* ───────── 3. 강제 출차 & 구역·배치·이력 API 계약 ───────── */

test('강제 출차는 requestId·recordId·reason만 전송하고 409 충돌을 노출한다', async () => {
  let body = null
  const res = await forceExitSeat(133, { requestId: 'req-exit-1', recordId: 501, reason: '오인식 미출차 정리' }, {
    fetchImpl: async (url, init) => {
      assert.match(url, /\/api\/admin\/wook-parking\/seats\/133\/force-exit$/)
      body = JSON.parse(init.body)
      return jsonResponse({
        auditId: 10,
        recordId: 501,
        vehicleId: 88,
        seatId: 133,
        status: 'EXITED',
        exitTime: '2026-12-24T16:10:00+09:00',
        seatOccupancyStatus: 'EMPTY',
      })
    },
  })
  assert.deepEqual(body, { requestId: 'req-exit-1', recordId: 501, reason: '오인식 미출차 정리' })
  assert.equal(body.adminId, undefined)
  assert.equal(body.exitTime, undefined)
  assert.equal(body.branchId, undefined)
  assert.equal(res.status, 'EXITED')

  await assert.rejects(
    () => forceExitSeat(133, { requestId: 'req-exit-2', recordId: 501, reason: '재시도' }, {
      fetchImpl: async () => jsonResponse({ code: 'RECORD_CONFLICT', message: '다른 차량이 이미 주차되어 있습니다.' }, 409),
    }),
    (err) => err instanceof WookParkingApiError && err.status === 409,
  )
})

test('주차 현황 조회 API와 구역/배치 API가 계약 경로로 호출되고 기간/위치/시간 포맷이 정확하다', async () => {
  const urls = []
  const fetchImpl = async (url, init) => {
    urls.push({ url, method: init.method })
    if (url.endsWith('/floors')) return jsonResponse({ items: [{ floorId: 1, floorName: 'B1', floorOrder: -1 }] })
    if (url.endsWith('/floors/1/zones') && init.method === 'POST') {
      return jsonResponse({ zoneId: 10, floorId: 1, zoneName: 'A', description: '', active: true }, 201)
    }
    if (url.endsWith('/floors/1/zones')) return jsonResponse({ items: [{ zoneId: 10, floorId: 1, zoneName: 'A', active: true }] })
    if (url.endsWith('/zones/10/layout')) return jsonResponse({ zoneId: 10, floorId: 1, revision: 2, seats: [] })
    if (url.includes('/history?')) {
      return jsonResponse({ items: [], page: 0, size: 100, totalElements: 0, totalPages: 0 })
    }
    throw new Error(`unexpected ${url}`)
  }

  await getManagedFloors({ fetchImpl })
  await createManagedZone(1, { requestId: 'req-z1', zoneName: 'A' }, { fetchImpl })
  await getManagedZones(1, { fetchImpl })
  await getZoneLayout(10, { fetchImpl })
  await getParkingHistory({ from: '2026-12-18', to: '2026-12-24', forcedOnly: true, size: 999 }, { fetchImpl })

  // HTTP 500 배치 조회 오류를 빈 배열/성공으로 숨기지 않고, revision=0·polygon=null 정상 응답을 유지한다
  await assert.rejects(
    () => getZoneLayout(10, {
      fetchImpl: async () => jsonResponse({ code: 'INTERNAL_ERROR', message: 'Unknown column revision' }, 500),
    }),
    (err) => err instanceof WookParkingApiError && err.status === 500,
  )

  const zeroRevLayout = await getZoneLayout(10, {
    fetchImpl: async (_url, init) => {
      assert.equal(init.cache, 'no-store')
      return jsonResponse({
        zoneId: 10,
        floorId: 1,
        revision: 0,
        referenceWidth: null,
        referenceHeight: null,
        seats: [
          {
            seatId: 101,
            seatNo: 'A-01',
            seatType: 'NORMAL',
            active: true,
            occupancyStatus: 'OCCUPIED',
            polygon: null,
            openRecordSummary: { recordId: 55, plateNumber: '12가3456', entryTime: '2026-12-24T14:00:00+09:00' },
          },
        ],
      })
    },
  })
  assert.equal(zeroRevLayout.revision, 0)
  assert.equal(zeroRevLayout.seats.length, 1)
  assert.equal(zeroRevLayout.seats[0].polygon, null)
  assert.equal(zeroRevLayout.seats[0].seatNo, 'A-01')
  assert.equal(zeroRevLayout.seats[0].occupancyStatus, 'OCCUPIED')
  assert.equal(zeroRevLayout.seats[0].openRecordSummary.plateNumber, '12가3456')

  // size 최대 100 제한 확인
  assert.match(urls[4].url, /\/api\/admin\/wook-parking\/history\?.*forcedOnly=true&page=0&size=100$/)

  const range = defaultHistoryDateRange(new Date('2026-12-24T15:00:00+09:00'))
  assert.deepEqual(range, { from: '2026-12-18', to: '2026-12-24' })
  assert.equal(formatHistoryLocation({}), '미확정')
  assert.equal(formatHistoryLocation({ branchName: '강남점', floorName: 'B1', zoneName: 'A', seatNo: 'A-01' }), '강남점 / B1 / A구역 / A-01')
  assert.equal(formatHistoryDuration(45), '1분 미만')
  assert.equal(formatHistoryDuration(5100), '1시간 25분')
  assert.equal(formatHistoryExitType(null).label, '미출차')
  assert.equal(formatHistoryExitType('NORMAL').label, '일반 출차')
  assert.equal(formatHistoryExitType('ADMIN_FORCE_EXIT').label, '관리자 강제 출차')
})

/* ───────── 4. 컴포넌트 렌더링 & 사이드바 메뉴 검증 ───────── */

test('화면 렌더링: 층 추가(B6 제안), 강제 출차 확인창, 읽기 전용 주차 현황 표, 사이드바 3개 메뉴가 정확히 렌더링된다', async () => {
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
      { default: WookParkingFloorCreateDialog },
      { default: WookForceExitDialog },
      { WookParkingHistoryTable },
      { default: Sidebar },
    ] = await Promise.all([
      server.ssrLoadModule('/src/components/parking/WookParkingFloorCreateDialog.jsx'),
      server.ssrLoadModule('/src/components/parking/WookForceExitDialog.jsx'),
      server.ssrLoadModule('/src/pages/WookParkingHistoryPage.jsx'),
      server.ssrLoadModule('/src/components/layout/Sidebar.jsx'),
    ])

    // 1) 층 추가 모달: B5 존재 시 B6 / -6 기본값 표시
    const floorHtml = renderToStaticMarkup(React.createElement(WookParkingFloorCreateDialog, {
      existingFloors: [{ floorId: 5, floorName: 'B5', floorOrder: -5 }],
      onCreated() {},
      onClose() {},
    }))
    assert.match(floorHtml, /value="B6"/)
    assert.match(floorHtml, /value="-6"/)

    // 2) 강제 출차 확인 모달: 차량번호, 위치, 입차 시각, 필수 사유
    const exitHtml = renderToStaticMarkup(React.createElement(WookForceExitDialog, {
      floorName: 'B1',
      zoneName: 'A',
      seat: {
        seatId: 133,
        seatNo: 'A-05',
        openRecordSummary: { recordId: 777, plateNumber: '12가3456', entryTime: '2026-12-24T14:30:00+09:00' },
      },
      onClose() {},
      onSuccess() {},
    }))
    assert.match(exitHtml, /12가3456/)
    assert.match(exitHtml, /B1 · ZONE A · A-05/)
    assert.match(exitHtml, /2026\.12\.24 14:30:00/)
    assert.match(exitHtml, /강제 취소 사유/)

    // 3) 주차 현황 확인 표: 읽기 전용(수정/삭제/강제 취소 버튼 없음), 미출차(-), 위치 미확정, 강제 출차 상세 표시
    const historyHtml = renderToStaticMarkup(React.createElement(WookParkingHistoryTable, {
      state: {
        status: 'loaded',
        page: 0,
        size: 20,
        totalElements: 2,
        totalPages: 1,
        error: '',
        items: [
          {
            recordId: 901,
            plateNumber: '12가3456',
            branchName: '강남점',
            floorName: 'B1',
            zoneName: 'A',
            seatNo: 'A-05',
            entryTime: '2026-12-24T13:00:00+09:00',
            exitTime: '2026-12-24T14:20:00+09:00',
            durationSeconds: 4800,
            status: 'EXITED',
            exitType: 'ADMIN_FORCE_EXIT',
            forcedExitAdminName: '김관리',
            forcedExitReason: '미출차 수동 정리',
            forcedExitAt: '2026-12-24T14:20:00+09:00',
          },
          {
            recordId: 902,
            plateNumber: '34나5678',
            branchName: null,
            floorName: null,
            zoneName: null,
            seatNo: null,
            entryTime: '2026-12-24T15:00:00+09:00',
            exitTime: null,
            durationSeconds: 600,
            status: 'ENTERED',
            exitType: null,
          },
        ],
      },
      onRetry() {},
      onPageChange() {},
    }))
    assert.match(historyHtml, /관리자 강제 출차/)
    assert.match(historyHtml, /김관리/)
    assert.match(historyHtml, /미출차 수동 정리/)
    assert.match(historyHtml, /미확정/)
    assert.match(historyHtml, />-</)
    assert.doesNotMatch(historyHtml, /강제 취소|삭제|수정/)

    // 4) 사이드바: 분석하기 하위 4개 메뉴 순서 및 /admin/wook-parking-history 활성 상태
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/admin/wook-parking-history'] },
        React.createElement(Sidebar),
      ),
    )
    const idx1 = sidebarHtml.indexOf('class="sidebar__sublink" href="/admin/wook-analysis/v2"')
    const idx2 = sidebarHtml.indexOf('class="sidebar__sublink" href="/admin/wook-live-analysis"')
    const idx3 = sidebarHtml.indexOf('class="sidebar__sublink" href="/admin/wook-exit"')
    const idx4 = sidebarHtml.indexOf('href="/admin/wook-parking-history"')
    assert.ok(idx1 !== -1 && idx2 !== -1 && idx3 !== -1 && idx4 !== -1 && idx1 < idx2 && idx2 < idx3 && idx3 < idx4)
    assert.doesNotMatch(sidebarHtml, /href="\/admin\/wook-parking-only"/)
    assert.match(sidebarHtml, /aria-current="page" class="sidebar__sublink active" href="\/admin\/wook-parking-history"[^>]*>주차 현황 확인<\/a>/)
  } finally {
    await server.close()
  }
})
