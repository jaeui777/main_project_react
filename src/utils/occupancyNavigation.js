const FLOOR_NAME_ORDER = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

export function sortOccupancyFloors(floors) {
  return [...floors].sort((left, right) =>
    (right.floorOrder ?? 0) - (left.floorOrder ?? 0)
    || FLOOR_NAME_ORDER.compare(left.floorName, right.floorName))
}

export function floorOccupancyPath(floorId) {
  return `/occupancy/floors/${encodeURIComponent(String(floorId))}`
}

export function hasOccupancySelection(params) {
  return ['floor', 'space', 'seat'].some((name) => params.has(name))
}

export function resolveOccupancyFloor(floors, { floorId, floorName, legacySpace } = {}) {
  if (!floors) return undefined
  // 명시한 층 ID가 없으면 다른 층을 대신 보여주지 않습니다.
  if (floorId != null) return floors.find((floor) => String(floor.floorId) === String(floorId))
  return floors.find((floor) => floor.floorName === floorName)
    ?? floors.find((floor) => legacySpace?.startsWith(`${floor.floorName}-`))
    ?? floors.find((floor) => floor.floorName === 'B2' && floor.active)
    ?? floors.find((floor) => floor.active)
    ?? floors[0]
}
