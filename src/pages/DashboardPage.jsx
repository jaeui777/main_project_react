import { useEffect, useState } from 'react'
import { PARKING_CHANGED } from '../api/notificationApi.js'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import WeeklyReportCard from '../components/report/WeeklyReportCard.jsx'
import { getDashboard } from '../api/dashboardApi.js'
import { getViolationRecords } from '../api/violationApi.js'
import { errorMessage } from '../api/client.js'
import { PERIOD_OPTIONS } from '../data/dashboardData.js'
import './DashboardPage.css'

const BUSY_RATE = 85 // 이 이상이면 층 막대를 주황색으로

// '사용자 기간'은 아직 API가 지원하지 않아 숨김
const PERIODS = PERIOD_OPTIONS.filter((option) => option.value !== 'custom')
const PERIOD_LABEL = { today: '오늘', '7d': '7일', '30d': '30일' }

// 비율(%) 계산. 전체가 0이면 0%
function percent(part, total) {
  return total > 0 ? Math.round((part / total) * 100) : 0
}

function DashboardPage() {
  const [period, setPeriod] = useState('today')
  const [dashboard, setDashboard] = useState(null) // null: 불러오는 중
  const [error, setError] = useState('')
  const [reloadKey, setReloadKey] = useState(0) // 입출차 신호가 올 때마다 1씩 증가 -> 현황을 다시 불러옴 (= 다시 불러오기 버튼)
  const [checkCount, setCheckCount] = useState(null) // 확인 필요 기록 수 (null: 불러오는 중이거나 실패)

  // 입출차가 저장되면( 서버 SSE 'parking' 신호 ) 현황 다시 불러오기
  useEffect(() =>{
    const reload = () => setReloadKey((key) => key + 1)
    window.addEventListener(PARKING_CHANGED, reload)
    return () => window.removeEventListener(PARKING_CHANGED, reload) // 다른 페이지로 나가면 신호 불러오기를 멈춤(안하면 나간 뒤에도 계속 불러옴)
  }, [])

  // 처음 들어왔을 때 + 기간을 바꿀 때 + 입출차 신호가 올 때마다 현황 다시 불러오기
  useEffect(() => {
    let ignore = false
    getDashboard(period)
      .then((data) => {
        if (ignore) return
        if (typeof data?.branchName !== 'string') {
          setError('대시보드 정보를 불러오지 못했습니다. 서버 응답을 확인해 주세요.')
          return
        }
        setDashboard(data)
        setError('')
      })
      .catch((err) => {
        if (!ignore) setError(errorMessage(err))
      })
    return () => {
      ignore = true
    }
  }, [period, reloadKey])

  // 확인 필요(NEEDS_CHECK) 기록 수: 기간과 상관없이 지금 남아 있는 건수
  useEffect(() => {
    const controller = new AbortController()
    getViolationRecords(controller.signal)
      .then((records) => setCheckCount(records.length))
      .catch(() => {
        if (!controller.signal.aborted) setCheckCount(null) // 실패하면 '–' 표시 (대시보드 다른 카드는 그대로)
      })
    return () => controller.abort()
  }, [reloadKey])

  const seat = dashboard?.seat
  const entryCount = Number.isFinite(dashboard?.entries) ? dashboard.entries.toLocaleString('ko-KR') : null
  // 서버는 아래층부터(B3 → B1) 보내므로, 위층(B1)이 위에 오도록 뒤집기
  const floors = Array.isArray(dashboard?.floors) ? [...dashboard.floors].reverse() : []

  const subtitle = dashboard && `${dashboard.branchName} · ${floors.map((floor) => floor.floorName).join('·')} 전체 현황`

  return (
    <>
      <PageHeader title="대시보드" subtitle={subtitle} feedback={error ? <p role="alert">{error}</p>
        : !dashboard && <p role="status">현황을 불러오는 중입니다.</p>}>
        <Segmented label="조회 기간" options={PERIODS} value={period} onChange={setPeriod} />
      </PageHeader>

      <div className="page-body dash">
        <Card className="dash-kpi">
          <div className="dash-kpi__label">현재 점유율</div>
          <div className="dash-kpi__value">
            {seat ? percent(seat.occupied, seat.total) : '–'}
            <small>%</small>
          </div>
          <div className="dash-kpi__sub">
            {seat ? `${seat.occupied} / ${seat.total}면 · 잔여 ${seat.empty}면` : '–'}
            {seat?.unknown > 0 && ` · 확인 불가 ${seat.unknown}면`}
          </div>
        </Card>

        <Card className="dash-kpi">
          <div className="dash-kpi__label">{PERIOD_LABEL[period]} 입차</div>
          <div className="dash-kpi__value">
            {entryCount ?? '–'}
            {entryCount !== null && <small>대</small>}
          </div>
        </Card>

        {/* 위반 주차 화면과 같은 목록(NEEDS_CHECK)의 건수 */}
        <Card className="dash-kpi">
          <div className="dash-kpi__label">확인 필요 기록</div>
          <div className={`dash-kpi__value${checkCount > 0 ? ' dash-kpi__value--alert' : ''}`}>
            {checkCount ?? '–'}
            {checkCount !== null && <small>건</small>}
          </div>
          <div className="dash-kpi__sub">번호판·위치 확인을 기다리는 기록</div>
        </Card>

        {/* 이번 주 기록과 AI 요약 */}
        <WeeklyReportCard className="dash-report-card" />

        <Card className="dash-floor-card" title="층별 점유">
          <ul className="dash-floors">
            {floors.map((floor) => {
              const rate = percent(floor.occupied, floor.total)
              return (
                <li key={floor.floorId} className="dash-floors__row">
                  <span className="dash-floors__name serif">{floor.floorName}</span>
                  <div className="bar">
                    <div
                      className="bar__fill"
                      style={{
                        width: `${rate}%`,
                        background: rate >= BUSY_RATE ? 'var(--amber)' : 'var(--brown)',
                      }}
                    />
                  </div>
                  <span className="dash-floors__rate">{rate}%</span>
                  <span className="dash-floors__free">잔여 {floor.empty}면</span>
                </li>
              )
            })}
          </ul>
        </Card>
      </div>
    </>
  )
}

export default DashboardPage
