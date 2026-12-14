import client from './client.js'

// 회원이 등록한 차량 목록 (관리자 전용, Spring /get_registerAll)
export async function getRegisters() {
    const { data } = await client.get('/get_registerAll')
    return data
}
