import client from './client.js'
import { resetWookAnalysisStore } from '../stores/wookAnalysisStoreV2.js'
import { resetWookParkingOnlyStore } from '../stores/wookParkingOnlyStore.js'
import { resetWookLiveAnalysisStore } from '../stores/wookLiveAnalysisStore.js'
import { resetWookExitStore } from '../stores/wookExitStore.js'
import { resetNagagiStore } from '../stores/nagagiStore.js'

// 토큰 주인 확인: { id, role }
export async function getLoginUser() {
  const { data } = await client.get('/auth/user')
  return data
}

// 로그아웃 (쿠키는 JS로 지울 수 없어서 서버가 지움)
export async function logoutAdmin() {
  await client.post('/logout_admin')
  resetWookAnalysisStore()
  resetWookParkingOnlyStore()
  resetWookLiveAnalysisStore()
  resetWookExitStore()
  resetNagagiStore()
}

// 관리자 1명 조회 (같은 지점 관리자만 가능)
export async function getAdmin(adminId) {
  const { data } = await client.get('/get_admin', { params: { adminId } })
  return data
}

// 지점 1개 조회
export async function getBranch(branchId) {
  const { data } = await client.get('/get_branch', { params: { branchId } })
  return data
}
