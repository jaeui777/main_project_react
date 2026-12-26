/** Current occupancy comes only from a freshly queried DB response, never a video snapshot. */
export function buildCurrentSeatStates({ zoneSeats = [], logs = [] } = {}) {
  const latestLog = new Map()
  for (const log of logs) {
    if (log?.originSeatId != null) latestLog.set(String(log.originSeatId), log)
  }
  return zoneSeats.filter((seat) => seat?.seatId != null || seat?.seat_id != null).map((raw) => {
    const seatId = String(raw.seatId ?? raw.seat_id)
    const open = raw.openRecordSummary ?? {}
    const status = String(raw.occupancyStatus ?? raw.occupancy_status ?? 'UNKNOWN').toUpperCase()
    const dbOccupancyStatus = ['EMPTY', 'OCCUPIED'].includes(status) ? status : 'UNKNOWN'
    const recordId = raw.recordId ?? open.recordId ?? null
    const log = latestLog.get(seatId)
    const sameRecord = recordId != null && log?.recordId != null && String(recordId) === String(log.recordId)
    const departurePending = dbOccupancyStatus === 'OCCUPIED' && sameRecord && log?.applyStatus === 'SAVING'
    const saveFailed = dbOccupancyStatus === 'OCCUPIED' && sameRecord && log?.applyStatus === 'FAILED'
    const isAdminDisabled = raw.active === false || raw.adminDisabled === true || raw.admin_disabled === true
    let displayLabel = dbOccupancyStatus === 'EMPTY' ? '사용 가능' : dbOccupancyStatus === 'OCCUPIED' ? '점유됨' : '점유 미확인'
    let displayTone = dbOccupancyStatus === 'EMPTY' ? 'available' : dbOccupancyStatus === 'OCCUPIED' ? 'occupied' : 'muted'
    if (isAdminDisabled) {
      displayLabel = dbOccupancyStatus === 'EMPTY' ? '물리적 빈자리 · 사용금지' : `${displayLabel} · 사용금지`
      displayTone = 'disabled'
    } else if (saveFailed) {
      displayLabel = '점유됨 · 저장 실패'; displayTone = 'bad'
    } else if (departurePending) {
      displayLabel = '이탈 감지 · 저장 중'; displayTone = 'warn'
    }
    return {
      seatId, seatNo: raw.seatNo ?? raw.seat_no ?? seatId,
      seatType: raw.seatType ?? null, active: !isAdminDisabled, isAdminDisabled,
      dbOccupancyStatus,
      plateNumber: dbOccupancyStatus === 'OCCUPIED' ? raw.plateNumber ?? open.plateNumber ?? null : null,
      vehicleId: raw.vehicleId ?? null, recordId,
      recordStatus: raw.recordStatus ?? null,
      departurePending, saveFailed, failureReason: saveFailed ? log.failureReason ?? 'DB 저장 실패' : '',
      lastDepartedPlate: dbOccupancyStatus === 'EMPTY' && log?.applyStatus === 'SAVED' ? log.plateNumber ?? null : null,
      lastSavedAt: log?.savedAt ?? null, restoredAt: sameRecord ? log?.undoneAt ?? null : null,
      displayLabel, displayTone,
    }
  })
}
