import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ChagokLogoMark } from '../components/common/ChagokLogo.jsx'
import { BusyHeatmap, DayBars, ExitSplit, Legend } from '../components/report/WeeklyCharts.jsx'
import { getWeeklyCharts, getWeeklyReport } from '../api/reportApi.js'
import { errorMessage } from '../api/client.js'
import {
    addDays, compareText, dayLabel, lastWeekMonday, leadText, reportWeek, todoItems, weekendShare,
} from '../utils/weeklyPrint.js'
import './WeeklyPrintPage.css'

const WEEKS = [['wp-now', '이번 보고 주'], ['wp-last', '전주']]

// 주간 보고서: 끝난 한 주(월~일)를 A4 한 장으로 보여 주고, 브라우저 인쇄 창에서 PDF로 저장한다
// 주소: /reports/weekly?week=2026-12-14 (week가 없으면 지난주)
function WeeklyPrintPage() {
    const [params, setParams] = useSearchParams()
    const week = reportWeek(params.get('week'))
    const move = (days) => setParams({ week: addDays(week, days) }, { replace: true })
    // key: 주가 바뀌면 이전 주의 내용을 버리고 새로 시작
    return <Report key={week} week={week} onMove={move} />
}

function Report({ week, onMove }) {
    const [charts, setCharts] = useState(null) // null: 불러오는 중
    const [error, setError] = useState('')
    const [ai, setAi] = useState(null) // null: AI가 쓰는 중. 숫자보다 오래 걸려서 따로 불러온다
    const [attempt, setAttempt] = useState(0) // '다시 시도'를 누를 때마다 1씩 늘어남

    useEffect(() => {
        let ignore = false // 화면이 사라진 뒤 도착한 응답은 무시
        getWeeklyCharts(week)
            .then((result) => {
                if (!ignore) setCharts(result)
            })
            .catch((err) => {
                if (!ignore) setError(errorMessage(err))
            })
        return () => {
            ignore = true
        }
    }, [week])

    useEffect(() => {
        let ignore = false
        getWeeklyReport(false, week)
            .then((result) => {
                if (!ignore) setAi(result)
            })
            .catch(() => {
                if (!ignore) setAi({ report: null, rules: [] })
            })
        return () => {
            ignore = true
        }
    }, [week, attempt])

    // 탭 제목이 PDF 파일 이름이 된다
    const branchName = charts?.stats.branchName
    useEffect(() => {
        if (!branchName) return undefined
        const before = document.title
        document.title = `${branchName} 주간 운영 보고서 ${week}`
        return () => {
            document.title = before
        }
    }, [branchName, week])

    function retry() {
        setAi(null)
        setAttempt(attempt + 1)
    }

    const ready = charts && ai // 할 일까지 다 나와야 저장할 수 있다
    return (
        <div className="wp">
            {/* 이 화면을 인쇄할 때만 A4 세로, 여백 없음 (여백은 .wp-page가 직접 둔다) */}
            <style>{'@page { size: A4 portrait; margin: 0; }'}</style>

            <div className="wp-bar">
                <Link className="btn" to="/dashboard">← 대시보드</Link>
                <b>주간 보고서</b>
                <button type="button" className="btn" onClick={() => onMove(-7)}>‹ 이전 주</button>
                <span>{dayLabel(week)} ~ {dayLabel(addDays(week, 6))}</span>
                <button type="button" className="btn" onClick={() => onMove(7)} disabled={week >= lastWeekMonday()}>다음 주 ›</button>
                <button type="button" className="btn btn--dark" onClick={() => window.print()} disabled={!ready}>
                    {ready || error ? 'PDF로 저장' : '만드는 중…'}
                </button>
            </div>

            {error && <p className="empty" role="alert">{error}</p>}
            {!charts && !error && <p className="empty" role="status">보고서를 만들고 있습니다…</p>}
            {charts && <Page week={week} charts={charts} ai={ai} onRetry={retry} />}
        </div>
    )
}

// A4 한 장
function Page({ week, charts, ai, onRetry }) {
    const { stats, days, busyHours, lastUnpaidExits } = charts
    const unpaidDiff = stats.unpaidExits - lastUnpaidExits
    const entryShare = weekendShare(days, 'entries')
    const feeShare = weekendShare(days, 'paidFee')

    return (
        <main className="wp-page">
            <header className="wp-head">
                <div>
                    <div className="wp-brand"><ChagokLogoMark size={18} />CHAGOK</div>
                    <h1>{stats.branchName} 주간 운영 보고서</h1>
                </div>
                <div className="wp-meta">
                    <b>{week.slice(0, 4)}.{dayLabel(week)} ~ {dayLabel(addDays(week, 6))}</b>
                    <div>비교 기간 {dayLabel(addDays(week, -7))} ~ {dayLabel(addDays(week, -1))}</div>
                </div>
            </header>

            <p className="wp-lead">{leadText(stats)}</p>

            <dl className="wp-kpis">
                <Kpi label="입차" value={stats.entries.current} unit="대" note={compareText(stats.entries, '대')} />
                <Kpi label="정산 요금" value={stats.paidFee.current} unit="원" note={compareText(stats.paidFee, '원')} />
                <Kpi label="평균 주차 시간" value={stats.avgParkedMinutes} unit="분" note={compareText(stats.parkedMinutes, '분')} />
                <Kpi
                    label="미정산 출차"
                    value={stats.unpaidExits}
                    unit="대"
                    note={`전주 ${lastUnpaidExits}대 · ${unpaidDiff === 0 ? '변화 없음' : `${Math.abs(unpaidDiff)}대 ${unpaidDiff > 0 ? '늘어남' : '줄어듦'}`}`}
                />
            </dl>

            <div className="wp-two">
                <section>
                    <h2>요일별 입차 (대)</h2>
                    <Legend items={WEEKS} />
                    <DayBars
                        label="요일별 입차 대수, 전주와 비교"
                        bars={days.map((day) => ({ day: day.day, now: day.entries, last: day.lastEntries }))}
                        minStep={1}
                    />
                    {entryShare != null && <p className="wp-cap">주말 이틀이 전체 입차의 {entryShare}%를 차지했습니다.</p>}
                </section>
                <section>
                    <h2>요일별 정산 요금 (만 원)</h2>
                    <Legend items={WEEKS} />
                    <DayBars
                        label="요일별 정산 요금, 전주와 비교"
                        bars={days.map((day) => ({ day: day.day, now: day.paidFee / 10000, last: day.lastPaidFee / 10000 }))}
                        minStep={0.1}
                        format={(value) => value.toFixed(1)}
                    />
                    {feeShare != null && <p className="wp-cap">주말 이틀이 전체 정산 요금의 {feeShare}%를 차지했습니다.</p>}
                </section>
            </div>

            <div className="wp-wide">
                <section>
                    <h2>시간대별 혼잡 현황 (입차 대수)</h2>
                    <BusyHeatmap busyHours={busyHours} />
                    {stats.busyTimes.length > 0 && (
                        <p className="wp-cap">
                            입차가 몰린 때는 {stats.busyTimes.map((time) => `${time.day} ${time.hour}시(${time.entries}대)`).join(', ')}입니다.
                        </p>
                    )}
                </section>
                <section>
                    <h2>출차 구성</h2>
                    <ExitSplit paid={stats.paidExits.current} free={stats.freeExits.current} unpaid={stats.unpaidExits} />
                    <table className="wp-table">
                        <tbody>
                            <tr><th scope="row">미정산 남은 요금</th><td>{stats.unpaidFee.toLocaleString()}원</td></tr>
                            <tr><th scope="row">번호판 확인 필요</th><td>{stats.totalNeedsCheck}건</td></tr>
                            <tr><th scope="row">가장 오래된 확인 필요</th><td>{stats.oldestNeedsCheck ? dayLabel(stats.oldestNeedsCheck) : '–'}</td></tr>
                            <tr><th scope="row">하루 넘게 주차 중</th><td>{stats.longParked}대</td></tr>
                        </tbody>
                    </table>
                </section>
            </div>

            <Todo ai={ai} onRetry={onRetry} />

            <footer className="wp-foot">
                <span>입차는 입차 시각, 요금은 출차 시각 기준으로 집계했습니다.</span>
                <span>차곡 주차 관리 플랫폼</span>
            </footer>
        </main>
    )
}

function Kpi({ label, value, unit, note }) {
    return (
        <div>
            <dt>{label}</dt>
            <dd>
                <strong>{value != null ? `${value.toLocaleString()}${unit}` : '–'}</strong>
                <small>{note}</small>
            </dd>
        </div>
    )
}

// AI가 쓴 할 일과 근거 조항
function Todo({ ai, onRetry }) {
    const items = ai ? todoItems(ai.report, ai.rules) : []
    return (
        <section className="wp-todo">
            <h2>조치 권고 사항</h2>
            {!ai && <p className="wp-cap" role="status">AI가 조치 권고 사항을 쓰고 있습니다…</p>}
            {ai && !ai.report && (
                <p className="wp-cap">
                    AI가 조치 권고 사항을 쓰지 못했습니다. <button type="button" className="btn btn--sm" onClick={onRetry}>다시 시도</button>
                </p>
            )}
            {ai?.report && items.length === 0 && <p className="wp-cap">따로 조치할 일이 없습니다.</p>}
            {items.length > 0 && (
                <>
                    <ol>
                        {items.map((item) => (
                            <li key={item.text}>
                                {item.text}
                                {item.rules.map((title) => <em key={title}>{title}</em>)}
                            </li>
                        ))}
                    </ol>
                    <p className="wp-note">'조치 권고 사항'은 AI가 운영 규정을 참고해 쓴 글입니다. 실제 조치 전에 규정 원문을 확인해 주세요.</p>
                </>
            )}
        </section>
    )
}

export default WeeklyPrintPage
