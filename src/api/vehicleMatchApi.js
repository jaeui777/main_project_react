import client, { errorMessage } from './client.js'

export async function analyzeVehicleMatch(plateVideo, parkingVideo) {
  const formData = new FormData()
  formData.append('plateVideo', plateVideo)
  formData.append('parkingVideo', parkingVideo)

  const { data } = await client.post('/api/vehicle-match/analyze', formData)
  return data.result
}

export function vehicleMatchErrorMessage(error) {
  const data = error.response?.data
  if (typeof data === 'string' && data.trim()) return data

  // Spring은 Python의 HTTP 오류 본문(detail)을 그대로 전달합니다.
  if (data?.message == null && data?.detail != null) {
    return typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail, null, 2)
  }

  return errorMessage(error)
}
