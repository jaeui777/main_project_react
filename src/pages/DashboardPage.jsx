import { useEffect, useState } from 'react'
import { PARKING_CHANGED } from '../api/notificationApi.js'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import { getDashboard } from '../api/dashboardApi.js'
import { errorMessage } from '../api/client.js'
import { PARKING_FLOORS, summarize } from '../data/parkingData.js'
import { OPEN_VIOLATION_COUNT } from '../data/violationData.js'
import {
  CONGESTION_THRESHOLD,
  GRADE_SHARE,
  HOURLY_OCCUPANCY,
  KPI_BY_PERIOD,
  PERIOD_OPTIONS,
  VIOLATION_TYPES_TODAY,
} from '../data/dashboardData.js'
import './DashboardPage.css'

// 혼잡 안내(샘플 카드)에서만 쓰는 샘플 층 데이터
const FLOOR_STATS = PARKING_FLOORS.map((floor) => ({ id: floor.id, ...summarize(floor.spaces) }))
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
  const kpi = KPI_BY_PERIOD[period] // 입차 증감·위반 등 아직 샘플인 값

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

  const seat = dashboard?.seat
  // 서버는 아래층부터(B3 → B1) 보내므로, 위층(B1)이 위에 오도록 뒤집기
  const floors = [...(dashboard?.floors ?? [])].reverse()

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
            {dashboard ? dashboard.entries.toLocaleString() : '–'}
            <small>대</small>
          </div>
          {/* 증감률은 아직 샘플 (이전 기간 비교 API 없음) */}
          <div className="dash-kpi__sub mock-text" title="샘플 데이터">
            <span className={kpi.entryDelta >= 0 ? 'dash-up' : 'dash-down'}>
              {kpi.entryDelta >= 0 ? '▲' : '▼'} {Math.abs(kpi.entryDelta)}%
            </span>{' '}
            {kpi.entryCompare}
          </div>
        </Card>

        {/* 위반: 샘플 (위반 API 없음) */}
        <Card className="dash-kpi is-mock">
          <div className="dash-kpi__label">{kpi.violationLabel}</div>
          <div className="dash-kpi__value dash-kpi__value--alert">
            {OPEN_VIOLATION_COUNT}
            <small>건</small>
          </div>
          <div className="dash-kpi__sub">{kpi.violationSub}</div>
        </Card>

        {/* 시간대별 점유율·혼잡 예측: 샘플 */}
        <Card
          className="dash-chart-card is-mock"
          title="시간대별 점유율 · 혼잡 예측"
          extra={
            <div className="legend">
              <span className="legend__item">
                <i className="legend__swatch" style={{ background: 'var(--brown)' }} />
                실측
              </span>
              <span className="legend__item">
                <i className="legend__swatch" style={{ border: '1px solid var(--muted-2)' }} />
                예측(ML)
              </span>
              <span className="legend__item">
                <i className="legend__swatch" style={{ background: 'var(--amber)', height: 3 }} />
                지난주 평균
              </span>
            </div>
          }
        >
          <HourlyChart data={HOURLY_OCCUPANCY} />
          <CongestionAlert />
        </Card>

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

        {/* 등급별 방문·위반 유형: 샘플 */}
        <Card className="dash-mix-card is-mock" title="등급별 방문 유형">
          <div className="dash-stack" aria-label="등급별 방문 비율">
            {GRADE_SHARE.map((item) => (
              <div key={item.grade} style={{ width: `${item.share}%`, background: item.color }} title={`${item.grade} ${item.share}%`} />
            ))}
          </div>
          <div className="legend dash-stack-legend">
            {GRADE_SHARE.map((item) => (
              <span key={item.grade} className="legend__item">
                <i className="legend__swatch" style={{ background: item.color }} />
                {item.grade} {item.share}%
              </span>
            ))}
          </div>

          <h3 className="card__title dash-sub-title">오늘 위반 유형</h3>
          <ViolationTypeList items={VIOLATION_TYPES_TODAY} />
        </Card>
      </div>
    </>
  )
}

// 시간대별 막대 그래프 (실측 · 예측 · 지난주 평균)
function HourlyChart({ data }) {
  return (
    <div className="hchart">
      <div className="hchart__plot">
        {[100, 75, 50, 25].map((line) => (
          <div key={line} className="hchart__grid" style={{ bottom: `${line}%` }}>
            <span>{line}%</span>
          </div>
        ))}
        <div className="hchart__bars">
          {data.map((item) => {
            const value = item.actual ?? item.forecast
            const isForecast = item.actual === undefined
            const isCongested = isForecast && value >= CONGESTION_THRESHOLD
            let variant = 'actual'
            if (item.now) variant = 'now'
            else if (isCongested) variant = 'alert'
            else if (isForecast) variant = 'forecast'
            return (
              <div key={item.hour} className="hchart__col" title={`${item.hour}시 ${isForecast ? '예측' : '실측'} ${value}%`}>
                {(item.now || isCongested) && (
                  <span className={`hchart__value hchart__value--${variant}`} style={{ bottom: `${value}%` }}>
                    {value}%
                  </span>
                )}
                <div className={`hchart__bar hchart__bar--${variant}`} style={{ height: `${value}%` }} />
                <div className="hchart__avg" style={{ bottom: `${item.lastWeek}%` }} />
              </div>
            )
          })}
        </div>
      </div>
      <div className="hchart__labels">
        {data.map((item) => (
          <span key={item.hour} className={item.now ? 'is-now' : ''}>
            {item.hour}시
          </span>
        ))}
      </div>
    </div>
  )
}

// 예측값 중 가장 높은 시간대를 찾아 혼잡 안내 문구를 만듭니다.
function CongestionAlert() {
  const forecasts = HOURLY_OCCUPANCY.filter((item) => item.forecast !== undefined)
  const peak = forecasts.reduce((max, item) => (item.forecast > max.forecast ? item : max), forecasts[0])
  const firstCongested = forecasts.find((item) => item.forecast >= CONGESTION_THRESHOLD)
  if (!firstCongested) return null

  const quietFloors = [...FLOOR_STATS]
    .sort((a, b) => a.rate - b.rate)
    .slice(0, 2)
    .map((floor) => floor.id)
    .sort()
    .join('·')

  return (
    <div className="dash-alert" role="alert">
      <span className="dash-alert__icon">⚠</span>
      <strong>
        {peak.hour}시 혼잡 단계 예측 ({peak.forecast}%)
      </strong>
      <span>
        — {quietFloors} 분산 안내를 {firstCongested.hour - 1}:00부터 자동 송출하도록 예약했습니다.
      </span>
    </div>
  )
}

function ViolationTypeList({ items }) {
  const max = Math.max(...items.map((item) => item.count))
  return (
    <ul className="dash-vtypes">
      {items.map((item) => (
        <li key={item.type} className="dash-vtypes__row">
          <span className="dash-vtypes__name">{item.type}</span>
          <div className="bar bar--thin">
            <div
              className="bar__fill"
              style={{ width: `${(item.count / max) * 100}%`, background: 'var(--red)', opacity: 0.4 + (item.count / max) * 0.6 }}
            />
          </div>
          <span className="dash-vtypes__count">{item.count}</span>
        </li>
      ))}
    </ul>
  )
}

export default DashboardPage
