import client from './client.js'

// 이번 주 숫자 + AI 요약. refresh가 true면 요약을 새로 만든다 (몇 초 걸림)
// 응답: { stats, report, rules: [{ title, content, score }], notice }
export async function getWeeklyReport(refresh = false) {
    const { data } = await client.get('/get_weeklyReport', { params: { refresh } })
    return data
}