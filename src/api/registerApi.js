import client from './client.js'

// 차량 등록 신청 목록 (관리자 전용, status 없으면 전체)
// status: 'PENDING' | 'APPROVED' | 'REJECTED'
export async function getRegisters(status) {
    const { data } = await client.get('/get_registerAll', { params: status ? { status } : {} })
    return data
}

// 승인 대기 개수 (사이드바 배지)
export async function getPendingCount() {
    const { data } = await client.get('/get_registerPendingCount')
    return data
}

// 승인: { status: 'APPROVED' }
// 반려: { status: 'REJECTED', rejectReason: '사유' }
export async function changeRegisterStatus(registerId, changes) {
    const { data } = await client.patch('/patch_registerStatus', changes, { params: { registerId } })
    return data
}

// 승인·반려 후 사이드바 배지 등 다른 화면에 알리기
export const REGISTER_CHANGED = 'register-changed'
