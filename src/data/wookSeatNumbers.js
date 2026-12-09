export function numericSeatId(value) {
  return /^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, '') : null
}

export function savedSeatId(seatNo, zoneName) {
  const number = seatNo.trim().toLowerCase()
  const zonePrefix = zoneName.toLowerCase()
  const plainId = numericSeatId(number)
  if (plainId !== null || !number.startsWith(zonePrefix)) return plainId

  return numericSeatId(number.slice(zonePrefix.length).replace(/^-/, ''))
}
