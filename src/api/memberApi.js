import client from './client.js'

// 회원 목록 조회 (관리자 전용)
export async function getMembers() {
    const { data } = await client.get('/get_memberAll')
    return data
}

// 회원 등급·상태 변경 (관리자 전용, 보낸 값만 수정)
// changes: { grade: 'VIP' } 또는 { status: 'DORMANT' }
export async function changeMemberStatus(memberId, changes) {
    const { data } = await client.patch('/patch_memberStatus', changes, { params: { memberId } })
    return data
}