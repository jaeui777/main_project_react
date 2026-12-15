import client from './client.js'

// 관리자: 담당 지점의 하루 결제 내역 (date: 'YYYY-MM-DD', 없으면 오늘)
export async function getPayments(date) {
    const { data } = await client.get('/get_paymentAll', { params: date ? { date } : {} })
    return data
}
