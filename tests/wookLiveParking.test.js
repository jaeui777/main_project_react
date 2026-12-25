import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WOOK_LIVE_PARKING_BASE_PATH,
  cancelLiveParkingSession,
  createLiveParkingSession,
  createWookLiveParkingController,
  deriveLiveParkingDisplay,
  getLiveParkingSession,
  normalizeLiveParkingSession,
  resolveLiveParkingVideoUrl,
} from '../src/api/wookLiveParkingApi.js'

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

/* ───────── 1. Spring API 계약 검증 ───────── */

test('API 계약: 두 영상 multipart 업로드(202), 상태 조회(GET), 취소(POST)와 video_url 노출 조건을 검증한다', async () => {
  assert.equal(WOOK_LIVE_PARKING_BASE_PATH, '/api/admin/wook-live-parking/v1')

  let createCall = null
  const created = await createLiveParkingSession(
    {
      plateVideo: new Blob(['plate-bytes'], { type: 'video/mp4' }),
      parkingVideo: new Blob(['parking-bytes'], { type: 'video/mp4' }),
      zoneId: 17,
    },
    {
      fetchImpl: async (url, init) => {
        createCall = { url, init }
        return jsonResponse({ session_id: 'lp-1', status: 'QUEUED' }, 202)
      },
    },
  )
  assert.equal(created.sessionId, 'lp-1')
  assert.equal(created.status, 'QUEUED')
  assert.equal(created.httpStatus, 202)
  assert.match(createCall.url, /\/api\/admin\/wook-live-parking\/v1\/sessions$/)
  assert.equal(createCall.init.method, 'POST')
  assert.equal(createCall.init.credentials, 'include')
  assert.deepEqual([...createCall.init.body.keys()], ['plateVideo', 'parkingVideo', 'zoneId'])
  assert.equal(createCall.init.body.get('zoneId'), '17')

  // ANALYZING 중에는 서버가 video_url을 내려보내더라도 READY 전에는 노출하지 않는다
  const analyzing = await getLiveParkingSession('lp-1', {
    originOverride: '',
    fetchImpl: async (url, init) => {
      assert.match(url, /\/api\/admin\/wook-live-parking\/v1\/sessions\/lp-1$/)
      assert.equal(init.method, 'GET')
      assert.equal(init.credentials, 'include')
      assert.equal(init.cache, 'no-store')
      return jsonResponse({
        session_id: 'lp-1',
        status: 'ANALYZING',
        stage: 'PARKING',
        processed_frames: 120,
        total_frames: null,
        video_url: '/api/admin/wook-live-parking/v1/sessions/lp-1/video',
        error: null,
      })
    },
  })
  assert.equal(analyzing.status, 'ANALYZING')
  assert.equal(analyzing.stage, 'PARKING')
  assert.equal(analyzing.processedFrames, 120)
  assert.equal(analyzing.totalFrames, null)
  assert.equal(analyzing.videoUrl, null)

  // READY일 때만 video_url을 재생 주소로 반환한다
  const ready = normalizeLiveParkingSession({
    session_id: 'lp-1',
    status: 'READY',
    stage: 'ENCODING',
    processed_frames: 500,
    total_frames: 500,
    video_url: '/api/admin/wook-live-parking/v1/sessions/lp-1/video',
    error: null,
  }, { originOverride: '' })
  assert.equal(ready.videoUrl, '/api/admin/wook-live-parking/v1/sessions/lp-1/video')
  assert.equal(resolveLiveParkingVideoUrl('javascript:alert(1)'), null)

  let cancelCall = null
  const canceled = await cancelLiveParkingSession('lp-1', {
    keepalive: true,
    fetchImpl: async (url, init) => {
      cancelCall = { url, init }
      return jsonResponse({ session_id: 'lp-1', status: 'CANCELED' })
    },
  })
  assert.match(cancelCall.url, /\/api\/admin\/wook-live-parking\/v1\/sessions\/lp-1\/cancel$/)
  assert.equal(cancelCall.init.method, 'POST')
  assert.equal(cancelCall.init.credentials, 'include')
  assert.equal(cancelCall.init.keepalive, true)
  assert.equal(canceled.status, 'CANCELED')
})

/* ───────── 2. 진행 문구·단계별 표시 및 임의 퍼센트 금지 검증 ───────── */

test('상태 표시: 분석 중·분석 영상 생성 중을 사실대로 표시하고 total_frames가 null이면 임의 퍼센트를 만들지 않는다', () => {
  const plateNoTotal = deriveLiveParkingDisplay({
    phase: 'polling',
    status: 'ANALYZING',
    stage: 'PLATE',
    processedFrames: 85,
    totalFrames: null,
    videoUrl: null,
  })
  assert.equal(plateNoTotal.label, '분석 중')
  assert.equal(plateNoTotal.stageName, '번호판 분석 단계')
  assert.equal(plateNoTotal.stagePercent, null)
  assert.match(plateNoTotal.progressText, /번호판 분석 단계 85 프레임 처리됨/)
  assert.doesNotMatch(plateNoTotal.progressText, /%/)

  const encodingWithTotal = deriveLiveParkingDisplay({
    phase: 'polling',
    status: 'ENCODING',
    stage: 'ENCODING',
    processedFrames: 250,
    totalFrames: 1000,
    videoUrl: null,
  })
  assert.equal(encodingWithTotal.label, '분석 영상 생성 중')
  assert.equal(encodingWithTotal.stagePercent, 25)
  assert.match(encodingWithTotal.progressText, /분석 영상 생성 단계 250 \/ 1,000 프레임 \(25%\)/)
  assert.equal(encodingWithTotal.canPlayVideo, false)

  const ready = deriveLiveParkingDisplay({
    phase: 'terminal',
    status: 'READY',
    stage: 'ENCODING',
    processedFrames: 1000,
    totalFrames: 1000,
    videoUrl: '/api/admin/wook-live-parking/v1/sessions/lp-1/video',
  })
  assert.equal(ready.label, '완료')
  assert.equal(ready.canPlayVideo, true)
})

/* ───────── 3. 비중첩 폴링, READY 종료, 중지, 세션 혼입 차단, 이탈 정리 ───────── */

test('컨트롤러: 비중첩 폴링으로 진행 상태를 갱신하고 READY에서 폴링을 중단하며 완료 영상은 이탈 시 취소하지 않는다', async () => {
  let activePolls = 0
  let maxConcurrentPolls = 0
  let pollCount = 0
  const canceledIds = []
  const snapshots = [
    { sessionId: 'lp-run', status: 'ANALYZING', stage: 'PLATE', processedFrames: 40, totalFrames: null, videoUrl: null, error: null },
    { sessionId: 'lp-run', status: 'ENCODING', stage: 'ENCODING', processedFrames: 100, totalFrames: 200, videoUrl: null, error: null },
    { sessionId: 'lp-run', status: 'READY', stage: 'ENCODING', processedFrames: 200, totalFrames: 200, videoUrl: '/api/admin/wook-live-parking/v1/sessions/lp-run/video', error: null },
  ]
  const seenStates = []

  const controller = createWookLiveParkingController({
    pollIntervalMs: 15,
    createSession: async () => ({ sessionId: 'lp-run', status: 'QUEUED', httpStatus: 202 }),
    getSession: async () => {
      activePolls += 1
      maxConcurrentPolls = Math.max(maxConcurrentPolls, activePolls)
      const current = snapshots[Math.min(pollCount, snapshots.length - 1)]
      pollCount += 1
      await flush(10)
      activePolls -= 1
      return current
    },
    cancelSession: async (sid) => {
      canceledIds.push(sid)
      return { sessionId: sid, status: 'CANCELED' }
    },
    onStateChange: (next) => seenStates.push(next),
  })

  await controller.start({ plateVideo: new Blob(['a']), parkingVideo: new Blob(['b']), zoneId: 5 })
  await waitUntil(() => controller.getState().status === 'READY')

  assert.equal(maxConcurrentPolls, 1)
  assert.equal(pollCount, 3)
  assert.equal(controller.getState().status, 'READY')
  assert.equal(controller.getState().videoUrl, '/api/admin/wook-live-parking/v1/sessions/lp-run/video')

  // READY 이후에는 추가 폴링이 발생하지 않는다
  await flush(50)
  assert.equal(pollCount, 3)

  // 이미 READY된 영상은 페이지 이탈(dispose) 시 서버 cancel을 보내지 않는다
  controller.dispose()
  assert.deepEqual(canceledIds, [])
})

test('컨트롤러: 중지·새 분석 시작·페이지 이탈 시 이전 세션을 취소하고 이전 세션의 지연 응답 혼입을 차단한다', async () => {
  const canceled = []
  const pollGates = new Map()
  let seq = 0

  // 1) 업로드 중 중지 -> 늦게 도착한 202 세션은 즉시 서버 취소되고 폴링을 시작하지 않는다
  const uploadGate = deferred()
  let pollStartedOnCanceled = false
  const c1 = createWookLiveParkingController({
    pollIntervalMs: 10,
    createSession: async () => uploadGate.promise,
    getSession: async () => {
      pollStartedOnCanceled = true
      return { sessionId: 'late', status: 'READY', stage: null, processedFrames: null, totalFrames: null, videoUrl: '/v', error: null }
    },
    cancelSession: async (sid, opts) => {
      canceled.push({ sid, keepalive: Boolean(opts?.keepalive) })
      return { sessionId: sid, status: 'CANCELED' }
    },
  })
  const start1 = c1.start({ plateVideo: new Blob(['a']), parkingVideo: new Blob(['b']), zoneId: 1 })
  await c1.stop()
  uploadGate.resolve({ sessionId: 'lp-late-202', status: 'QUEUED', httpStatus: 202 })
  await start1
  await flush(10)
  assert.equal(pollStartedOnCanceled, false)
  assert.equal(c1.getState().status, 'CANCELED')
  assert.equal(canceled.some((item) => item.sid === 'lp-late-202'), true)

  // 2) 세션 1 폴링 응답 지연 중 세션 2 시작 -> 세션 1 취소 + 세션 1의 뒤늦은 READY 응답은 완전히 무시
  const c2 = createWookLiveParkingController({
    pollIntervalMs: 15,
    createSession: async () => ({ sessionId: `lp-${++seq}`, status: 'QUEUED', httpStatus: 202 }),
    getSession: async (sid) => {
      const gate = deferred()
      pollGates.set(sid, gate)
      return gate.promise
    },
    cancelSession: async (sid, opts) => {
      canceled.push({ sid, keepalive: Boolean(opts?.keepalive) })
      return { sessionId: sid, status: 'CANCELED' }
    },
  })

  await c2.start({ plateVideo: new Blob(['a1']), parkingVideo: new Blob(['b1']), zoneId: 1 })
  await flush(5)
  assert.equal(c2.getState().sessionId, 'lp-1')

  // 세션 2 시작
  await c2.start({ plateVideo: new Blob(['a2']), parkingVideo: new Blob(['b2']), zoneId: 1 })
  await flush(5)
  assert.equal(c2.getState().sessionId, 'lp-2')
  assert.equal(canceled.some((item) => item.sid === 'lp-1'), true)

  // 세션 1의 지연 READY 응답이 도착해도 세션 2 상태를 덮어쓰지 못한다
  pollGates.get('lp-1').resolve({
    sessionId: 'lp-1',
    status: 'READY',
    stage: 'ENCODING',
    processedFrames: 100,
    totalFrames: 100,
    videoUrl: '/api/admin/wook-live-parking/v1/sessions/lp-1/video',
    error: null,
  })
  await flush(10)
  assert.equal(c2.getState().sessionId, 'lp-2')
  assert.equal(c2.getState().videoUrl, null)
  assert.notEqual(c2.getState().status, 'READY')

  // 세션 2가 진행 중인 상태에서 페이지 이탈(dispose) -> keepalive: true로 취소 요청
  c2.dispose()
  assert.equal(canceled.some((item) => item.sid === 'lp-2' && item.keepalive === true), true)
})

/* ───────── 4. 새 페이지 · 플레이어 · 사이드바 SSR 렌더링 검증 ───────── */

test('화면 렌더링: 실시간 주차분석 페이지, READY 전/후 플레이어, 사이드바 메뉴 연결을 확인한다', async () => {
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
      { default: WookLiveParkingPage },
      { default: WookLiveParkingVideoPlayer },
      { default: Sidebar },
    ] = await Promise.all([
      server.ssrLoadModule('/src/pages/WookLiveParkingPage.jsx'),
      server.ssrLoadModule('/src/pages/WookLiveParkingVideoPlayer.jsx'),
      server.ssrLoadModule('/src/components/layout/Sidebar.jsx'),
    ])

    // 1) 페이지 기본 렌더링: 필수 입력·버튼 표시, 범위 외 기능 미포함
    const pageHtml = renderToStaticMarkup(React.createElement(WookLiveParkingPage))
    assert.match(pageHtml, /실시간 주차분석/)
    assert.match(pageHtml, /번호판 영상/)
    assert.match(pageHtml, /주차 영상/)
    assert.match(pageHtml, /분석 시작/)
    assert.match(pageHtml, /분석 중지/)
    assert.doesNotMatch(pageHtml, /<canvas/i)
    assert.doesNotMatch(pageHtml, /<video/i)
    assert.doesNotMatch(pageHtml, /수동 저장|다운로드|이력 검색|통계 대시보드/)

    // 2) READY 전 플레이어: 원본 영상/video 태그 없이 실제 처리 단계와 프레임만 표시 (임의 % 없음)
    const analyzingDisplay = deriveLiveParkingDisplay({
      phase: 'polling',
      status: 'ANALYZING',
      stage: 'PARKING',
      processedFrames: 120,
      totalFrames: null,
      videoUrl: null,
    })
    const beforeReadyHtml = renderToStaticMarkup(React.createElement(WookLiveParkingVideoPlayer, {
      status: 'ANALYZING',
      videoUrl: null,
      display: analyzingDisplay,
    }))
    assert.doesNotMatch(beforeReadyHtml, /<video/i)
    assert.match(beforeReadyHtml, /분석 중/)
    assert.match(beforeReadyHtml, /주차 분석 단계 120 프레임 처리됨/)
    assert.doesNotMatch(beforeReadyHtml, /%/)

    // 3) READY 후 플레이어: controls, preload="metadata", playsInline, 완성 MP4 src, Canvas 없음
    const readyDisplay = deriveLiveParkingDisplay({
      phase: 'terminal',
      status: 'READY',
      stage: 'ENCODING',
      processedFrames: 500,
      totalFrames: 500,
      videoUrl: '/api/admin/wook-live-parking/v1/sessions/lp-9/video',
    })
    const readyHtml = renderToStaticMarkup(React.createElement(WookLiveParkingVideoPlayer, {
      status: 'READY',
      videoUrl: '/api/admin/wook-live-parking/v1/sessions/lp-9/video',
      display: readyDisplay,
    }))
    assert.match(readyHtml, /<video[^>]*src="\/api\/admin\/wook-live-parking\/v1\/sessions\/lp-9\/video"/)
    assert.match(readyHtml, /controls=""/)
    assert.match(readyHtml, /preload="metadata"/)
    assert.match(readyHtml, /playsInline=""/)
    assert.doesNotMatch(readyHtml, /<canvas/i)

    // 4) 사이드바: 실시간 주차분석 메뉴는 제거되고 기존 실시간 입차 분석 메뉴는 유지된다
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
