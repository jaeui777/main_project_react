import test from 'node:test'
import assert from 'node:assert/strict'
import { floorOccupancyPath, hasOccupancySelection, resolveOccupancyFloor, sortOccupancyFloors } from '../src/utils/occupancyNavigation.js'

test('등록된 층을 실제 높이 순서대로 정렬하고 비활성 층도 유지한다', () => {
  const floors = [
    { floorId: 30, floorName: 'B3', floorOrder: -3, active: true },
    { floorId: 10, floorName: 'B1', floorOrder: -1, active: false },
    { floorId: 40, floorName: '1F', floorOrder: 1, active: true },
  ]
  assert.deepEqual(sortOccupancyFloors(floors).map((floor) => floor.floorName), ['1F', 'B1', 'B3'])
  assert.equal(floors[0].floorName, 'B3')
  assert.equal(sortOccupancyFloors(floors).length, 3)
})

test('층 ID가 명시되면 그 층만 선택하고 존재하지 않는 ID는 다른 층으로 대체하지 않는다', () => {
  const floors = [{ floorId: 21, floorName: 'B1', active: true }, { floorId: 22, floorName: 'B2', active: true }]
  assert.equal(resolveOccupancyFloor(floors, { floorId: '21', floorName: 'B2' }).floorId, 21)
  assert.equal(resolveOccupancyFloor(floors, { floorId: '999' }), undefined)
  assert.equal(resolveOccupancyFloor([], { floorId: '21' }), undefined)
})

test('기존 층 및 주차면 링크로 들어와도 기존 상세 선택을 유지한다', () => {
  const floors = [{ floorId: 21, floorName: 'B1', active: true }, { floorId: 22, floorName: 'B2', active: true }]
  assert.equal(resolveOccupancyFloor(floors, { floorName: 'B1' }).floorId, 21)
  assert.equal(resolveOccupancyFloor(floors, { legacySpace: 'B2-A01' }).floorId, 22)
  assert.equal(hasOccupancySelection(new URLSearchParams('floor=B2&space=B2-A01')), true)
  assert.equal(hasOccupancySelection(new URLSearchParams()), false)
  assert.equal(floorOccupancyPath(21), '/occupancy/floors/21')
})
