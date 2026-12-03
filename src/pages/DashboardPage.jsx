import { useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import { PARKING_FLOORS, TOTAL_SUMMARY, summarize } from '../data/parkingData.js'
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

const FLOOR_STATS = PARKING_FLOORS.map((floor) => ({ id: floor.id, ...summarize(floor.spaces) }))
const BUSY_RATE = 85 // 이 이상이면 층 막대를 주황색으로

function DashboardPage() {
  const [period, setPeriod] = useState('today')
  const kpi = KPI_BY_PERIOD[period]

  return (
    <>
      <PageHeader title="대시보드" subtitle="본점 · 지상 및 B1–B4 전체 현황">
        <Segmented label="조회 기간" options={PERIOD_OPTIONS} value={period} onChange={setPeriod} />
      </PageHeader>

      <div className="page-body dash">
        <Card className="dash-kpi">
          <div className="dash-kpi__label">현재 점유율</div>
          <div className="dash-kpi__value">
            {TOTAL_SUMMARY.rate}
            <small>%</small>
          </div>
          <div className="dash-kpi__sub">
            {TOTAL_SUMMARY.occupied} / {TOTAL_SUMMARY.total}면 · 잔여 {TOTAL_SUMMARY.free}면
          </div>
        </Card>

        <Card className="dash-kpi">
          <div className="dash-kpi__label">{kpi.entryLabel}</div>
          <div className="dash-kpi__value">
            {kpi.entries.toLocaleString()}
            <small>대</small>
          </div>
          <div className="dash-kpi__sub">
            <span className={kpi.entryDelta >= 0 ? 'dash-up' : 'dash-down'}>
              {kpi.entryDelta >= 0 ? '▲' : '▼'} {Math.abs(kpi.entryDelta)}%
            </span>{' '}
            {kpi.entryCompare}
          </div>
        </Card>

        <Card className="dash-kpi">
          <div className="dash-kpi__label">{kpi.violationLabel}</div>
          <div className="dash-kpi__value dash-kpi__value--alert">
            {OPEN_VIOLATION_COUNT}
            <small>건</small>
          </div>
          <div className="dash-kpi__sub">{kpi.violationSub}</div>
        </Card>

        <Card
          className="dash-chart-card"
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
            {FLOOR_STATS.map((floor) => (
              <li key={floor.id} className="dash-floors__row">
                <span className="dash-floors__name serif">{floor.id}</span>
                <div className="bar">
                  <div
                    className="bar__fill"
                    style={{
                      width: `${floor.rate}%`,
                      background: floor.rate >= BUSY_RATE ? 'var(--amber)' : 'var(--brown)',
                    }}
                  />
                </div>
                <span className="dash-floors__rate">{floor.rate}%</span>
                <span className="dash-floors__free">잔여 {floor.free}면</span>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="dash-mix-card" title="등급별 방문 유형">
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
