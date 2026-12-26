import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSeatMapGeometry, buildSeatPolygon } from '../src/utils/seatGeometry.js'
import { validatePhotoAnalysisResult } from '../src/hooks/useWookParkingManagement.js'

test('사진의 좌우 7면을 실제 좌표로 유지하며 저장된 정규화 좌표도 같은 위치로 복원한다', () => {
  const width = 1672
  const height = 941
  const lines = [65, 186, 295, 407, 523, 646, 760, 891]
  const seats = []
  for (const [side, left, right] of [['left', 174, 666], ['right', 1006, 1497]]) {
    for (let i = 0; i < 7; i += 1) {
      seats.push({
        detectedId: `${side}-${i + 1}`,
        seatNo: `${side}-${i + 1}`,
        polygon: [[left, lines[i]], [right, lines[i]], [right, lines[i + 1]], [left, lines[i + 1]]],
      })
    }
  }
  const preview = buildSeatMapGeometry({ width, height, seats })
  const saved = buildSeatMapGeometry({
    width,
    height,
    seats: seats.map((seat, i) => ({
      ...seat,
      seatId: i + 1,
      polygon: seat.polygon.map(([x, y]) => [x / width, y / height]),
    })),
    normalized: true,
  })
  assert.equal(preview.items.length, 14)
  assert.equal(saved.items.length, 14)
  for (let i = 0; i < 14; i += 1) {
    assert.ok(Math.abs(preview.items[i].centerX - saved.items[i].centerX) < 1e-8)
    assert.ok(Math.abs(preview.items[i].centerY - saved.items[i].centerY) < 1e-8)
  }
  assert.equal(preview.items[0].centerX, preview.items[6].centerX)
  assert.ok(preview.items[0].centerY < preview.items[6].centerY)
  assert.ok(preview.items[7].centerX > preview.items[0].centerX)
  assert.equal(preview.items[0].centerY, preview.items[7].centerY)
})

test('좌표 누락·이미지 밖 좌표·면적 0인 검출 결과는 미리보기와 저장 대상으로 받지 않는다', () => {
  const analysis = {
    analysisId: 'photo-1',
    zoneId: 20,
    baseRevision: 0,
    imageSize: { width: 800, height: 720 },
    seats: [{ detectedId: 'left-01', polygon: [[10, 10], [110, 10], [110, 80], [10, 80]] }],
  }
  assert.equal(validatePhotoAnalysisResult(analysis).valid, true)
  const invalid = [
    null,
    [[1, 1], [2, 2], [3, 3]],
    [[-1, 0], [10, 0], [10, 10]],
    [[0, 0], [801, 0], [10, 10]],
    [[0, 0], [10, 0], [10, 721]],
    [[null, 0], [10, 0], [10, 10]],
    [[0, 0], [10, Infinity], [10, 10]],
  ]
  for (const polygon of invalid) {
    const seats = [{ detectedId: 'bad', polygon }]
    assert.equal(buildSeatMapGeometry({ width: 800, height: 720, seats }), null)
    assert.equal(validatePhotoAnalysisResult({ ...analysis, seats }).valid, false)
  }
  assert.equal(buildSeatPolygon([[0, 0], [2, 0], [2, 1]], { width: 800, height: 720, normalized: true }), null)
  assert.equal(buildSeatMapGeometry({ width: null, height: null, seats: analysis.seats }), null)
})

test('일부 DB 주차면에 좌표가 없으면 다른 면을 숨기지 않고 기존 번호 표시로 전환한다', () => {
  assert.equal(buildSeatMapGeometry({
    width: 800,
    height: 720,
    normalized: true,
    seats: [
      { seatId: 1, polygon: [[0.1, 0.1], [0.4, 0.1], [0.4, 0.2], [0.1, 0.2]] },
      { seatId: 2, polygon: null },
    ],
  }), null)
})

test('사진과 검출 다각형은 하나의 SVG 좌표계를 사용하고 저장 배치는 선택 가능한 실제 위치를 표시한다', async () => {
  const [{ createServer }, React, { renderToStaticMarkup }] = await Promise.all([
    import('vite'), import('react'), import('react-dom/server'),
  ])
  const server = await createServer({
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })
  try {
    const { default: WookSeatGeometry } = await server.ssrLoadModule('/src/components/parking/WookSeatGeometry.jsx')
    const geometry = buildSeatMapGeometry({
      width: 800,
      height: 720,
      seats: [{ seatId: 101, seatNo: 'B-01', polygon: [[90, 56], [350, 56], [350, 172], [90, 172]] }],
    })
    const preview = renderToStaticMarkup(React.createElement(WookSeatGeometry, {
      geometry,
      imageUrl: 'blob:test-photo',
      label: '사진 검출 1면',
    }))
    assert.match(preview, /viewBox="0 0 800 720"/)
    assert.match(preview, /<image href="blob:test-photo" x="0" y="0" width="800" height="720"/)
    assert.match(preview, /<polygon points="90,56 350,56 350,172 90,172"/)
    assert.match(preview, /<text x="220" y="114"/)
    assert.match(preview, />B-01<\/text>/)
    assert.doesNotMatch(preview, /role="button"/)

    const saved = renderToStaticMarkup(React.createElement(WookSeatGeometry, {
      geometry,
      label: '현재 배치',
      getSeatStatus: () => 'occupied',
      isSeatSelected: () => true,
      onSeatSelect() {},
    }))
    assert.match(saved, /wpm-seat-map__seat--occupied is-selected/)
    assert.match(saved, /role="button" tabindex="0" aria-label="B-01" aria-pressed="true"/)
    assert.doesNotMatch(saved, /<image/)

    const page = await server.ssrLoadModule('/src/pages/wook.jsx')
    const panel = await server.ssrLoadModule('/src/components/parking/WookSeatPhotoReplacePanel.jsx')
    assert.equal(typeof page.default, 'function')
    assert.equal(typeof panel.default, 'function')
  } finally {
    await server.close()
  }
})
