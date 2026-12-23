// 주간 보고서(PDF) 화면의 날짜 계산과 문장 만들기

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'] // getDay() 순서

// '2026-12-14' 또는 '2026-12-14T00:00:00' → Date (그 날짜 0시). 없는 날짜면 null
function toDate(text) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text ?? '')
    if (!match) return null
    const [year, month, day] = match.slice(1).map(Number)
    const date = new Date(year, month - 1, day)
    return date.getMonth() === month - 1 && date.getDate() === day ? date : null // 2월 31일 → 3월 3일이 되는 것 막기
}

// Date → '2026-12-14'
function toText(date) {
    const two = (number) => String(number).padStart(2, '0')
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

// 날짜에 며칠을 더하거나 빼기: ('2026-12-14', -7) → '2026-12-07'
export function addDays(text, days) {
    const date = toDate(text)
    date.setDate(date.getDate() + days)
    return toText(date)
}

// 보고서를 뽑을 수 있는 가장 최근 주(지난주)의 월요일
export function lastWeekMonday(today = new Date()) {
    const text = toText(today)
    return addDays(text, -((today.getDay() + 6) % 7) - 7) // (getDay() + 6) % 7 : 월요일이면 0, 일요일이면 6
}

// 주소의 week 값 → 그 주의 월요일. 값이 없거나 잘못됐거나 아직 안 끝난 주면 지난주
export function reportWeek(week, today = new Date()) {
    const latest = lastWeekMonday(today)
    const date = toDate(week)
    if (!date) return latest
    const monday = addDays(toText(date), -((date.getDay() + 6) % 7))
    return monday > latest ? latest : monday
}

// '2026-12-14T00:00:00' → '12.14(월)'
export function dayLabel(text) {
    const date = toDate(text)
    return `${text.slice(5, 7)}.${text.slice(8, 10)}(${DAY_NAMES[date.getDay()]})`
}

// 전주와 비교한 한 줄: '전주 120대 · ▲ 6%'
export function compareText(compare, unit) {
    if (!compare) return '전주와 비교할 기록 없음'
    const last = `전주 ${compare.last.toLocaleString()}${unit}`
    if (compare.diff === 0) return `${last} · 변화 없음`
    if (compare.diffPercent == null) return last // 전주가 0이면 몇 %인지 계산할 수 없음
    return `${last} · ${compare.diff > 0 ? '▲' : '▼'} ${Math.abs(compare.diffPercent)}%`
}

// 토요일과 일요일이 차지한 비율(%). 합계가 0이면 null
export function weekendShare(days, field) {
    const total = days.reduce((sum, day) => sum + day[field], 0)
    return total === 0 ? null : Math.round(((days[5][field] + days[6][field]) * 100) / total)
}

// 맨 위의 핵심 문장
export function leadText(stats) {
    if (stats.entries.current === 0 && stats.exits.current === 0) return '이 주에는 입출차 기록이 없습니다.'

    const entries = changeText(stats.entries, '대', '고')
    let fee = changeText(stats.paidFee, '원', '습니다')
    if (entries.startsWith('전주보다')) fee = fee.replace('전주보다 ', '') // 같은 말을 두 번 쓰지 않게
    const busy = stats.busyTimes[0]
    const unpaid = stats.unpaidExits > 0 ? `미정산 출차 ${stats.unpaidExits}대를 처리해야 합니다.` : '미정산 출차는 없었습니다.'
    return `입차는 ${entries}, 정산 요금은 ${fee}. ${busy ? `${busy.day} ${busy.hour}시에 가장 붐볐고, ` : ''}${unpaid}`
}

// ending: 뒤에 문장이 이어지면 '고', 끝나면 '습니다'
function changeText({ current, diff, diffPercent }, unit, ending) {
    if (diff === 0) return `전주와 같았${ending}`
    if (diffPercent == null) return `${current.toLocaleString()}${unit}${unit === '대' ? '였' : '이었'}${ending}`
    if (diffPercent === 0) return `전주와 비슷했${ending}`
    return `전주보다 ${Math.abs(diffPercent)}% ${diff > 0 ? '늘었' : '줄었'}${ending}`
}

// AI 글에서 '할 일' 문단(마지막 문단)을 문장마다 나누고, 근거 조항 제목을 붙인다
// '…등록해야 합니다(제42조).' → { text: '…등록해야 합니다.', rules: ['제42조 미납 요금 …'] }
export function todoItems(report, rules) {
    const paragraphs = (report ?? '').trim().split(/\n\s*\n/)
    if (paragraphs.length < 2) return [] // '기록이 없습니다' 한 문장뿐이면 할 일이 없음
    return paragraphs
        .at(-1)
        .split(/(?<=\.)\s+/)
        .filter(Boolean)
        .map((sentence) => {
            const numbers = sentence.match(/제\d+조/g) ?? []
            const cited = rules.filter((rule) => numbers.includes(rule.title.split(' ')[0]))
            const text = cited.length > 0 ? sentence.replace(/\s*\((?:제\d+조[,·\s]*)+\)/g, '') : sentence
            return { text, rules: cited.map((rule) => rule.title) }
        })
}

// 그래프 세로축: 눈금이 4칸 안쪽이 되도록 1, 2, 5, 10, 20, 50… 중에서 간격을 고른다
export function axisTicks(max, minStep) {
    const rough = Math.max(max / 4, minStep)
    const power = 10 ** Math.floor(Math.log10(rough))
    const step = [1, 2, 5, 10].find((number) => number * power >= rough * 0.999) * power
    const count = Math.max(1, Math.ceil(max / step - 0.001))
    return Array.from({ length: count + 1 }, (_, i) => Number((i * step).toFixed(2)))
}
