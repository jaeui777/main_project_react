import client from './client.js'

// 숫자 + AI 요약. refresh가 true면 요약을 새로 만든다 (몇 초 걸림)
// week: 끝난 주의 날짜 '2026-12-14' (안 보내면 이번 주)
// 응답: { stats, report, rules: [{ title, content, score }], notice }
export async function getWeeklyReport(refresh = false, week = undefined) {
    const { data } = await client.get('/get_weeklyReport', { params: { refresh, week } })
    return data
}

// PDF 보고서의 그래프용 집계 (끝난 주만)
// 응답: { stats, lastUnpaidExits, days: [{ day, entries, lastEntries, paidFee, lastPaidFee }] 7개, busyHours: [{ dayIndex, hour, entries }] }
export async function getWeeklyCharts(week) {
    const { data } = await client.get('/get_weeklyCharts', { params: { week } })
    return data
}

// 주간 보고서 메일 설정. 응답: { email, enabled } (이메일이 없으면 null)
export async function getReportMailSetting() {
    const { data } = await client.get('/get_reportMailSetting')
    return data
}

export async function saveReportMailSetting(setting) {
    const { data } = await client.patch('/patch_reportMailSetting', setting)
    return data
}

// 지난주 보고서 PDF를 저장해 둔 이메일로 보내기 (만드는 데 1분 가까이 걸릴 수 있음)
export async function sendReportMail() {
    await client.post('/post_reportMail')
}
