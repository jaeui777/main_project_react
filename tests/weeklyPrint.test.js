import test from 'node:test'
import assert from 'node:assert/strict'
import {
    addDays, axisTicks, compareText, dayLabel, lastWeekMonday, leadText, reportWeek, todoItems, weekendShare,
} from '../src/utils/weeklyPrint.js'

const compare = (current, last) => ({
    current, last, diff: current - last, diffPercent: last === 0 ? null : Math.round(((current - last) * 100) / last),
})
const stats = (values) => ({
    entries: compare(85, 78), exits: compare(85, 78), paidFee: compare(200000, 180000), busyTimes: [], unpaidExits: 0, ...values,
})

test('지난주 월요일은 일요일까지 그대로이고 월요일 0시에 넘어간다', () => {
    assert.equal(lastWeekMonday(new Date(2026, 11, 23)), '2026-12-14')
    assert.equal(lastWeekMonday(new Date(2026, 11, 27, 23, 59)), '2026-12-14')
    assert.equal(lastWeekMonday(new Date(2026, 11, 28, 0, 0)), '2026-12-21')
})

test('주소의 week 값은 그 주 월요일로 맞추고, 못 쓰는 값이면 지난주를 쓴다', () => {
    const today = new Date(2026, 11, 23)
    assert.equal(reportWeek('2026-12-09', today), '2026-12-07')
    assert.equal(reportWeek('2026-12-13', today), '2026-12-07') // 일요일
    for (const bad of [null, '', 'abc', '2026-02-31', '2026-12-21', '2027-01-01']) {
        assert.equal(reportWeek(bad, today), '2026-12-14')
    }
})

test('달과 해가 바뀌어도 날짜를 맞게 계산한다', () => {
    assert.equal(addDays('2026-12-28', 7), '2027-01-04')
    assert.equal(addDays('2027-01-04', -7), '2026-12-28')
    assert.equal(dayLabel('2026-12-20T00:00:00'), '12.20(일)')
})

test('핵심 문장은 늘고 줄어든 방향과 비교할 수 없는 경우를 구분한다', () => {
    assert.equal(
        leadText(stats({ busyTimes: [{ day: '토요일', hour: 15, entries: 4 }], unpaidExits: 5 })),
        '입차는 전주보다 9% 늘었고, 정산 요금은 11% 늘었습니다. 토요일 15시에 가장 붐볐고, 미정산 출차 5대를 처리해야 합니다.',
    )
    assert.equal(
        leadText(stats({ entries: compare(70, 70), paidFee: compare(1000, 2000) })),
        '입차는 전주와 같았고, 정산 요금은 전주보다 50% 줄었습니다. 미정산 출차는 없었습니다.',
    )
    assert.match(leadText(stats({ entries: compare(3, 0), paidFee: compare(5000, 0) })), /^입차는 3대였고, 정산 요금은 5,000원이었습니다\./)
    assert.equal(leadText(stats({ entries: compare(0, 9), exits: compare(0, 9) })), '이 주에는 입출차 기록이 없습니다.')
})

test('비교 문구와 주말 비율은 0으로 나누지 않는다', () => {
    assert.equal(compareText(compare(85, 78), '대'), '전주 78대 · ▲ 9%')
    assert.equal(compareText(compare(5, 0), '대'), '전주 0대')
    assert.equal(compareText(null, '분'), '전주와 비교할 기록 없음')
    const days = [1, 1, 1, 1, 1, 3, 2].map((entries) => ({ entries, paidFee: 0 }))
    assert.equal(weekendShare(days, 'entries'), 50)
    assert.equal(weekendShare(days, 'paidFee'), null)
})

test('할 일은 마지막 문단을 문장으로 나누고 근거 조항 제목을 붙인다', () => {
    const rules = [{ title: '제42조 미납 요금 처리' }, { title: '제101조 번호판 오인식 대응' }]
    const report = '현황입니다.\n\n눈여겨볼 점입니다.\n\n미정산 출차 5대는 등록해야 합니다(제42조). 기록 2건은 보정해야 합니다(제101조).'
    assert.deepEqual(todoItems(report, rules), [
        { text: '미정산 출차 5대는 등록해야 합니다.', rules: ['제42조 미납 요금 처리'] },
        { text: '기록 2건은 보정해야 합니다.', rules: ['제101조 번호판 오인식 대응'] },
    ])
    assert.deepEqual(todoItems('이번 주 입출차 기록이 아직 없습니다.', []), [])
    assert.deepEqual(todoItems(null, []), [])
})

test('세로축은 가장 큰 값을 덮고 눈금이 너무 많지 않다', () => {
    assert.deepEqual(axisTicks(19, 1), [0, 5, 10, 15, 20])
    assert.deepEqual(axisTicks(0, 1), [0, 1])
    for (const max of [0.3, 1, 3.7, 4.1, 12.3, 28.4, 99, 101]) {
        const ticks = axisTicks(max, 0.1)
        assert.ok(ticks.at(-1) >= max && ticks.length <= 5, `${max}: ${ticks}`)
    }
})
