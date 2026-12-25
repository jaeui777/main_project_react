import test from 'node:test'
import assert from 'node:assert/strict'
import { photoConfidence, formatPhotoConfidence, summarizePhotoConfidence } from '../src/utils/photoAnalysisPresentation.js'
import { buildSavedSeatMapGeometry } from '../src/utils/seatGeometry.js'
import { getZoneLayout } from '../src/api/wookParkingManagementApi.js'

test('주차면별 실제 점수만 집계하며 누락은 미제공, 실제 0은 0.0%로 구분한다', () => {
  const seats = [{ confidence: 0.9 }, { confidence: 0.8 }, { confidence: 0 }, {}, { confidence: null }]
  const summary = summarizePhotoConfidence(seats)
  assert.equal(summary.total, 5)
  assert.equal(summary.measured, 3)
  assert.ok(Math.abs(summary.average - 1.7 / 3) < 1e-10)
  assert.equal(summary.minimum, 0)
  assert.equal(formatPhotoConfidence(0), '0.0%')
  assert.equal(formatPhotoConfidence(0.93), '93.0%')
  for (const value of [null, undefined, -1, 1.1, NaN, Infinity, '', '0.93', true]) {
    assert.equal(photoConfidence(value), null)
    assert.equal(formatPhotoConfidence(value), '미제공')
  }
})

test('저장 배치 API의 픽셀 좌표를 다시 정규화하지 않고 사진 위치로 표시한다', async () => {
  const layout = await getZoneLayout(20, {
    fetchImpl: async () => new Response(JSON.stringify({
      zoneId: 20, referenceWidth: 1000, referenceHeight: 500, revision: 1,
      seats: [{ seatId: 101, seatNo: 'B-01', polygon: [[10, 10], [100, 10], [100, 100], [10, 100]], confidence: 0.93 }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  const geometry = buildSavedSeatMapGeometry(layout)
  assert.ok(geometry)
  assert.equal(geometry.items[0].points, '10,10 100,10 100,100 10,100')
  assert.equal(geometry.items[0].centerX, 55)
  assert.equal(geometry.items[0].seat.confidence, 0.93)
})

test('저장 버튼은 대기·저장 후에도 보이며 검토 전에는 이유와 함께 비활성, 준비된 분석에서만 활성화한다', async () => {
  const [{ createServer }, React, { renderToStaticMarkup }] = await Promise.all([
    import('vite'), import('react'), import('react-dom/server'),
  ])
  const server = await createServer({
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    appType: 'custom', logLevel: 'error',
  })
  try {
    const { default: Actions } = await server.ssrLoadModule('/src/components/parking/WookPhotoSaveActions.jsx')
    const { default: Confidence } = await server.ssrLoadModule('/src/components/parking/WookSeatConfidence.jsx')
    const { default: Panel } = await server.ssrLoadModule('/src/components/parking/WookSeatPhotoReplacePanel.jsx')
    const render = (props) => renderToStaticMarkup(React.createElement(Actions, props))
    const saveButton = (html) => html.match(/<button[^>]*wpm-save-button[^>]*>/)?.[0]
    const analysis = { seats: [{ detectedId: 'd1', seatNo: 'B-01', confidence: 0.93 }] }
    const idle = render({ savedSeatCount: 14 })
    assert.match(idle, /분석 결과 저장/)
    assert.match(saveButton(idle), /disabled/)
    assert.match(idle, /현재 저장된 주차면 14면/)
    const saved = render({ saveMessage: '배치 교체 완료', savedSeatCount: 14 })
    assert.match(saved, /분석 결과 저장/)
    assert.match(saved, /배치 교체 완료/)
    assert.match(saveButton(saved), /disabled/)
    const blocked = render({ analysis, commitCheck: { allowed: false, reason: '매핑을 검토해 주세요.' } })
    assert.match(blocked, /매핑을 검토해 주세요/)
    assert.match(saveButton(blocked), /disabled/)
    const ready = render({ analysis, commitCheck: { allowed: true } })
    assert.doesNotMatch(saveButton(ready), /disabled/)
    for (const props of [{ analyzing: true }, { saving: true }, { disabled: true }]) {
      assert.match(saveButton(render({ analysis, commitCheck: { allowed: true }, ...props })), /disabled/)
    }
    const confidence = renderToStaticMarkup(React.createElement(Confidence, { seats: analysis.seats, pending: true }))
    assert.match(confidence, /B-01/)
    assert.match(confidence, /93\.0%/)
    assert.match(confidence, /점수 제공 1\/1면/)
    const legacy = renderToStaticMarkup(React.createElement(Confidence, { seats: [{ seatId: 1, seatNo: 'B-01' }] }))
    assert.match(legacy, /미제공/)
    assert.doesNotMatch(legacy, /0\.0%/)
    const panel = renderToStaticMarkup(React.createElement(Panel, {
      floorId: 5, zone: { zoneId: 20, zoneName: 'B' }, layout: { revision: 1, seats: analysis.seats },
    }))
    assert.match(panel, /분석 결과 저장/)
    assert.match(panel, /93\.0%/)
  } finally {
    await server.close()
  }
})
