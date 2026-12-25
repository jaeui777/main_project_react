import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import Card from '../common/Card.jsx'
import ReportMailSetting from './ReportMailSetting.jsx'
import { getWeeklyReport } from '../../api/reportApi.js'
import { errorMessage } from '../../api/client.js'
import './WeeklyReportCard.css'

// '2026-12-14T00:00:00' → '12.14'
const monthDay = (value) => value.slice(5, 10).replace('-', '.')

// 대시보드의 AI 주간 요약 카드: 위쪽은 집계 숫자, 아래쪽은 AI가 쓴 글
function WeeklyReportCard({ className = '' }) {
    const [data, setData] = useState(null) // null: 불러오는 중
    const [error, setError] = useState('')
    const [request, setRequest] = useState({ refresh: false }) // 바뀔 때마다 다시 불러옴

    useEffect(() => {
        let ignore = false // 화면이 사라진 뒤 도착한 응답은 무시
        getWeeklyReport(request.refresh)
            .then((result) => {
                if (!ignore) setData(result)
            })
            .catch((err) => {
                if (!ignore) setError(errorMessage(err))
            })
        return () => {
            ignore = true
        }
    }, [request])

    // 기억해 둔 요약 대신 새로 만들기
    function remake() {
        setData(null)
        setError('')
        setRequest({ refresh: true })
    }

    const stats = data?.stats
    const loading = !data && !error

    return (
        <Card
            className={className}
            title="AI 주간 요약"
            extra={
                <div className="wr-extra">
                    {stats && `${monthDay(stats.from)} ~ ${monthDay(stats.to)} ${stats.to.slice(11, 16)} 기준`}
                    <button type="button" className="btn btn--sm" onClick={remake} disabled={loading}>
                        새로 만들기
                    </button>
                    <Link className="btn btn--sm" to="/reports/weekly">
                        지난주 보고서 (PDF)
                    </Link>
                </div>
            }
        >
            {error && <p className="empty wr-error">{error}</p>}
            {loading && (
                <p className="empty" role="status">
                    AI가 이번 주 기록으로 요약을 쓰고 있습니다…
                </p>
            )}
            {stats && (
                <>
                    <dl className="wr-stats">
                        <Stat label="입차" value={stats.entries.current} unit="대" compare={stats.entries} />
                        <Stat label="출차" value={stats.exits.current} unit="대" compare={stats.exits} />
                        <Stat label="정산 요금" value={stats.paidFee?.current} unit="원" compare={stats.paidFee} />
                        <Stat label="평균 주차 시간" value={stats.avgParkedMinutes} unit="분" compare={stats.parkedMinutes} />
                        <Stat label="입차가 가장 많은 시간" value={stats.peakHour} unit="시" />
                        <Stat
                            label="미정산 출차"
                            value={stats.unpaidExits}
                            unit="대"
                            note={stats.unpaidFee > 0 && `${stats.unpaidFee.toLocaleString()}원`}
                        />
                        <Stat
                            label="번호판 확인 필요"
                            value={stats.totalNeedsCheck}
                            unit="건"
                            note={stats.totalNeedsCheck > stats.needsCheck && `이번 주 ${stats.needsCheck}건`}
                        />
                        <Stat label="하루 넘게 주차 중" value={stats.longParked} unit="대" />
                    </dl>
                    {data.report ? (
                        <>
                            <ReportText report={data.report} />
                            <RuleList report={data.report} rules={data.rules} />
                            <p className="wr-note">'조치 권고 사항'은 AI가 운영 규정을 참고해 쓴 글입니다. 실제 조치 전에 위 규정을 확인해 주세요.</p>
                        </>
                    ) : (
                        <p className="empty">{data.notice}</p>
                    )}
                </>
            )}
            <ReportMailSetting />
        </Card>
    )
}

// 숫자 한 칸 (값이 없으면 '–'). compare를 주면 지난주 같은 기간과 비교도, note를 주면 옆에 작은 설명도 표시
function Stat({ label, value, unit, compare, note }) {
    return (
        <div>
            <dt>{label}</dt>
            <dd>
                {value != null ? `${value.toLocaleString()}${unit}` : '–'}
                {compare?.diffPercent != null && (
                    <small className={compare.diff >= 0 ? 'dash-up' : 'dash-down'} title={`지난주 같은 기간 ${compare.last.toLocaleString()}${unit}`}>
                        {compare.diff > 0 ? '▲' : compare.diff < 0 ? '▼' : '–'} {Math.abs(compare.diffPercent)}%
                    </small>
                )}
                {note && <small className="wr-stat-note">{note}</small>}
            </dd>
        </div>
    )
}

// 요약문을 문단으로 나눠 제목을 붙인다. 문단 수가 다르면 제목 없이 그대로 표시
const REPORT_TITLES = ['주간 운영 현황', '주요 특이사항', '조치 권고 사항']

function ReportText({ report }) {
    const paragraphs = report.split(/\n\s*\n/)
    if (paragraphs.length !== REPORT_TITLES.length) return <p className="wr-report">{report}</p>
    return paragraphs.map((text, i) => (
        <section key={REPORT_TITLES[i]} className="wr-section">
            <h3>{REPORT_TITLES[i]}</h3>
            <p className="wr-report">{text}</p>
        </section>
    ))
}

// 요약문에 번호가 나온 조항만 골라, 누르면 원문이 펼쳐지게 표시
function RuleList({ report, rules }) {
    const cited = rules.filter((rule) => report.includes(rule.title.split(' ')[0])) // '제42조 미납…' → '제42조'
    return cited.map((rule) => (
        <details key={rule.title} className="wr-rule">
            <summary>{rule.title}</summary>
            <p>{rule.content}</p>
        </details>
    ))
}

export default WeeklyReportCard