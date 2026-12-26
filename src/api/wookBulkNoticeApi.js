// 다중/전체 회원 공지 발송 API (Spring /api/admin/wook-notices)
// 기존 관리자 쿠키 인증(credentials: 'include')과 VITE_API_URL을 사용합니다.

export const WOOK_NOTICES_BASE_PATH = '/api/admin/wook-notices'
export const DEFAULT_NOTICE_PAGE_SIZE = 10
export const NOTICE_DEVICE_REGISTRATIONS = ['ALL', 'REGISTERED', 'UNREGISTERED']
export const NOTICE_PLATFORMS = ['ALL', 'ANDROID', 'WEB']

export function normalizeNoticeFilters({
  keyword = '',
  deviceRegistration = 'ALL',
  platform = 'ALL',
} = {}) {
  const normalizedKeyword = String(keyword ?? '').trim()
  const regUpper = String(deviceRegistration ?? 'ALL').trim().toUpperCase()
  const normalizedRegistration = NOTICE_DEVICE_REGISTRATIONS.includes(regUpper) ? regUpper : 'ALL'
  const platUpper = String(platform ?? 'ALL').trim().toUpperCase()
  const normalizedPlatform = normalizedRegistration === 'UNREGISTERED'
    ? 'ALL'
    : (NOTICE_PLATFORMS.includes(platUpper) ? platUpper : 'ALL')
  return {
    keyword: normalizedKeyword,
    deviceRegistration: normalizedRegistration,
    platform: normalizedPlatform,
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function apiBase() {
  return (import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')
}

export function wookNoticeUrl(path = '') {
  return `${apiBase()}${WOOK_NOTICES_BASE_PATH}${path}`
}

function redirectToLogin() {
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.replace('/login')
  }
}

export function createNoticeRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const hex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')
  return `${hex()}-${hex().slice(0, 4)}-4${hex().slice(1, 4)}-a${hex().slice(1, 4)}-${hex()}${hex().slice(0, 4)}`
}

export class WookNoticeApiError extends Error {
  constructor(message, { status = null, code = 'ERROR', details = null, data = null } = {}) {
    super(message)
    this.name = 'WookNoticeApiError'
    this.status = status
    this.code = code
    this.details = details
    this.data = data
  }
}

async function readBody(response) {
  const text = await response.text().catch(() => '')
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function defaultStatusMessage(status) {
  if (status === 400) return '입력 값을 확인해 주세요.'
  if (status === 403) return '이 작업을 수행할 권한이 없습니다.'
  if (status === 404) return '요청한 공지 API 또는 대상을 찾을 수 없습니다.'
  if (status === 409) return '요청 상태가 충돌했습니다. 최신 상태를 다시 확인해 주세요.'
  if (status === 422) return '요청을 처리할 수 없습니다.'
  if (status === 502 || status === 503) return '외부 알림 서비스에 연결할 수 없습니다. 잠시 후 다시 확인해 주세요.'
  return `요청 처리에 실패했습니다 (HTTP ${status}).`
}

export function buildWookNoticeError(status, data) {
  const code = isObject(data) && typeof data.code === 'string' && data.code.trim()
    ? data.code.trim().toUpperCase()
    : `HTTP_${status}`
  const details = isObject(data) ? (data.details ?? null) : null
  const rawMessage = isObject(data) && typeof data.message === 'string' && data.message.trim()
    ? data.message.trim()
    : typeof data === 'string' && data.trim()
      ? data.trim().slice(0, 300)
      : ''

  if (status === 401) {
    redirectToLogin()
    return new WookNoticeApiError('로그인이 만료되었습니다. 다시 로그인해 주세요.', {
      status, code: 'UNAUTHORIZED', details, data,
    })
  }

  return new WookNoticeApiError(rawMessage || defaultStatusMessage(status), {
    status, code, details, data,
  })
}

export function describeWookNoticeError(error) {
  if (!error) return ''
  if (error instanceof WookNoticeApiError) return error.message
  if (error instanceof TypeError) return '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.'
  return error.message || '요청 처리 중 오류가 발생했습니다.'
}

async function requestJson(path, { method = 'GET', body, signal, fetchImpl = fetch } = {}) {
  const headers = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetchImpl(wookNoticeUrl(path), {
    method,
    headers,
    credentials: 'include',
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  })
  const data = await readBody(response)
  if (!response.ok) throw buildWookNoticeError(response.status, data)
  return data
}

/**
 * GET /api/admin/wook-notices/members?keyword=&deviceRegistration=ALL&platform=ALL&page=0&size=10
 */
export async function getBulkNoticeMembers(
  {
    keyword = '',
    deviceRegistration = 'ALL',
    platform = 'ALL',
    page = 0,
    size = DEFAULT_NOTICE_PAGE_SIZE,
  } = {},
  { signal, fetchImpl = fetch } = {},
) {
  const filters = normalizeNoticeFilters({ keyword, deviceRegistration, platform })
  const params = new URLSearchParams({
    keyword: filters.keyword,
    deviceRegistration: filters.deviceRegistration,
    platform: filters.platform,
    page: String(page),
    size: String(size),
  })
  const data = await requestJson(`/members?${params.toString()}`, { signal, fetchImpl })
  const items = Array.isArray(data?.items)
    ? data.items
    : Array.isArray(data?.content)
      ? data.content
      : []
  const resolvedSize = Number(data?.size ?? size)
  const totalElements = Number(data?.totalElements ?? 0)
  const totalPages = data?.totalPages != null
    ? Number(data.totalPages)
    : (resolvedSize > 0 ? Math.ceil(totalElements / resolvedSize) : 0)
  return {
    items,
    page: Number(data?.page ?? data?.number ?? page),
    size: resolvedSize,
    totalElements,
    totalPages,
    firebaseEnabled: Boolean(data?.firebaseEnabled),
  }
}

/**
 * POST /api/admin/wook-notices/recipient-sets
 * 응답 201: { recipientSetId, selectedMemberCount, targetDeviceCount, noDeviceMemberCount, expiresAt }
 */
export async function createBulkNoticeRecipientSet(
  {
    selectionMode,
    memberIds = [],
    keyword = '',
    deviceRegistration = 'ALL',
    platform = 'ALL',
    excludedMemberIds = [],
  },
  { signal, fetchImpl = fetch } = {},
) {
  const filters = normalizeNoticeFilters({ keyword, deviceRegistration, platform })
  return requestJson('/recipient-sets', {
    method: 'POST',
    body: {
      selectionMode,
      memberIds,
      keyword: filters.keyword,
      deviceRegistration: filters.deviceRegistration,
      platform: filters.platform,
      excludedMemberIds,
    },
    signal,
    fetchImpl,
  })
}

/**
 * POST /api/admin/wook-notices/sends
 * 응답 202: { sendId, state }
 */
export async function sendBulkNotice(
  { requestId, recipientSetId, title, body },
  { signal, fetchImpl = fetch } = {},
) {
  return requestJson('/sends', {
    method: 'POST',
    body: { requestId, recipientSetId, title, body },
    signal,
    fetchImpl,
  })
}

/**
 * GET /api/admin/wook-notices/sends/{sendId}?page=0&size=20
 */
export async function getBulkNoticeSendStatus(
  sendId,
  { page = 0, size = 20 } = {},
  { signal, fetchImpl = fetch } = {},
) {
  const params = new URLSearchParams({
    page: String(page),
    size: String(size),
  })
  const encoded = encodeURIComponent(String(sendId))
  const data = await requestJson(`/sends/${encoded}?${params.toString()}`, { signal, fetchImpl })
  return {
    sendId: data?.sendId ?? sendId,
    state: data?.state ?? 'QUEUED',
    selectedMemberCount: Number(data?.selectedMemberCount ?? 0),
    targetDeviceCount: Number(data?.targetDeviceCount ?? 0),
    acceptedDeviceCount: Number(data?.acceptedDeviceCount ?? 0),
    failedDeviceCount: Number(data?.failedDeviceCount ?? 0),
    skippedDeviceCount: Number(data?.skippedDeviceCount ?? 0),
    unknownDeviceCount: Number(data?.unknownDeviceCount ?? 0),
    noDeviceMemberCount: Number(data?.noDeviceMemberCount ?? 0),
    memberResults: Array.isArray(data?.memberResults) ? data.memberResults : [],
    page: Number(data?.page ?? page),
    size: Number(data?.size ?? size),
    totalElements: Number(data?.totalElements ?? 0),
  }
}
