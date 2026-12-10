import { useEffect, useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Card from '../components/common/Card.jsx'
import ViolationPrototypePanel, { StageFlow } from '../components/violations/ViolationPrototypePanel.jsx'
import useViolationRecords from '../hooks/useViolationRecords.js'
import { formatDetectedAt, formatElapsed, locationLabel } from '../utils/violationFormat.js'
import './ViolationPage.css'

function ViolationPage() {
  const { items, loading, error, lastFetchedAt, refresh } = useViolationRecords()
  const [selectedId, setSelectedId] = useState(null)
  const [now, setNow] = useState(Date.now)
  const selected = items.find((item) => item.recordId === selectedId) ?? items[0] ?? null

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000)
    return () => clearInterval(timer)
  }, [])

  return (
    <>
      <PageHeader title="위반 주차" subtitle="확인 필요 상태의 주차 기록 · 담당 지점 · 5초마다 갱신">
        <span className="chip chip--red">확인 대기 {items.length}건</span>
        <button type="button" className="btn" onClick={refresh} disabled={loading}>새로고침</button>
      </PageHeader>

      <div className="page-body">
        {error && (
          <p className="vio-notice vio-notice--error" role="alert">
            {error} {lastFetchedAt ? '마지막으로 조회한 목록을 표시합니다.' : '목록을 불러오지 못했습니다.'}
          </p>
        )}
        <div className="vio">
          <Card className="vio-table-card">
            <div className="vio-table-scroll">
              <table className="vio-table" aria-busy={loading}>
                <thead>
                  <tr>
                    <th>기록 ID</th><th>유형 · 위치</th><th>차량번호</th>
                    <th>감지시간</th><th>경과</th><th>조치 단계</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.recordId} className={item.recordId === selected?.recordId ? 'is-selected' : ''}
                      tabIndex={0} aria-selected={item.recordId === selected?.recordId}
                      onClick={() => setSelectedId(item.recordId)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          setSelectedId(item.recordId)
                        }
                      }}>
                      <td className="mono vio-table__id">{item.recordId}</td>
                      <td>
                        <div className="vio-table__type">확인 필요</div>
                        <div className="vio-table__where">{locationLabel(item)}</div>
                      </td>
                      <td><span className="plate">{item.plateNumber || '번호 미확인'}</span></td>
                      <td className="mono vio-table__detected">
                        <DetectionTime value={item.detectedAt} />
                        {item.detectedAtEstimated && <div className="vio-table__where">기존 기록 · 최근 수정 시각 기준</div>}
                      </td>
                      <td className="vio-table__elapsed">{formatElapsed(item.detectedAt, now)}</td>
                      <td><StageFlow current="접수" /></td>
                    </tr>
                  ))}
                  {items.length === 0 && (
                    <tr><td colSpan={6} className="empty" role="status">
                      {loading ? '주차 기록을 불러오는 중입니다.' : error ? '조회된 주차 기록이 없습니다.' : '확인이 필요한 주차 기록이 없습니다.'}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          <ViolationPrototypePanel />
        </div>
      </div>
    </>
  )
}

function DetectionTime({ value }) {
  const formatted = formatDetectedAt(value)
  if (!value || formatted === '시각 미확인') return formatted
  const [date, time] = formatted.split(' ')
  return <time dateTime={value}><span className="vio-table__date">{date}</span>{time}</time>
}

export default ViolationPage
