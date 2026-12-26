// 주차 원본 영상 위 투명 Canvas 오버레이 좌표 변환 및 렌더러.
// - object-fit: contain의 실제 영상 표시 영역(여백 포함), 원본 비율, devicePixelRatio를 정확히 반영합니다.
// - 좌표 보간 없이 현재 재생 시각에 관측된 실제 프레임 좌표만 그립니다.

function clamp01(value) {
  if (!Number.isFinite(value)) return 0
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

/**
 * CSS object-fit: contain 적용 시 컨테이너 내부에서 실제 영상이 차지하는 CSS 픽셀 사각형을 계산합니다.
 * 반환: { x, y, width, height } 또는 유효하지 않은 크기일 때 null
 */
export function computeContainRect({ containerWidth, containerHeight, mediaWidth, mediaHeight }) {
  if (
    !Number.isFinite(containerWidth) || containerWidth <= 0
    || !Number.isFinite(containerHeight) || containerHeight <= 0
    || !Number.isFinite(mediaWidth) || mediaWidth <= 0
    || !Number.isFinite(mediaHeight) || mediaHeight <= 0
  ) {
    return null
  }

  const containerAspect = containerWidth / containerHeight
  const mediaAspect = mediaWidth / mediaHeight

  let width
  let height
  let x
  let y

  if (mediaAspect > containerAspect) {
    // 가로 기준 맞춤 (상하 레터박스 여백)
    width = containerWidth
    height = containerWidth / mediaAspect
    x = 0
    y = (containerHeight - height) / 2
  } else {
    // 세로 기준 맞춤 (좌우 필러박스 여백)
    height = containerHeight
    width = containerHeight * mediaAspect
    x = (containerWidth - width) / 2
    y = 0
  }

  return { x, y, width, height }
}

/**
 * 0~1 정규화 좌표를 실제 영상 표시 사각형(containRect)의 CSS 픽셀 좌표로 변환합니다.
 */
export function mapNormalizedPointToCanvas([nx, ny], containRect) {
  return [
    containRect.x + clamp01(Number(nx)) * containRect.width,
    containRect.y + clamp01(Number(ny)) * containRect.height,
  ]
}

/**
 * 정규화 bbox [x1, y1, x2, y2]를 containRect 기준 CSS 픽셀 사각형으로 변환합니다.
 */
export function mapNormalizedBboxToCanvas(bbox, containRect) {
  if (!Array.isArray(bbox) || bbox.length !== 4 || !containRect) return null
  const x1 = containRect.x + clamp01(Number(bbox[0])) * containRect.width
  const y1 = containRect.y + clamp01(Number(bbox[1])) * containRect.height
  const x2 = containRect.x + clamp01(Number(bbox[2])) * containRect.width
  const y2 = containRect.y + clamp01(Number(bbox[3])) * containRect.height
  const width = Math.max(0, x2 - x1)
  const height = Math.max(0, y2 - y1)
  if (width <= 0 || height <= 0) return null
  return { x: x1, y: y1, width, height }
}

/**
 * 컨테이너 CSS 크기와 devicePixelRatio에 맞춰 Canvas backing store 크기를 동기화합니다.
 */
export function syncCanvasBackingSize(canvas, containerWidth, containerHeight, devicePixelRatio = 1) {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1
  const cssWidth = Math.max(0, Number(containerWidth) || 0)
  const cssHeight = Math.max(0, Number(containerHeight) || 0)
  const backingWidth = Math.max(1, Math.round(cssWidth * dpr))
  const backingHeight = Math.max(1, Math.round(cssHeight * dpr))

  if (canvas.width !== backingWidth) canvas.width = backingWidth
  if (canvas.height !== backingHeight) canvas.height = backingHeight

  return {
    cssWidth,
    cssHeight,
    backingWidth,
    backingHeight,
    scaleX: cssWidth > 0 ? backingWidth / cssWidth : dpr,
    scaleY: cssHeight > 0 ? backingHeight / cssHeight : dpr,
    dpr,
  }
}

function trackPalette(track) {
  if (track.parkingStatus === 'PARKED') {
    return {
      stroke: '#22c55e',
      fill: 'rgba(34, 197, 94, 0.14)',
      badgeBg: 'rgba(21, 128, 61, 0.94)',
      badgeText: '#ffffff',
    }
  }
  if (track.parkingStatus === 'WRONG_PARKING') {
    return {
      stroke: '#ef4444',
      fill: 'rgba(239, 68, 68, 0.16)',
      badgeBg: 'rgba(185, 28, 28, 0.94)',
      badgeText: '#ffffff',
    }
  }
  if (track.matchedPlate) {
    return {
      stroke: '#3b82f6',
      fill: 'rgba(59, 130, 246, 0.14)',
      badgeBg: 'rgba(29, 78, 216, 0.94)',
      badgeText: '#ffffff',
    }
  }
  return {
    stroke: '#f59e0b',
    fill: 'rgba(245, 158, 11, 0.12)',
    badgeBg: 'rgba(17, 24, 39, 0.88)',
    badgeText: '#fef3c7',
  }
}

function drawRoundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height - r)
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  ctx.lineTo(x + r, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function drawSeats(ctx, layout, containRect, occupiedSeatIds, occupiedSeatNos) {
  if (!layout?.seats?.length) return

  ctx.save()
  ctx.font = '600 11px Pretendard, "Malgun Gothic", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  for (const seat of layout.seats) {
    if (!seat.polygon || seat.polygon.length < 3) continue
    const points = seat.polygon.map((point) => mapNormalizedPointToCanvas(point, containRect))
    const occupied = (seat.seatId && occupiedSeatIds?.has(seat.seatId))
      || (seat.seatNo && occupiedSeatNos?.has(seat.seatNo))

    ctx.beginPath()
    ctx.moveTo(points[0][0], points[0][1])
    for (let i = 1; i < points.length; i += 1) {
      ctx.lineTo(points[i][0], points[i][1])
    }
    ctx.closePath()

    ctx.fillStyle = occupied ? 'rgba(34, 197, 94, 0.24)' : 'rgba(148, 163, 184, 0.14)'
    ctx.strokeStyle = occupied ? 'rgba(74, 222, 128, 0.9)' : 'rgba(226, 232, 240, 0.65)'
    ctx.lineWidth = occupied ? 2 : 1.25
    ctx.fill()
    ctx.stroke()

    if (seat.seatNo) {
      let cx = 0
      let cy = 0
      for (const [px, py] of points) {
        cx += px
        cy += py
      }
      cx /= points.length
      cy /= points.length

      const labelWidth = ctx.measureText(seat.seatNo).width + 8
      const labelHeight = 16
      drawRoundedRect(ctx, cx - labelWidth / 2, cy - labelHeight / 2, labelWidth, labelHeight, 4)
      ctx.fillStyle = occupied ? 'rgba(21, 128, 61, 0.85)' : 'rgba(15, 23, 42, 0.68)'
      ctx.fill()

      ctx.fillStyle = '#f8fafc'
      ctx.fillText(seat.seatNo, cx, cy + 0.5)
    }
  }

  ctx.restore()
}

function drawTracks(ctx, tracks, containRect) {
  if (!tracks?.length) return

  ctx.save()
  ctx.font = '700 13px Pretendard, "Malgun Gothic", sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'

  for (const track of tracks) {
    const box = mapNormalizedBboxToCanvas(track.bbox, containRect)
    if (!box) continue

    const palette = trackPalette(track)

    // 차량 박스
    ctx.fillStyle = palette.fill
    ctx.fillRect(box.x, box.y, box.width, box.height)
    ctx.strokeStyle = palette.stroke
    ctx.lineWidth = 2.5
    ctx.strokeRect(box.x, box.y, box.width, box.height)

    // 차량 상단 라벨
    const text = track.displayLabel || track.primaryLabel || ''
    if (!text) continue

    const padX = 8
    const tagHeight = 24
    const textWidth = ctx.measureText(text).width
    const tagWidth = Math.min(containRect.width - 4, textWidth + padX * 2)

    let tagX = box.x
    if (tagX + tagWidth > containRect.x + containRect.width - 2) {
      tagX = containRect.x + containRect.width - tagWidth - 2
    }
    if (tagX < containRect.x + 2) {
      tagX = containRect.x + 2
    }

    let tagY = box.y - tagHeight - 4
    if (tagY < containRect.y + 2) {
      tagY = Math.min(containRect.y + containRect.height - tagHeight - 2, box.y + 4)
    }

    drawRoundedRect(ctx, tagX, tagY, tagWidth, tagHeight, 5)
    ctx.fillStyle = palette.badgeBg
    ctx.fill()

    ctx.fillStyle = palette.badgeText
    ctx.fillText(text, tagX + padX, tagY + tagHeight / 2 + 0.5, Math.max(10, tagWidth - padX * 2))
  }

  ctx.restore()
}

export function clearLiveOverlay(canvas) {
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.restore()
}

/**
 * 현재 프레임의 레이아웃 polygon과 차량 bbox/라벨을 Canvas에 렌더링합니다.
 */
export function renderLiveOverlay({
  canvas,
  containerWidth,
  containerHeight,
  mediaWidth,
  mediaHeight,
  devicePixelRatio = 1,
  renderState,
}) {
  if (!canvas) return null
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const size = syncCanvasBackingSize(canvas, containerWidth, containerHeight, devicePixelRatio)
  ctx.setTransform(size.scaleX, 0, 0, size.scaleY, 0, 0)
  ctx.clearRect(0, 0, size.cssWidth, size.cssHeight)

  const resolvedMediaW = (Number.isFinite(mediaWidth) && mediaWidth > 0 ? mediaWidth : null)
    ?? renderState?.frame?.sourceWidth
    ?? renderState?.layout?.sourceWidth
    ?? null
  const resolvedMediaH = (Number.isFinite(mediaHeight) && mediaHeight > 0 ? mediaHeight : null)
    ?? renderState?.frame?.sourceHeight
    ?? renderState?.layout?.sourceHeight
    ?? null

  const containRect = computeContainRect({
    containerWidth: size.cssWidth,
    containerHeight: size.cssHeight,
    mediaWidth: resolvedMediaW,
    mediaHeight: resolvedMediaH,
  })
  if (!containRect) return null

  drawSeats(ctx, renderState?.layout, containRect, renderState?.occupiedSeatIds, renderState?.occupiedSeatNos)
  drawTracks(ctx, renderState?.tracks, containRect)

  return containRect
}
