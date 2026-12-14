import { errorMessage } from './client.js'

const invalidEvent = '차량 분석 이벤트 형식이 올바르지 않습니다.'
const invalidSession = '차량 분석 이벤트의 세션 ID가 올바르지 않습니다.'
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isKey = (value) => Number.isInteger(value) || (typeof value === 'string' && value.trim() !== '')
const isSession = (value) => typeof value === 'string' && value.trim() !== ''

function isReport(report, key) {
  return isObject(report) && Array.isArray(report.vehicles) &&
    report.vehicles.every((vehicle) => isObject(vehicle) && isKey(vehicle[key]))
}

function parseEvent(line, expectedSession) {
  let event
  try {
    event = JSON.parse(line)
  } catch {
    throw new Error('차량 분석 스트림의 JSON을 읽을 수 없습니다.')
  }
  if (!isObject(event) || !isObject(event.data)) throw new Error(invalidEvent)
  const { type, session_id: session, data } = event
  if (!isSession(session) || (expectedSession !== undefined && session !== expectedSession)) {
    throw new Error(invalidSession)
  }

  switch (type) {
    case 'scan_vehicle':
    case 'parking_vehicle': {
      const key = type === 'scan_vehicle' ? 'order' : 'vehicle_id'
      if (isObject(data.vehicle) && isKey(data.vehicle[key]) &&
        typeof data.result === 'string' && data.result.trim()) return event
      break
    }
    case 'scan_complete':
      if (isReport(data, 'order')) return event
      break
    case 'complete': {
      const result = data.result
      if (!isObject(result)) break
      if (result.session_id !== session) throw new Error(invalidSession)
      if (isReport(result.scan, 'order') && isReport(result.parking, 'vehicle_id')) return event
      break
    }
    case 'error':
      if (['scan', 'parking'].includes(data.stage) && Number.isInteger(data.status) &&
        typeof data.message === 'string' && data.message.trim()) return event
      break
  }
  throw new Error(invalidEvent)
}

async function responseError(response) {
  const body = await response.text()
  let data = body
  try {
    data = JSON.parse(body)
  } catch {
    // Spring may return plain text for an HTTP error.
  }
  const error = new Error()
  error.response = { status: response.status, data }
  return error
}

export async function analyzeVehicleMatch(plateVideo, parkingVideo, { onOpen, onEvent, signal }) {
  const formData = new FormData()
  formData.append('plateVideo', plateVideo)
  formData.append('parkingVideo', parkingVideo)

  const token = localStorage.getItem('token')
  const headers = { Accept: 'application/x-ndjson' }
  if (token) headers.Authorization = `Bearer ${token}`
  const baseUrl = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')
  const response = await fetch(`${baseUrl}/api/vehicle-match/analyze/stream`, {
    method: 'POST',
    redirect: 'error',
    headers,
    body: formData,
    signal,
  })

  if (!response.ok) {
    if (response.status === 401 && !signal.aborted && localStorage.getItem('token') === token) {
      localStorage.removeItem('token')
      window.location.href = '/login'
    }
    throw await responseError(response)
  }

  const mediaType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (mediaType !== 'application/x-ndjson' || !response.body?.getReader) {
    void response.body?.cancel?.().catch(() => {})
    throw new Error('차량 분석 응답을 읽을 수 없습니다. NDJSON 스트림이 필요합니다.')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = ''
  let session
  try {
    onOpen()
    while (true) {
      const { value, done } = await reader.read().catch(() => {
        signal.throwIfAborted()
        throw new Error('분석 도중 Spring 응답 스트림 연결이 끊겼습니다.')
      })
      signal.throwIfAborted()
      if (done) throw new Error('완료 이벤트를 받기 전에 Spring 응답 스트림이 종료되었습니다.')

      try {
        buffer += decoder.decode(value, { stream: true })
      } catch {
        throw new Error('차량 분석 스트림의 UTF-8 문자를 읽을 수 없습니다.')
      }

      let start = 0
      for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n', start)) {
        const event = parseEvent(buffer.slice(start, end), session)
        session = event.session_id
        onEvent(event)
        if (event.type === 'complete' || event.type === 'error') return
        start = end + 1
      }
      buffer = buffer.slice(start)
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function vehicleMatchErrorMessage(error) {
  if (!error.response) {
    return error instanceof TypeError ? '서버에 연결할 수 없습니다.' : error.message || errorMessage(error)
  }
  const data = error.response.data
  if (typeof data === 'string' && data.trim()) return data
  if (data?.message == null && data?.detail != null) {
    return typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail, null, 2)
  }
  return errorMessage(error)
}
