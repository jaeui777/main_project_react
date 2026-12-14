import test from 'node:test'
import assert from 'node:assert/strict'
import { formatFloorOccupancy, summarizeFloorOccupancy } from '../src/utils/floorOccupancy.js'

test('전체 등록 면을 분모로 유지하고 활성 OCCUPIED만 상세 화면과 동일하게 집계한다', () => {
  const zones = [
    { active: true, seats: [
      { active: true, occupancyStatus: 'OCCUPIED' },
      { active: true, occupancyStatus: 'EMPTY' },
      { active: true, occupancyStatus: 'UNKNOWN' },
    ] },
    { active: true, seats: [
      { active: true, occupancyStatus: 'EMPTY' },
      { active: true, occupancyStatus: null },
      { active: false, occupancyStatus: 'OCCUPIED' },
    ] },
  ]
  assert.deepEqual(summarizeFloorOccupancy({ active: true }, zones), { occupied: 1, total: 6 })
  assert.equal(formatFloorOccupancy(summarizeFloorOccupancy({ active: true }, zones)), '1 / 6')
})

test('사용 중지된 층·구역과 비어 있는 층을 구분해 집계한다', () => {
  const zones = [{ active: false, seats: [{ active: true, occupancyStatus: 'OCCUPIED' }] }]
  assert.deepEqual(summarizeFloorOccupancy({ active: true }, zones), { occupied: 0, total: 1 })
  assert.deepEqual(summarizeFloorOccupancy({ active: false }, [{ ...zones[0], active: true }]), { occupied: 0, total: 1 })
  assert.deepEqual(summarizeFloorOccupancy({ active: true }, []), { occupied: 0, total: 0 })
})

test('미조회·조회 실패 상태는 빈 주차장인 0 / 0으로 표시하지 않는다', () => {
  assert.equal(formatFloorOccupancy(undefined), '조회 중')
  assert.equal(formatFloorOccupancy({ error: '조회 오류' }), '조회 실패')
  assert.equal(formatFloorOccupancy({ occupied: 0, total: 0 }), '0 / 0')
})
