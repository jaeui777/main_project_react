/** Map either analysis pixels or stored normalized coordinates to one image plane. */
export function buildSeatPolygon(polygon, { width, height, normalized = false }) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  if (!Array.isArray(polygon) || polygon.length < 3) return null
  const points = []
  for (const point of polygon) {
    if (!Array.isArray(point) || point.length < 2) return null
    if (point[0] == null || point[1] == null || point[0] === '' || point[1] === '') return null
    const x = Number(point[0]) * (normalized ? width : 1)
    const y = Number(point[1]) * (normalized ? height : 1)
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > width || y > height) return null
    points.push([x, y])
  }
  let twiceArea = 0
  let centerX = 0
  let centerY = 0
  for (let i = 0; i < points.length; i += 1) {
    const [x, y] = points[i]
    const [nextX, nextY] = points[(i + 1) % points.length]
    const cross = x * nextY - nextX * y
    twiceArea += cross
    centerX += (x + nextX) * cross
    centerY += (y + nextY) * cross
  }
  if (Math.abs(twiceArea) < 1e-8) return null
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  return {
    points: points.map((point) => point.join(',')).join(' '),
    centerX: centerX / (3 * twiceArea),
    centerY: centerY / (3 * twiceArea),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  }
}

export function buildSeatMapGeometry({ width, height, seats, normalized = false }) {
  width = Number(width)
  height = Number(height)
  if (!Array.isArray(seats) || seats.length === 0) return null
  const items = []
  for (const seat of seats) {
    const polygon = buildSeatPolygon(seat?.polygon, { width, height, normalized })
    // Do not silently hide DB seats that do not have stored geometry yet.
    if (!polygon) return null
    items.push({ seat, ...polygon })
  }
  return { width, height, items }
}

/** GET /zones/{id}/layout returns pixel polygons (the server denormalizes DB storage). */
export function buildSavedSeatMapGeometry(layout) {
  return buildSeatMapGeometry({
    width: layout?.referenceWidth,
    height: layout?.referenceHeight,
    seats: layout?.seats,
  })
}
