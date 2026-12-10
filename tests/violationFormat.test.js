import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDetectedAt, formatElapsed, locationLabel } from '../src/utils/violationFormat.js'

test('감지 시각은 UTC와 오프셋 표현 모두 한국 시각으로 표시한다', () => {
  assert.equal(formatDetectedAt('2026-12-09T01:02:03Z'), '2026.12.09 10:02:03')
  assert.equal(formatDetectedAt('2026-12-09T10:02:03+09:00'), '2026.12.09 10:02:03')
  assert.equal(formatDetectedAt(null), '시각 미확인')
  assert.equal(formatDetectedAt('invalid'), '시각 미확인')
})

test('경과는 자정이나 날짜가 지나도 감지 시각부터 계산하고 음수가 되지 않는다', () => {
  const now = new Date('2026-12-09T10:00:00+09:00').getTime()
  assert.equal(formatElapsed('2026-12-08T08:59:00+09:00', now), '1일 1시간 1분')
  assert.equal(formatElapsed('2026-12-09T09:01:00+09:00', now), '59분')
  assert.equal(formatElapsed('2026-12-09T10:01:00+09:00', now), '1분 미만')
  assert.equal(formatElapsed(null, now), '–')
})

test('위치 없는 기록에 층이나 구역을 만들어 표시하지 않는다', () => {
  assert.equal(locationLabel({ floorName: 'B2', zoneName: 'A', seatNo: 'A-01' }), 'B2 · A 구역 · A-01')
  assert.equal(locationLabel({}), '위치 미확인')
})
