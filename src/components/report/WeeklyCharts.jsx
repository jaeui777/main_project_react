import { axisTicks } from '../../utils/weeklyPrint.js'

// 주간 보고서의 그래프 3개. 라이브러리 없이 SVG와 CSS로 그려서 인쇄해도 선명하다
const DAYS = ['월', '화', '수', '목', '금', '토', '일']

// 요일별 막대그래프: 전주(회색)와 보고하는 주(파란색)를 나란히. 숫자는 가장 높은 요일에만 적는다
// bars: [{ day, now, last }] 7개, format: 막대 위에 적을 글자
const WIDTH = 340
const HEIGHT = 165
const LEFT = 26 // 세로축 숫자 자리
const TOP = 14
const BASE = HEIGHT - 18 // 막대가 서는 바닥선 (아래는 요일 글자 자리)
const BAR = 14

export function DayBars({ bars, minStep, format = String, label }) {
    const values = bars.map((bar) => bar.now)
    const ticks = axisTicks(Math.max(...values, ...bars.map((bar) => bar.last)), minStep)
    const y = (value) => BASE - (value / ticks.at(-1)) * (BASE - TOP)
    const slot = (WIDTH - LEFT) / bars.length
    const highest = Math.max(...values)
    const best = highest > 0 ? values.indexOf(highest) : -1

    return (
        <svg className="wp-bars" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
            {ticks.map((tick) => (
                <g key={tick}>
                    <line x1={LEFT} x2={WIDTH} y1={y(tick)} y2={y(tick)} />
                    <text x={LEFT - 5} y={y(tick) + 3.5} textAnchor="end">{tick}</text>
                </g>
            ))}
            {bars.map((bar, i) => {
                const x = LEFT + slot * i + (slot - BAR * 2 - 2) / 2
                return (
                    <g key={bar.day}>
                        <path className="wp-last" d={barPath(x, y(bar.last))}>
                            <title>{`전주 ${bar.day} ${format(bar.last)}`}</title>
                        </path>
                        <path className="wp-now" d={barPath(x + BAR + 2, y(bar.now))}>
                            <title>{`${bar.day} ${format(bar.now)}`}</title>
                        </path>
                        <text x={x + BAR + 1} y={HEIGHT - 4} textAnchor="middle">{bar.day}</text>
                        {i === best && (
                            <text className="wp-bars__value" x={x + BAR * 1.5 + 2} y={y(bar.now) - 4} textAnchor="middle">
                                {format(bar.now)}
                            </text>
                        )}
                    </g>
                )
            })}
        </svg>
    )
}

// 위쪽 모서리만 둥근 막대. 값이 0이면 그리지 않고, 아주 낮은 막대는 둥글기를 줄인다
function barPath(x, top) {
    const height = BASE - top
    if (height <= 0) return ''
    const r = Math.min(4, height)
    return `M${x} ${BASE}V${top + r}q0 ${-r} ${r} ${-r}h${BAR - r * 2}q${r} 0 ${r} ${r}V${BASE}Z`
}

// 요일 × 시간대 혼잡표: 한 가지 색의 진하기로 표시
const LEVELS = 6

export function BusyHeatmap({ busyHours }) {
    const counts = new Map(busyHours.map((cell) => [`${cell.dayIndex}-${cell.hour}`, cell.entries]))
    const recorded = busyHours.map((cell) => cell.hour)
    const from = Math.min(10, ...recorded) // 기본은 10~19시, 그 밖의 시간에 입차가 있으면 넓힌다
    const to = Math.max(19, ...recorded)
    const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i)
    const peak = Math.max(0, ...busyHours.map((cell) => cell.entries))
    const wide = hours.length > 12 // 칸이 많으면 '시'를 빼서 글자가 겹치지 않게

    return (
        <div className="wp-heat" role="img" aria-label="요일과 시간대별 입차 대수" style={{ gridTemplateColumns: `22px repeat(${hours.length}, minmax(0, 1fr))` }}>
            <span />
            {hours.map((hour) => <span key={hour}>{hour}{!wide && '시'}</span>)}
            {DAYS.flatMap((day, dayIndex) => [
                <span key={day}>{day}</span>,
                ...hours.map((hour) => {
                    const count = counts.get(`${dayIndex}-${hour}`) ?? 0
                    const level = count === 0 ? 0 : Math.max(1, Math.ceil((count / peak) * (LEVELS - 1)))
                    return <div key={`${day}-${hour}`} className={`wp-heat__${level}`}>{count}</div>
                }),
            ])}
        </div>
    )
}

// 출차 구성: 유료 / 무료 / 미정산
export function ExitSplit({ paid, free, unpaid }) {
    const total = paid + free + unpaid
    const parts = [
        { name: '유료', count: paid, className: 'wp-paid' },
        { name: '무료', count: free, className: 'wp-free' },
        { name: '미정산', count: unpaid, className: 'wp-unpaid' },
    ]
    return (
        <>
            <div className="wp-split" aria-hidden="true">
                {parts.filter((part) => part.count > 0).map((part) => (
                    <div key={part.name} className={part.className} style={{ flexGrow: part.count }}>
                        {part.count / total > 0.12 && `${Math.round((part.count * 100) / total)}%`}
                    </div>
                ))}
            </div>
            <Legend items={parts.map((part) => [part.className, `${part.name} ${part.count.toLocaleString()}대`])} />
        </>
    )
}

// 색과 이름 짝: items = [[색 클래스, 이름], …]
export function Legend({ items }) {
    return (
        <div className="wp-legend">
            {items.map(([className, name]) => (
                <span key={name}><i className={className} />{name}</span>
            ))}
        </div>
    )
}
