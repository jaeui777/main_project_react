// 공지사항 보내기 > 앱 테스트 알림 상태·표시 유틸리티

export function formatPushDateTime(value) {
  if (value === null || value === undefined || value === '') return '-'
  return String(value).replace('T', ' ').slice(0, 19)
}

/** 선택한 회원 소유의 기기 목록만 걸러냅니다. */
export function filterMemberInstallations(installations = [], memberId) {
  const target = memberId === null || memberId === undefined || memberId === '' ? null : String(memberId)
  if (!target) return []
  return (installations ?? []).filter((item) => {
    if (!item?.installationId) return false
    if (item.memberId === null || item.memberId === undefined) return true
    return String(item.memberId) === target
  })
}

/**
 * 선택한 회원의 수신 기기 선택값을 결정합니다.
 * - 회원 최초 선택 시: 기기가 1개면 자동 선택, 여러 개이거나 없으면 빈 값(명시 선택).
 * - 동일 회원 새로고침 시: 기존 선택이 목록에 남아 있을 때만 유지하고, 사라져도 다른 기기로 몰래 바꾸지 않습니다.
 */
export function selectMemberInstallation(installations = [], previousId = '', { isInitialForMember = false } = {}) {
  const ids = (installations ?? []).map((item) => item.installationId).filter(Boolean)
  if (isInitialForMember) {
    return ids.length === 1 ? ids[0] : ''
  }
  return previousId && ids.includes(previousId) ? previousId : ''
}

/**
 * 회원의 차량별 주차 상태와 위치 정보를 표시용으로 정리합니다.
 * 위치가 없는 항목은 임의의 값으로 채우지 않고 null로 둡니다.
 */
export function describeMemberVehicle(entry, index = 0) {
  const vehicle = entry?.vehicle ?? {}
  const record = entry?.record ?? null
  const location = entry?.location ?? null

  const plateNumber = vehicle.plateNumber ?? record?.plateNumber ?? '-'
  const vehicleId = vehicle.vehicleId ?? record?.vehicleId ?? null

  let statusLabel = '현재 주차 안 함'
  let statusTone = 'muted'
  let hasActiveRecord = false

  if (record) {
    const status = String(record.status ?? '').trim().toUpperCase()
    if (status === 'PARKED') {
      statusLabel = '주차 중'
      statusTone = 'ok'
      hasActiveRecord = true
    } else if (status === 'ENTERED') {
      statusLabel = '입차 후 주차면 미확정'
      statusTone = 'warn'
      hasActiveRecord = true
    } else if (status === 'EXITED') {
      statusLabel = '출차 완료'
      statusTone = 'muted'
      hasActiveRecord = false
    } else if (status) {
      statusLabel = status
      statusTone = 'info'
      hasActiveRecord = true
    }
  }

  const branchName = location?.branchName ?? null
  const floorName = location?.floorName ?? null
  const zoneName = location?.zoneName ?? null
  const seatNo = location?.seatNo ?? null
  const hasAnyLocation = Boolean(branchName || floorName || zoneName || seatNo)

  return {
    key: String(vehicleId ?? `${plateNumber}-${index}`),
    vehicleId,
    plateNumber,
    vehicleType: vehicle.vehicleType ?? null,
    statusLabel,
    statusTone,
    hasActiveRecord,
    entryTimeText: record?.entryTime ? formatPushDateTime(record.entryTime) : null,
    location: hasAnyLocation
      ? { branchName, floorName, zoneName, seatNo }
      : null,
  }
}

/**
 * 발송 가능 여부와 차단 사유를 계산합니다.
 * 회원·기기·제목·내용(공백 제외)과 Firebase 활성화 상태를 모두 확인합니다.
 */
export function evaluatePushTestSend({
  selectedMemberId = '',
  context = null,
  contextLoading = false,
  contextStale = false,
  selectedInstallationId = '',
  title = '',
  body = '',
  sending = false,
}) {
  if (!selectedMemberId) {
    return { canSend: false, reason: '발송할 회원을 먼저 선택해 주세요.' }
  }
  if (contextLoading) {
    return { canSend: false, reason: '회원 정보를 불러오는 중입니다.' }
  }
  if (contextStale || !context) {
    return { canSend: false, reason: '최신 회원 정보를 불러온 뒤 발송할 수 있습니다.' }
  }
  if (!context.firebaseEnabled) {
    return { canSend: false, reason: '서버의 Firebase 발송이 비활성화되어 있습니다.' }
  }

  const installations = filterMemberInstallations(context.installations, selectedMemberId)
  if (installations.length === 0) {
    return { canSend: false, reason: '등록된 알림 기기가 없어 발송할 수 없습니다.' }
  }
  if (!selectedInstallationId || !installations.some((item) => item.installationId === selectedInstallationId)) {
    return { canSend: false, reason: '알림을 받을 기기를 선택해 주세요.' }
  }
  if (!String(title ?? '').trim()) {
    return { canSend: false, reason: '알림 제목을 입력해 주세요.' }
  }
  if (!String(body ?? '').trim()) {
    return { canSend: false, reason: '알림 내용을 입력해 주세요.' }
  }
  if (sending) {
    return { canSend: false, reason: '' }
  }

  return { canSend: true, reason: '' }
}
