import './WookParkingManagement.css'

export default function WookSeatGeometry({
  geometry,
  imageUrl,
  label,
  getSeatLabel = (seat) => seat.seatNo ?? seat.detectedId ?? String(seat.seatId),
  getSeatStatus = () => 'detected',
  getSeatTitle,
  isSeatSelected = () => false,
  onSeatSelect,
  disabled = false,
}) {
  if (!geometry) return null
  const { width, height, items } = geometry
  const interactive = Boolean(onSeatSelect)
  return (
    <svg
      className={`wpm-seat-map${imageUrl ? ' wpm-seat-map--photo' : ''}`}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      preserveAspectRatio="xMidYMid meet"
      style={{ maxWidth: Math.min(720, 420 * width / height) }}
      role={interactive ? 'group' : 'img'}
      aria-label={label}
    >
      {imageUrl && <image href={imageUrl} x="0" y="0" width={width} height={height} preserveAspectRatio="none" />}
      {items.map(({ seat, points, centerX, centerY, width: seatWidth, height: seatHeight }) => {
        const name = String(getSeatLabel(seat))
        const title = getSeatTitle?.(seat) ?? name
        const selected = isSeatSelected(seat)
        const fontSize = Math.min(width * 0.028, seatHeight * 0.4, seatWidth / (name.length * 0.7 + 1))
        return (
          <g
            key={seat.detectedId ?? seat.seatId}
            className={`wpm-seat-map__seat wpm-seat-map__seat--${getSeatStatus(seat)}${selected ? ' is-selected' : ''}`}
            role={interactive ? 'button' : undefined}
            tabIndex={interactive && !disabled ? 0 : undefined}
            aria-label={interactive ? title : undefined}
            aria-pressed={interactive ? selected : undefined}
            aria-disabled={interactive ? disabled : undefined}
            onClick={interactive && !disabled ? () => onSeatSelect(seat) : undefined}
            onKeyDown={interactive && !disabled ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onSeatSelect(seat)
              }
            } : undefined}
          >
            <title>{title}</title>
            <polygon points={points} vectorEffect="non-scaling-stroke" />
            <text x={centerX} y={centerY} textAnchor="middle" dominantBaseline="central" fontSize={fontSize}>
              {name}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
