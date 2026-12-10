import client from './client.js'

// 서버에서 담당 지점과 NEEDS_CHECK 조건을 적용합니다.
export async function getViolationRecords(signal) {
  const { data } = await client.get('/get_violationRecords', { signal })
  if (!Array.isArray(data)) throw new Error('위반 주차 목록 응답이 올바르지 않습니다.')
  return data.filter((record) => record.status === 'NEEDS_CHECK')
}
