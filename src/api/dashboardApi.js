import client from './client.js'

// 관리자 대시보드 현황 조회 (자기 지점)
// period: 'today' | '7d' | '30d'
export async function getDashboard(period) {
    const { data } = await client.get('/get_dashboard', { params: { period } })
    return data
}

// 현 지점의 전용 주차면(VIP·장애인·EV) 목록 조회
export async function getSpecialSeats() {
    const { data } = await client.get('/get_specialSeats')
    return data
}