// 회원 기반 앱 테스트 알림 API (Spring /api/admin/wook-push-test)
// 브라우저는 Spring만 호출하며 Firebase FID·토큰·인증 키는 직접 취급하지 않습니다.

export const PUSH_TEST_BASE_PATH = '/api/admin/wook-push-test'

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function apiBase() {
  return (import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')
}

export function pushTestUrl(path = '') {
  return `${apiBase()}${PUSH_TEST_BASE_PATH}${path}`
}

function redirectToLogin() {
  if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
    window.location.replace('/login')
  }
}

export class PushTestApiError extends Error {
  constructor(message, { status = null, code = 'ERROR', data = null } = {}) {
    super(message)
    this.name = 'PushTestApiError'
    this.status = status
    this.code = code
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

function isMissingEndpoint(message) {
  return /no static resource|no endpoint|no handler found|not supported/i.test(message)
}

export function buildPushTestError(status, data, { context = 'general' } = {}) {
  const code = isObject(data) && typeof data.code === 'string' && data.code.trim()
    ? data.code.trim().toUpperCase()
    : 'HTTP_ERROR'
  const rawMessage = isObject(data) && typeof data.message === 'string' && data.message.trim()
    ? data.message.trim()
    : typeof data === 'string' && data.trim()
      ? data.trim().slice(0, 300)
      : ''

  if (status === 401) {
    redirectToLogin()
    return new PushTestApiError('로그인이 만료되었습니다. 다시 로그인해 주세요.', {
      status, code: 'UNAUTHORIZED', data,
    })
  }

  if (status === 404 && (context === 'members' || !rawMessage || isMissingEndpoint(rawMessage))) {
    return new PushTestApiError(
      '관리자 푸시 API를 찾을 수 없습니다. 서버 배포 상태와 관리자 푸시 기능 활성화 설정을 확인하세요.',
      { status, code: 'NOT_FOUND', data },
    )
  }

  return new PushTestApiError(rawMessage || `요청 처리에 실패했습니다 (HTTP ${status}).`, {
    status, code, data,
  })
}

export function describePushTestError(error) {
  if (!error) return ''
  if (error instanceof PushTestApiError) return error.message
  if (error instanceof TypeError) return '서버에 연결할 수 없습니다.'
  return error.message || '요청 처리 중 오류가 발생했습니다.'
}

/** GET /api/admin/wook-push-test/members?keyword=... */
export async function searchPushTestMembers(keyword = '', { signal, fetchImpl = fetch } = {}) {
  const params = new URLSearchParams()
  const trimmed = String(keyword ?? '').trim()
  if (trimmed) params.set('keyword', trimmed)
  const query = params.toString()
  const response = await fetchImpl(pushTestUrl(`/members${query ? `?${query}` : ''}`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    signal,
  })
  const data = await readBody(response)
  if (!response.ok) throw buildPushTestError(response.status, data, { context: 'members' })
  return Array.isArray(data) ? data : []
}

/** GET /api/admin/wook-push-test/members/{memberId}/context */
export async function getPushTestMemberContext(memberId, { signal, fetchImpl = fetch } = {}) {
  const encoded = encodeURIComponent(String(memberId))
  const response = await fetchImpl(pushTestUrl(`/members/${encoded}/context`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'include',
    signal,
  })
  const data = await readBody(response)
  if (!response.ok) throw buildPushTestError(response.status, data, { context: 'context' })
  return {
    member: isObject(data?.member) ? data.member : null,
    firebaseEnabled: Boolean(data?.firebaseEnabled),
    installations: Array.isArray(data?.installations) ? data.installations : [],
    vehicles: Array.isArray(data?.vehicles) ? data.vehicles : [],
  }
}

/**
 * POST /api/admin/wook-push-test/send
 * 요청: { memberId, installationId, title, body }
 * 성공: HTTP 204
 */
export async function sendPushTestMessage(
  { memberId, installationId, title, body },
  { signal, fetchImpl = fetch } = {},
) {
  const numericMemberId = Number(memberId)
  const payload = {
    memberId: Number.isFinite(numericMemberId) ? numericMemberId : memberId,
    installationId,
    title,
    body,
  }
  const response = await fetchImpl(pushTestUrl('/send'), {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    credentials: 'include',
    body: JSON.stringify(payload),
    signal,
  })
  if (response.status === 204) return true
  const data = await readBody(response)
  if (!response.ok) throw buildPushTestError(response.status, data, { context: 'send' })
  return false
}
