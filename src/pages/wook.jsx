import { useState, useMemo } from 'react'
import { NavLink } from 'react-router-dom'
import Icon from '../components/common/Icon.jsx'

const PAGE_PATH = '/wook'
const API_URL = import.meta.env.VITE_WOOK_API_URL || 'http://localhost:8080'

const styles = `
  .wook-floor-page {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  /* 상단 층수 선택기 및 상태 */
  .wook-top-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 1rem;
    margin-bottom: 0.5rem;
  }

  .wook-floor-selector {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .floor-tabs {
    display: inline-flex;
    background: #e9e4dc;
    border-radius: 8px;
    padding: 4px;
  }

  .floor-tab {
    padding: 6px 16px;
    border-radius: 6px;
    cursor: pointer;
    font-weight: 600;
    color: #7d766d;
    border: none;
    background: transparent;
    transition: all 0.2s;
  }

  .floor-tab.is-active {
    background: white;
    color: #1f1d1a;
    box-shadow: 0 1px 3px rgba(0,0,0,0.1);
  }

  .add-floor-btn {
    padding: 6px 12px;
    border-radius: 6px;
    background: #d6cfc8;
    color: #5c564e;
    border: none;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.2s;
  }

  .add-floor-btn:hover {
    background: #cbc4b8;
  }

  .wook-status-time {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    color: #46885b;
    font-size: 0.85rem;
    font-weight: 500;
  }

  .wook-status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #46885b;
  }

  /* 타이틀 및 범례 영역 */
  .wook-floor-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: 1rem;
  }

  .wook-floor-title {
    margin: 0;
    font-size: 1.75rem;
    font-weight: 700;
    color: var(--ink, #1f1d1a);
    letter-spacing: -0.02em;
  }

  .wook-floor-subtitle {
    margin: 0.35rem 0 0;
    font-size: 0.875rem;
    color: var(--muted, #7d766d);
  }

  .wook-legend {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 1rem;
    font-size: 0.8rem;
    color: #5c564e;
  }

  .wook-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }

  .wook-legend-dot {
    width: 9px;
    height: 9px;
    border-radius: 2px;
    display: inline-block;
  }

  /* 구역 평면도 보드 */
  .wook-floor-board {
    background: #f5f2eb;
    border: 1px solid #e6e0d4;
    border-radius: 12px;
    padding: 1.75rem;
  }

  .wook-zone-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 2.25rem 2.5rem;
  }

  @media (max-width: 960px) {
    .wook-zone-grid {
      grid-template-columns: 1fr;
    }
  }

  .wook-zone-section {
    display: flex;
    flex-direction: column;
  }

  .wook-zone-label {
    font-family: var(--font-mono);
    font-size: 0.78rem;
    font-weight: 600;
    color: #8c857b;
    letter-spacing: 0.06em;
    margin-bottom: 0.65rem;
  }

  /* 주차면 도식도 */
  .parking-map-wrapper {
    width: 100%;
    display: flex;
    flex-direction: column;
  }

  .parking-row {
    display: flex;
    gap: 6px;
    width: 100%;
  }

  .parking-slot {
    flex: 1;
    height: 3.1rem;
    border-radius: 4px;
    transition: transform 0.15s ease, opacity 0.15s ease;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    font-weight: 600;
    cursor: pointer;
    user-select: none;
  }

  .parking-slot:hover {
    transform: translateY(-2px);
    opacity: 0.92;
    box-shadow: 0 4px 6px rgba(0,0,0,0.1);
  }

  .parking-slot.is-selected {
    border: 2px solid #1f1d1a;
    transform: translateY(-2px);
  }

  .parking-slot--available {
    background-color: #46885b;
    color: rgba(255, 255, 255, 0.85);
  }

  .parking-slot--occupied {
    background-color: #d6cfc8;
    color: #7d766d;
  }

  .parking-aisle {
    width: 100%;
    border-top: 1.5px dashed #cbc4b8;
    margin: 0.55rem 0;
  }

  /* 사진 등록 (업로드) 플레이스홀더 */
  .wook-upload-placeholder {
    min-height: 7.35rem;
    border: 1.5px dashed #d2cabe;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.45);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.65rem;
    padding: 1rem;
  }

  .upload-btn-wrapper {
    position: relative;
    overflow: hidden;
    display: inline-block;
  }

  .upload-btn-wrapper input[type=file] {
    font-size: 100px;
    position: absolute;
    left: 0;
    top: 0;
    opacity: 0;
    cursor: pointer;
  }

  /* 선택 정보 및 로그 영역 */
  .wook-bottom-section {
    display: grid;
    grid-template-columns: 280px 1fr;
    gap: 1.5rem;
  }

  @media (max-width: 768px) {
    .wook-bottom-section {
      grid-template-columns: 1fr;
    }
  }

  .wook-info-panel, .wook-log-panel {
    background: #fff;
    border: 1px solid #e6e0d4;
    border-radius: 12px;
    padding: 1.5rem;
  }

  .wook-info-label {
    font-size: 0.95rem;
    color: #7d766d;
    margin-bottom: 0.5rem;
    font-weight: 600;
  }

  .wook-info-value {
    font-size: 2.25rem;
    font-weight: 700;
    color: #1f1d1a;
    font-family: var(--font-mono);
  }

  .wook-info-status {
    margin-top: 0.75rem;
    font-size: 0.9rem;
    font-weight: 600;
  }

  .wook-log-panel {
    max-height: 300px;
    overflow-y: auto;
  }

  .wook-log-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.85rem;
  }

  .wook-log-table th {
    text-align: left;
    padding: 0.5rem;
    border-bottom: 1px solid #e6e0d4;
    color: #7d766d;
    position: sticky;
    top: 0;
    background: #fff;
  }

  .wook-log-table td {
    padding: 0.75rem 0.5rem;
    border-bottom: 1px solid #f5f2eb;
    color: #1f1d1a;
  }
`

export function WookSidebarLink() {
  return (
    <NavLink
      to={PAGE_PATH}
      className={({ isActive }) => (isActive ? 'sidebar__link is-active' : 'sidebar__link')}
    >
      <Icon name="report" />
      <span className="sidebar__link-label">욱</span>
    </NavLink>
  )
}

export default function WookPage() {
  // 층수 관리 (기본 B1~B4)
  const [floors, setFloors] = useState(['B1', 'B2', 'B3', 'B4'])
  const [activeFloor, setActiveFloor] = useState('B1')

  // 각 층별, 구역별 데이터 상태
  const [results, setResults] = useState({})
  const [loading, setLoading] = useState({})
  
  // 선택된 주차면 정보
  const [selectedSlot, setSelectedSlot] = useState(null)

  // 층 추가 (B5까지)
  const handleAddFloor = () => {
    if (!floors.includes('B5')) {
      setFloors([...floors, 'B5'])
      setActiveFloor('B5')
    }
  }

  // 주차면 번호 포맷팅 (예: 1 -> "01")
  const padZero = (num) => String(num).padStart(2, '0')

  // 사진 등록 핸들러
  const handleImageUpload = async (zone, event) => {
    const file = event.target.files[0]
    if (!file) return

    const formData = new FormData()
    formData.append('file', file)
    formData.append('zone', zone)

    setLoading(prev => ({
      ...prev,
      [activeFloor]: { ...(prev[activeFloor] || {}), [zone]: true }
    }))

    try {
      const response = await fetch(`${API_URL}/parkseat`, {
        method: 'POST',
        body: formData,
      })

      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const data = await response.json()
      
      setResults(prev => ({
        ...prev,
        [activeFloor]: { ...(prev[activeFloor] || {}), [zone]: data }
      }))
    } catch (error) {
      console.error(`[${activeFloor} Zone ${zone}] 변환 실패:`, error)
      alert(`${activeFloor} ${zone}구역 변환에 실패했습니다.`)
    } finally {
      setLoading(prev => ({
        ...prev,
        [activeFloor]: { ...(prev[activeFloor] || {}), [zone]: false }
      }))
    }
    event.target.value = ''
  }

  // 주차면 클릭 시 상세정보 업데이트
  const handleSlotClick = (zone, bay) => {
    const slotName = `${zone}${padZero(bay.id)}`
    setSelectedSlot({
      floor: activeFloor,
      zone: zone,
      id: bay.id,
      slotName: slotName,
      available: bay.available,
      fullId: `${activeFloor}-${slotName}`
    })
  }

  const zones = ['A', 'B', 'C', 'D']
  const currentFloorResults = results[activeFloor] || {}
  const currentFloorLoading = loading[activeFloor] || {}

  // 현재 층의 통계 계산
  const registeredZones = zones.map(z => currentFloorResults[z]).filter(Boolean)
  const totalBays = registeredZones.reduce((sum, z) => sum + (z.total_bays || 0), 0)
  const availableBays = registeredZones.reduce((sum, z) => sum + (z.available_bays ?? z.total_bays ?? 0), 0)
  const occupiedBays = Math.max(0, totalBays - availableBays)

  // 현재 층의 전체 로그 목록 생성
  const allLogs = useMemo(() => {
    let logs = []
    zones.forEach(zone => {
      const result = currentFloorResults[zone]
      if (result) {
        const addBays = (bays) => {
          (bays || []).forEach(bay => {
            logs.push({
              floor: activeFloor,
              zone: zone,
              id: bay.id,
              slotName: `${zone}${padZero(bay.id)}`,
              available: bay.available
            })
          })
        }
        addBays(result.left)
        addBays(result.right)
      }
    })
    return logs
  }, [currentFloorResults, activeFloor])

  // 현재 시각 포맷팅
  const now = new Date()
  const timeString = `${now.getFullYear()}.${padZero(now.getMonth() + 1)}.${padZero(now.getDate())} ${padZero(now.getHours())}:${padZero(now.getMinutes())}`

  return (
    <>
      <style>{styles}</style>
      <div className="page-body wook-floor-page">
        
        {/* 상단 층수 탭 및 실시간 시계 */}
        <div className="wook-top-bar">
          <div className="wook-floor-selector">
            <div className="floor-tabs">
              {floors.map(floor => (
                <button
                  key={floor}
                  className={`floor-tab ${activeFloor === floor ? 'is-active' : ''}`}
                  onClick={() => setActiveFloor(floor)}
                >
                  {floor}
                </button>
              ))}
            </div>
            {!floors.includes('B5') && (
              <button className="add-floor-btn" onClick={handleAddFloor}>+ B5 추가</button>
            )}
          </div>
          <div className="wook-status-time">
            <i className="wook-status-dot" /> 실시간 - {timeString}
          </div>
        </div>

        {/* 타이틀 및 요약 정보 */}
        <div className="wook-floor-header">
          <div>
            <h1 className="wook-floor-title">주차면 현황 (지하 {activeFloor.replace('B', '')}층)</h1>
            <p className="wook-floor-subtitle">
              {totalBays}면 · 주차 {occupiedBays} · 빈자리 {availableBays} · 카메라 {registeredZones.length}대
            </p>
          </div>
          <div className="wook-legend">
            <span className="wook-legend-item"><i className="wook-legend-dot" style={{ backgroundColor: '#46885b' }} />빈자리</span>
            <span className="wook-legend-item"><i className="wook-legend-dot" style={{ backgroundColor: '#a37b3b' }} />VIP 빈자리</span>
            <span className="wook-legend-item"><i className="wook-legend-dot" style={{ backgroundColor: '#4673a8' }} />장애인 빈자리</span>
            <span className="wook-legend-item"><i className="wook-legend-dot" style={{ backgroundColor: '#d6cfc8' }} />주차 중</span>
            <span className="wook-legend-item"><i className="wook-legend-dot" style={{ backgroundColor: '#c24d3b' }} />무단·위반</span>
          </div>
        </div>

        {/* 주차장 평면도 (A~D 구역) */}
        <div className="wook-floor-board">
          <div className="wook-zone-grid">
            {zones.map((zone) => {
              const isLoading = currentFloorLoading[zone]
              const result = currentFloorResults[zone]
              const hasValidBays = result && result.total_bays > 0

              return (
                <div key={zone} className="wook-zone-section">
                  <div className="wook-zone-label">ZONE {zone}</div>

                  {isLoading ? (
                    <div className="wook-upload-placeholder">
                      <span>변환중입니다...</span>
                    </div>
                  ) : hasValidBays ? (
                    <div className="parking-map-wrapper">
                      <div className="parking-row">
                        {(result.left || []).map((bay) => (
                          <div
                            key={bay.id}
                            onClick={() => handleSlotClick(zone, bay)}
                            className={`parking-slot ${
                              bay.available ? 'parking-slot--available' : 'parking-slot--occupied'
                            } ${selectedSlot?.fullId === `${activeFloor}-${zone}${padZero(bay.id)}` ? 'is-selected' : ''}`}
                          >
                            {zone}{padZero(bay.id)}
                          </div>
                        ))}
                      </div>

                      <div className="parking-aisle" />

                      <div className="parking-row">
                        {(result.right || []).map((bay) => (
                          <div
                            key={bay.id}
                            onClick={() => handleSlotClick(zone, bay)}
                            className={`parking-slot ${
                              bay.available ? 'parking-slot--available' : 'parking-slot--occupied'
                            } ${selectedSlot?.fullId === `${activeFloor}-${zone}${padZero(bay.id)}` ? 'is-selected' : ''}`}
                          >
                            {zone}{padZero(bay.id)}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="wook-upload-placeholder">
                      <span className="wook-empty-text">사진을 등록해주세요</span>
                      <div className="upload-btn-wrapper">
                        <button type="button" className="btn btn--dark">사진 등록</button>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => handleImageUpload(zone, e)}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* 하단 상세 정보 & 전체 로그 */}
        <div className="wook-bottom-section">
          {/* 선택 주차면 정보창 */}
          <div className="wook-info-panel">
            <div className="wook-info-label">선택 주차면</div>
            {selectedSlot ? (
              <>
                <div className="wook-info-value">{selectedSlot.fullId}</div>
                <div className="wook-info-status" style={{ color: selectedSlot.available ? '#46885b' : '#7d766d' }}>
                  상태: {selectedSlot.available ? '주차 가능' : '주차 중 (점유)'}
                </div>
              </>
            ) : (
              <div style={{ color: '#a8a29a', marginTop: '1rem' }}>도식도에서 주차면을 클릭해주세요.</div>
            )}
          </div>

          {/* 현재 층 주차면 로그 테이블 */}
          <div className="wook-log-panel">
            <div className="wook-info-label" style={{ marginBottom: '1rem' }}>{activeFloor} 주차면 로그 내역</div>
            {allLogs.length > 0 ? (
              <table className="wook-log-table">
                <thead>
                  <tr>
                    <th>층수</th>
                    <th>구역 (Zone)</th>
                    <th>주차면 식별자</th>
                    <th>상태</th>
                  </tr>
                </thead>
                <tbody>
                  {allLogs.map(log => (
                    <tr key={log.slotName}>
                      <td>{log.floor}</td>
                      <td>ZONE {log.zone}</td>
                      <td><strong>{log.floor}-{log.slotName}</strong></td>
                      <td style={{ color: log.available ? '#46885b' : '#7d766d', fontWeight: 600 }}>
                        {log.available ? '빈자리' : '점유'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div style={{ color: '#a8a29a', textAlign: 'center', padding: '2rem 0' }}>
                등록된 주차면 데이터가 없습니다.
              </div>
            )}
          </div>
        </div>

      </div>
    </>
  )
}