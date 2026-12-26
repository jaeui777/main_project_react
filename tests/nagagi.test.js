import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import {
  NagagiApiError,
  cancelNagagiSession,
  createNagagiSession,
  exitNagagiDetection,
  getLatestNagagiSession,
  getNagagiPushStatusLabel,
  getNagagiSession,
  streamNagagiEvents,
} from '../src/api/nagagiApi.js'
import { createNagagiStore } from '../src/stores/nagagiStoreCore.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value))
    },
    removeItem: (key) => {
      map.delete(key)
    },
    dump: () => Object.fromEntries(map.entries()),
  }
}

function makeDetection(overrides = {}) {
  return {
    detectionId: 'det-1',
    plateNumber: '12가3456',
    recognitionStatus: 'CONFIRMED',
    videoTimeMs: 4200,
    recognizedAt: '2026-06-01T10:00:05+09:00',
    vehicleId: 101,
    memberId: 201,
    recordId: 301,
    recordStatus: 'EXITING',
    entryTime: '2026-06-01T08:30:00+09:00',
    exitTime: null,
    parkedMinutes: 90,
    freeMinutes: 10,
    totalFee: 4000,
    paidAmount: 0,
    amountDue: 4000,
    paymentState: 'UNPAID',
    pushStatus: 'ACCEPTED',
    canExit: true,
    blockReason: null,
    ...overrides,
  }
}

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createChunkedStreamResponse(chunks, status = 200) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'application/x-ndjson' },
  })
}

async function flushMicrotasks(turns = 8) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

test('nagagiApi 계약: 세션 생성, latest 204/200, 상태 조회, NDJSON 청크 스트림, 출차 409, 중단, 오류 구분', async () => {
  const calls = []
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options })

    if (url.endsWith('/api/admin/nagagi/v1/sessions') && options.method === 'POST') {
      assert.ok(options.body instanceof FormData)
      assert.equal(options.body.get('requestId'), 'req-upload-1')
      assert.equal(options.credentials, 'include')
      return new Response(
        JSON.stringify({
          sessionId: 'sess-1',
          analysisStatus: 'RUNNING',
          lastSeq: 0,
          mediaUrl: '/api/admin/nagagi/v1/sessions/sess-1/media',
        }),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      )
    }

    if (url.endsWith('/api/admin/nagagi/v1/sessions/latest')) {
      return new Response(null, { status: 204 })
    }

    if (url.endsWith('/api/admin/nagagi/v1/sessions/sess-1')) {
      return new Response(
        JSON.stringify({
          sessionId: 'sess-1',
          analysisStatus: 'COMPLETED',
          progress: 100,
          lastSeq: 3,
          mediaUrl: '/api/admin/nagagi/v1/sessions/sess-1/media',
          detections: [makeDetection()],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    if (url.includes('/api/admin/nagagi/v1/sessions/sess-1/events?afterSeq=0')) {
      const line1 = JSON.stringify({
        schemaVersion: 1,
        sessionId: 'sess-1',
        seq: 1,
        type: 'started',
        data: { analysisStatus: 'RUNNING' },
      })
      const line2 = JSON.stringify({
        schemaVersion: 1,
        sessionId: 'sess-1',
        seq: 2,
        type: 'detection_updated',
        data: makeDetection({ plateNumber: '34나5678' }),
      })
      return createChunkedStreamResponse([
        `${line1.slice(0, 20)}`,
        `${line1.slice(20)}\n\n${line2.slice(0, 35)}`,
        `${line2.slice(35)}\n`,
      ])
    }

    if (url.endsWith('/api/admin/nagagi/v1/sessions/sess-1/detections/det-1/exit')) {
      const body = JSON.parse(options.body)
      assert.equal(body.requestId, 'req-exit-409')
      return new Response(
        JSON.stringify({ code: 'NOT_EXITING', message: '출차 중 상태의 차량만 출차 처리할 수 있습니다.' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      )
    }

    if (url.endsWith('/api/admin/nagagi/v1/sessions/sess-1/cancel')) {
      return new Response(
        JSON.stringify({
          sessionId: 'sess-1',
          analysisStatus: 'CANCELED',
          progress: 40,
          lastSeq: 2,
          mediaUrl: '/api/admin/nagagi/v1/sessions/sess-1/media',
          detections: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    if (url.endsWith('/api/admin/nagagi/v1/sessions/sess-401')) {
      return new Response(JSON.stringify({ code: 'UNAUTHORIZED', message: '인증 만료' }), { status: 401 })
    }

    if (url.endsWith('/api/admin/nagagi/v1/sessions/sess-410')) {
      return new Response(JSON.stringify({ code: 'SESSION_EXPIRED', message: '세션 만료' }), { status: 410 })
    }

    throw new TypeError('Failed to fetch')
  }

  const fakeFile = new Blob(['video-bytes'], { type: 'video/mp4' })
  const created = await createNagagiSession(
    { file: fakeFile, requestId: 'req-upload-1' },
    { fetchImpl: fakeFetch, originOverride: '' },
  )
  assert.equal(created.sessionId, 'sess-1')
  assert.equal(created.analysisStatus, 'RUNNING')
  assert.equal(created.mediaUrl, '/api/admin/nagagi/v1/sessions/sess-1/media')

  const latest = await getLatestNagagiSession({ fetchImpl: fakeFetch, originOverride: '' })
  assert.equal(latest, null)

  const session = await getNagagiSession('sess-1', { fetchImpl: fakeFetch, originOverride: '' })
  assert.equal(session.detections.length, 1)
  assert.equal(session.detections[0].plateNumber, '12가3456')

  const received = []
  await streamNagagiEvents('sess-1', {
    afterSeq: 0,
    fetchImpl: fakeFetch,
    originOverride: '',
    onEvent: (event) => received.push(event),
  })
  assert.equal(received.length, 2)
  assert.equal(received[0].type, 'started')
  assert.equal(received[1].data.plateNumber, '34나5678')

  await assert.rejects(
    () => exitNagagiDetection('sess-1', 'det-1', { requestId: 'req-exit-409' }, { fetchImpl: fakeFetch, originOverride: '' }),
    (err) => err instanceof NagagiApiError && err.status === 409 && err.kind === 'conflict',
  )

  const canceled = await cancelNagagiSession('sess-1', { fetchImpl: fakeFetch, originOverride: '' })
  assert.equal(canceled.analysisStatus, 'CANCELED')

  await assert.rejects(
    () => getNagagiSession('sess-401', { fetchImpl: fakeFetch, originOverride: '' }),
    (err) => err instanceof NagagiApiError && err.kind === 'auth_expired' && err.unauthorized,
  )
  await assert.rejects(
    () => getNagagiSession('sess-410', { fetchImpl: fakeFetch, originOverride: '' }),
    (err) => err instanceof NagagiApiError && err.kind === 'session_expired' && err.expired,
  )
  await assert.rejects(
    () => getNagagiSession('sess-net', { fetchImpl: fakeFetch, originOverride: '' }),
    (err) => err instanceof NagagiApiError && err.kind === 'network' && err.network,
  )
})

test('페이지 이동(unmount) 중에도 업로드·스트림 분석이 유지되고 재방문 시 중복 업로드 없이 복구된다', async () => {
  const storage = createMemoryStorage()
  const streamDeferred = createDeferred()
  let emitEvent = null
  let streamAborted = false
  let createCalls = 0
  let streamCalls = 0
  let cancelCalls = 0
  let getSessionCalls = 0

  const serverDetections = []

  const store = createNagagiStore({
    storage,
    createRequestId: () => 'req-fixed-1',
    createSession: async ({ file, requestId }) => {
      createCalls += 1
      assert.equal(requestId, 'req-fixed-1')
      assert.equal(file.name, 'exit-gate.mp4')
      return {
        sessionId: 'sess-nav-1',
        analysisStatus: 'RUNNING',
        progress: 0,
        lastSeq: 0,
        mediaUrl: '/api/admin/nagagi/v1/sessions/sess-nav-1/media',
        detections: [],
        error: null,
      }
    },
    getLatestSession: async () => null,
    getSession: async (sessionId) => {
      getSessionCalls += 1
      return {
        sessionId,
        analysisStatus: 'RUNNING',
        progress: 60,
        lastSeq: 2,
        mediaUrl: `/api/admin/nagagi/v1/sessions/${sessionId}/media`,
        detections: serverDetections.slice(),
        error: null,
      }
    },
    streamEvents: async (sessionId, { afterSeq, signal, onEvent }) => {
      streamCalls += 1
      assert.equal(sessionId, 'sess-nav-1')
      assert.equal(afterSeq, 0)
      emitEvent = onEvent
      signal.addEventListener('abort', () => {
        streamAborted = true
      })
      await streamDeferred.promise
    },
    cancelSession: async () => {
      cancelCalls += 1
      return null
    },
  })

  store.attachPage({ adminId: 7, branchId: 2 })
  await flushMicrotasks()

  await store.startAnalysis({ name: 'exit-gate.mp4', size: 123456 })
  await flushMicrotasks()

  assert.equal(createCalls, 1)
  assert.equal(streamCalls, 1)
  assert.equal(store.getSnapshot().streamConnected, true)

  // 재생 위치만 경량 저장 (File/Blob 전체를 저장하지 않음)
  store.recordPlaybackState({ playbackTimeMs: 7500, paused: false })
  const dumped = storage.dump()
  const savedRaw = dumped['nagagi-recovery:v1:7:2']
  assert.ok(savedRaw)
  const savedJson = JSON.parse(savedRaw)
  assert.equal(savedJson.sessionId, 'sess-nav-1')
  assert.equal(savedJson.playbackTimeMs, 7500)
  assert.equal('file' in savedJson, false)

  // 다른 페이지로 이동 (unmount)
  store.detachPage()
  assert.equal(streamAborted, false)
  assert.equal(cancelCalls, 0)

  // 다른 페이지에 머무는 동안에도 이벤트 수신이 계속 반영됨
  const det1 = makeDetection({ detectionId: 'd-1', plateNumber: '11가1111' })
  serverDetections.push(det1)
  emitEvent({ schemaVersion: 1, sessionId: 'sess-nav-1', seq: 1, type: 'progress', data: { progress: 40 } })
  emitEvent({ schemaVersion: 1, sessionId: 'sess-nav-1', seq: 2, type: 'detection_updated', data: det1 })

  assert.equal(store.getSnapshot().detections.length, 1)
  assert.equal(store.getSnapshot().detections[0].plateNumber, '11가1111')
  assert.equal(store.getSnapshot().lastSeq, 2)

  // 재방문 (StrictMode 이중 mount 시뮬레이션 포함)
  store.attachPage({ adminId: 7, branchId: 2 })
  store.attachPage({ adminId: 7, branchId: 2 })
  await flushMicrotasks()

  assert.equal(createCalls, 1) // 재업로드 없음
  assert.equal(streamCalls, 1) // 중복 스트림 없음
  assert.equal(getSessionCalls, 1) // 복귀 시 최신 서버 상태 1회 동기화 (중복 mount 병합)
  assert.equal(store.getPlaybackState().playbackTimeMs, 7500)

  // 정리
  streamDeferred.resolve()
  await flushMicrotasks()
})

test('새로고침 시 latest API와 저장된 복구 정보로 복원하고 중복 seq/detectionId를 방지하며 afterSeq로 재연결한다', async () => {
  const storage = createMemoryStorage()
  storage.setItem(
    'nagagi-recovery:v1:7:2',
    JSON.stringify({ sessionId: 'sess-reload-1', lastSeq: 2, playbackTimeMs: 9100, paused: true }),
  )

  const streamAfterSeqs = []
  let streamAttempt = 0
  const timers = []

  const det1 = makeDetection({ detectionId: 'd-1', plateNumber: '22나2222', totalFee: 2000, amountDue: 2000 })
  const det1Updated = makeDetection({ detectionId: 'd-1', plateNumber: '22나2222', totalFee: 2000, amountDue: 0, paymentState: 'PAID', paidAmount: 2000 })
  const det2 = makeDetection({ detectionId: 'd-2', plateNumber: '33다3333', totalFee: 5000, amountDue: 5000 })

  let serverStatus = 'RUNNING'
  let serverLastSeq = 2

  const store = createNagagiStore({
    storage,
    setTimeoutImpl: (fn) => {
      const id = timers.length + 1
      timers.push({ id, fn, cleared: false })
      return id
    },
    clearTimeoutImpl: (id) => {
      const item = timers.find((t) => t.id === id)
      if (item) item.cleared = true
    },
    getLatestSession: async () => ({
      sessionId: 'sess-reload-1',
      analysisStatus: 'RUNNING',
      progress: 30,
      lastSeq: 2,
      mediaUrl: '/api/admin/nagagi/v1/sessions/sess-reload-1/media',
      detections: [det1],
      error: null,
    }),
    getSession: async () => ({
      sessionId: 'sess-reload-1',
      analysisStatus: serverStatus,
      progress: serverStatus === 'COMPLETED' ? 100 : 50,
      lastSeq: serverLastSeq,
      mediaUrl: '/api/admin/nagagi/v1/sessions/sess-reload-1/media',
      detections: serverStatus === 'COMPLETED'
        ? [det1Updated, det2]
        : (serverLastSeq >= 3 ? [det1Updated] : [det1]),
      error: null,
    }),
    streamEvents: async (_sessionId, { afterSeq, onEvent }) => {
      streamAfterSeqs.push(afterSeq)
      streamAttempt += 1
      if (streamAttempt === 1) {
        // 중복 seq=2 무시, seq=3 반영 후 일시 연결 끊김
        onEvent({ schemaVersion: 1, sessionId: 'sess-reload-1', seq: 2, type: 'detection_updated', data: makeDetection({ detectionId: 'd-dup', plateNumber: '99무9999' }) })
        onEvent({ schemaVersion: 1, sessionId: 'sess-reload-1', seq: 3, type: 'detection_updated', data: det1Updated })
        serverLastSeq = 3
        throw new NagagiApiError('일시적 스트림 끊김', { status: 0, kind: 'network' })
      }
      // 재연결에서는 afterSeq=3으로 요청하고 중복 seq=3 무시 + seq=4,5 반영
      onEvent({ schemaVersion: 1, sessionId: 'sess-reload-1', seq: 3, type: 'detection_updated', data: det1 })
      onEvent({ schemaVersion: 1, sessionId: 'sess-reload-1', seq: 4, type: 'detection_updated', data: det2 })
      serverStatus = 'COMPLETED'
      serverLastSeq = 5
      onEvent({ schemaVersion: 1, sessionId: 'sess-reload-1', seq: 5, type: 'completed', data: { analysisStatus: 'COMPLETED', progress: 100 } })
    },
  })

  store.attachPage({ adminId: 7, branchId: 2 })
  await flushMicrotasks()

  assert.deepEqual(streamAfterSeqs, [2])
  assert.equal(store.getPlaybackState().playbackTimeMs, 9100)
  assert.equal(store.getSnapshot().reconnecting, true)
  assert.equal(store.getSnapshot().detections.length, 1)
  assert.equal(store.getSnapshot().detections[0].paymentState, 'PAID')

  // 예약된 재연결 타이머 실행
  const reconnectTimer = timers.find((t) => !t.cleared)
  assert.ok(reconnectTimer)
  reconnectTimer.fn()
  await flushMicrotasks(12)

  assert.deepEqual(streamAfterSeqs, [2, 3])
  assert.equal(store.getSnapshot().analysisStatus, 'COMPLETED')
  assert.equal(store.getSnapshot().detections.length, 2)
  assert.deepEqual(store.getSnapshot().detections.map((d) => d.detectionId), ['d-1', 'd-2'])
  assert.equal(store.getSnapshot().detections[0].paymentState, 'PAID')
})

test('미정산 EXITING 차량은 출차 가능하며 결제 상태를 PAID로 바꾸지 않고, 다른 상태는 출차를 차단한다', async () => {
  const exitCalls = []
  const occupancyEvents = []
  const firstExitDeferred = createDeferred()

  const unpaidExiting = makeDetection({
    detectionId: 'd-unpaid',
    plateNumber: '44라4444',
    recordStatus: 'EXITING',
    paymentState: 'UNPAID',
    amountDue: 3500,
    canExit: true,
    blockReason: null,
  })
  const secondExiting = makeDetection({
    detectionId: 'd-second',
    plateNumber: '55마5555',
    recordStatus: 'EXITING',
    paymentState: 'FREE',
    totalFee: 0,
    amountDue: 0,
    canExit: true,
    blockReason: null,
  })
  const parkedRow = makeDetection({
    detectionId: 'd-parked',
    plateNumber: '66바6666',
    recordStatus: 'PARKED',
    canExit: false,
    blockReason: '주차 중 상태는 출차 처리할 수 없습니다.',
  })
  const enteredRow = makeDetection({
    detectionId: 'd-entered',
    plateNumber: '77사7777',
    recordStatus: 'ENTERED',
    canExit: true, // 서버가 잘못 true를 줘도 프론트에서 EXITING만 허용
    blockReason: null,
  })
  const unlinkedRow = makeDetection({
    detectionId: 'd-unlinked',
    plateNumber: '88아8888',
    vehicleId: null,
    memberId: null,
    recordId: null,
    recordStatus: null,
    totalFee: null,
    paidAmount: null,
    amountDue: null,
    paymentState: null,
    pushStatus: 'NO_MEMBER',
    canExit: false,
    blockReason: '연결된 주차 기록이 없습니다.',
  })

  const store = createNagagiStore({
    storage: createMemoryStorage(),
    onOccupancyChanged: (detail) => occupancyEvents.push(detail),
    getLatestSession: async () => ({
      sessionId: 'sess-exit-rules',
      analysisStatus: 'COMPLETED',
      progress: 100,
      lastSeq: 10,
      mediaUrl: '/api/admin/nagagi/v1/sessions/sess-exit-rules/media',
      detections: [unpaidExiting, secondExiting, parkedRow, enteredRow, unlinkedRow],
      error: null,
    }),
    exitDetection: async (_sessionId, detectionId, { requestId }) => {
      exitCalls.push({ detectionId, requestId })
      if (detectionId === 'd-unpaid') {
        await firstExitDeferred.promise
        // 서버는 미정산 상태로 EXITED 반환
        return makeDetection({
          ...unpaidExiting,
          recordStatus: 'EXITED',
          exitTime: '2026-06-01T10:05:00+09:00',
          paymentState: 'UNPAID',
          amountDue: 3500,
          canExit: false,
        })
      }
      return makeDetection({
        ...secondExiting,
        recordStatus: 'EXITED',
        exitTime: '2026-06-01T10:05:02+09:00',
        canExit: false,
      })
    },
  })

  await store.syncWithServer({ adminId: 1, branchId: 1 })

  // PARKED, ENTERED, 미연결 차량은 요청 자체를 차단
  assert.equal(await store.exitDetection('d-parked'), null)
  assert.equal(await store.exitDetection('d-entered'), null)
  assert.equal(await store.exitDetection('d-unlinked'), null)
  assert.equal(exitCalls.length, 0)

  // 미정산 EXITING 차량 출차 요청 중에는 해당 행만 잠기고 다른 행은 정상 처리 가능
  const p1 = store.exitDetection('d-unpaid')
  const p1Dup = store.exitDetection('d-unpaid') // 중복 클릭 차단
  assert.deepEqual(store.getSnapshot().exitingIds, ['d-unpaid'])

  const p2 = store.exitDetection('d-second') // 다른 행은 동시 처리 가능
  await p2
  assert.equal(await p1Dup, null)
  assert.equal(exitCalls.length, 2)

  firstExitDeferred.resolve()
  await p1

  const snap = store.getSnapshot()
  const updatedUnpaid = snap.detections.find((d) => d.detectionId === 'd-unpaid')
  const updatedSecond = snap.detections.find((d) => d.detectionId === 'd-second')
  assert.equal(updatedUnpaid.recordStatus, 'EXITED')
  assert.equal(updatedUnpaid.paymentState, 'UNPAID') // PAID로 임의 변경 금지
  assert.equal(updatedUnpaid.amountDue, 3500)
  assert.equal(updatedSecond.recordStatus, 'EXITED')
  assert.equal(snap.exitingIds.length, 0)
  assert.equal(occupancyEvents.length, 2)
})

test('분석 완료 후 화면이 열려 있으면 앱 결제로 EXITED된 행을 상태 API 폴링으로 갱신하고 unmount 시 폴링만 중지한다', async () => {
  const timers = []
  const occupancyEvents = []
  let pollCount = 0
  let cancelCalls = 0

  const initialParked = makeDetection({
    detectionId: 'd-app-pay',
    plateNumber: '99자9999',
    recordStatus: 'PARKED',
    paymentState: 'UNPAID',
    amountDue: 2500,
    canExit: false,
    blockReason: '주차 중 상태입니다.',
  })

  const store = createNagagiStore({
    storage: createMemoryStorage(),
    statusPollIntervalMs: 3000,
    onOccupancyChanged: (detail) => occupancyEvents.push(detail),
    setTimeoutImpl: (fn, ms) => {
      const id = timers.length + 1
      timers.push({ id, fn, ms, cleared: false })
      return id
    },
    clearTimeoutImpl: (id) => {
      const item = timers.find((t) => t.id === id)
      if (item) item.cleared = true
    },
    getLatestSession: async () => ({
      sessionId: 'sess-app-pay',
      analysisStatus: 'COMPLETED',
      progress: 100,
      lastSeq: 6,
      mediaUrl: '/api/admin/nagagi/v1/sessions/sess-app-pay/media',
      detections: [initialParked],
      error: null,
    }),
    getSession: async () => {
      pollCount += 1
      return {
        sessionId: 'sess-app-pay',
        analysisStatus: 'COMPLETED',
        progress: 100,
        lastSeq: 6,
        mediaUrl: '/api/admin/nagagi/v1/sessions/sess-app-pay/media',
        detections: [
          makeDetection({
            ...initialParked,
            recordStatus: 'EXITED',
            exitTime: '2026-06-01T10:12:00+09:00',
            paidAmount: 2500,
            amountDue: 0,
            paymentState: 'PAID',
            canExit: false,
            blockReason: null,
          }),
        ],
        error: null,
      }
    },
    cancelSession: async () => {
      cancelCalls += 1
      return null
    },
  })

  store.attachPage({ adminId: 3, branchId: 1 })
  await flushMicrotasks()

  assert.equal(store.getSnapshot().statusWatching, true)
  const activeTimer = timers.find((t) => !t.cleared)
  assert.ok(activeTimer)
  assert.equal(activeTimer.ms, 3000)

  // 폴링 실행 -> 앱 결제로 EXITED + PAID 전환 반영
  activeTimer.fn()
  await flushMicrotasks(10)

  assert.equal(pollCount, 1)
  const updated = store.getSnapshot().detections[0]
  assert.equal(updated.recordStatus, 'EXITED')
  assert.equal(updated.paymentState, 'PAID')
  assert.equal(updated.amountDue, 0)
  assert.equal(occupancyEvents.length, 1)
  // 모든 차량이 EXITED이므로 추가 폴링 중단
  assert.equal(store.getSnapshot().statusWatching, false)

  store.detachPage()
  assert.equal(cancelCalls, 0)
})

test('명시적 분석 중단 버튼만 cancel API를 호출한다', async () => {
  let cancelCalls = 0
  let streamAborted = false
  const streamDeferred = createDeferred()

  const store = createNagagiStore({
    storage: createMemoryStorage(),
    getLatestSession: async () => ({
      sessionId: 'sess-cancel-1',
      analysisStatus: 'RUNNING',
      progress: 25,
      lastSeq: 1,
      mediaUrl: '/api/admin/nagagi/v1/sessions/sess-cancel-1/media',
      detections: [],
      error: null,
    }),
    streamEvents: async (_sessionId, { signal }) => {
      signal.addEventListener('abort', () => {
        streamAborted = true
      })
      await streamDeferred.promise
    },
    cancelSession: async (sessionId) => {
      cancelCalls += 1
      assert.equal(sessionId, 'sess-cancel-1')
      return {
        sessionId,
        analysisStatus: 'CANCELED',
        progress: 25,
        lastSeq: 2,
        mediaUrl: '/api/admin/nagagi/v1/sessions/sess-cancel-1/media',
        detections: [],
        error: null,
      }
    },
  })

  store.attachPage({ adminId: 1, branchId: 1 })
  await flushMicrotasks()

  // unmount만으로는 cancel 호출 안 됨
  store.detachPage()
  assert.equal(cancelCalls, 0)
  assert.equal(streamAborted, false)

  // 명시적 cancelAnalysis 호출 시에만 중단
  await store.cancelAnalysis()
  assert.equal(cancelCalls, 1)
  assert.equal(streamAborted, true)
  assert.equal(store.getSnapshot().analysisStatus, 'CANCELED')
  streamDeferred.resolve()
})

test('FCM ACCEPTED 상태는 반드시 "발송 요청 수락"으로 표시한다', () => {
  assert.equal(getNagagiPushStatusLabel('ACCEPTED'), '발송 요청 수락')
  assert.notEqual(getNagagiPushStatusLabel('ACCEPTED'), '수신 완료')
  assert.equal(getNagagiPushStatusLabel('NO_DEVICE'), '등록 기기 없음')
  assert.equal(getNagagiPushStatusLabel('FAILED'), '발송 실패')
})

test('NagagiPage 및 NagagiDetectionTable SSR 렌더링 검증', async () => {
  const vite = await createServer({
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })

  try {
    const mod = await vite.ssrLoadModule('/src/pages/NagagiPage.jsx')
    const { default: NagagiPage, NagagiDetectionTable } = mod

    const pageHtml = renderToStaticMarkup(React.createElement(NagagiPage))
    assert.match(pageHtml, /<h1>출차 번호판 인식<\/h1>/)
    assert.match(pageHtml, /분석 시작/)
    assert.match(pageHtml, /분석 중단/)

    const tableHtml = renderToStaticMarkup(
      React.createElement(NagagiDetectionTable, {
        detections: [
          makeDetection({
            detectionId: 'r-1',
            plateNumber: '12가3456',
            recordStatus: 'EXITING',
            paymentState: 'UNPAID',
            pushStatus: 'ACCEPTED',
            canExit: true,
          }),
          makeDetection({
            detectionId: 'r-2',
            plateNumber: '34나5678',
            vehicleId: null,
            memberId: null,
            recordId: null,
            recordStatus: null,
            totalFee: null,
            paidAmount: null,
            amountDue: null,
            paymentState: null,
            pushStatus: 'FAILED',
            canExit: false,
            blockReason: '등록 차량을 찾을 수 없습니다.',
          }),
        ],
        exitingIds: [],
        rowErrors: {},
      }),
    )

    assert.match(tableHtml, /12가3456/)
    assert.match(tableHtml, /발송 요청 수락/)
    assert.doesNotMatch(tableHtml, /수신 완료/)
    assert.match(tableHtml, /미정산/)
    assert.match(tableHtml, /미정산 상태에서도 출차 처리 가능/)
    assert.match(tableHtml, /34나5678/)
    assert.match(tableHtml, /발송 실패/)
    assert.match(tableHtml, /등록 차량을 찾을 수 없습니다\./)
  } finally {
    await vite.close()
  }
})
