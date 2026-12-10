import { useEffect, useMemo, useRef, useState } from 'react'
import { errorMessage } from '../api/client.js'
import {
  createParkingFloor,
  createParkingZone,
  getParkingFloors,
  getParkingSeats,
  getParkingZones,
  setParkingFloorActive,
  setParkingSeatActive,
  setParkingZoneActive,
  updateParkingFloor,
  updateParkingSeat,
  updateParkingZone,
} from '../api/wookParkingApi.js'
import { numericSeatId, savedSeatId } from '../data/wookSeatNumbers.js'
import WookParkingEditor from './WookParkingEditor.jsx'
import WookSeatDetails from './WookSeatDetails.jsx'
import WookSeatManager from './WookSeatManager.jsx'
import './wook.css'

const API_URL = import.meta.env.VITE_WOOK_API_URL || 'http://localhost:8080'
const DEFAULT_ZONES = ['A', 'B', 'C', 'D']
const EMPTY_ZONES = []
const EMPTY_RESULTS = {}
const padZero = (num) => String(num).padStart(2, '0')
const SEAT_ORDER = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

function savedSlotName(zone, seat) {
  const number = savedSeatId(seat.seatNo, zone)
  return number == null ? seat.seatNo : `${zone}${padZero(number)}`
}

function savedParkingRows(zone, seats) {
  const near = []
  const far = []
  // 사진 인식 번호 11~20은 통로 건너편에 배치합니다.
  const sorted = [...seats].sort((a, b) => SEAT_ORDER.compare(savedSlotName(zone, a), savedSlotName(zone, b)))
  for (const seat of sorted) {
    const number = Number(savedSeatId(seat.seatNo, zone))
    const row = number >= 11 && number <= 20 ? far : near
    row.push(seat)
  }
  return [near, far]
}

function savedParkingStatus(seat, zone, floor) {
  if (!seat.active || !zone?.active || !floor?.active) return 'inactive'
  if (seat.occupancyStatus === 'EMPTY') return 'available'
  if (seat.occupancyStatus === 'OCCUPIED') return 'occupied'
  return 'unknown'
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

  // DB 조회/수정은 사진 인식 결과와 별도로 관리합니다.
  const [floorRequest, setFloorRequest] = useState(null)
  const [zoneRequests, setZoneRequests] = useState({})
  const [savedSeatRequests, setSavedSeatRequests] = useState({})
  const [seatLookup, setSeatLookup] = useState(null)
  const [seatLookupVersions, setSeatLookupVersions] = useState({})
  const [editor, setEditor] = useState(null)
  const [savingEditor, setSavingEditor] = useState(false)
  const [managementNotice, setManagementNotice] = useState(null)
  const zoneEditorRef = useRef(null)

  const dbFloor = floorRequest?.items?.find((floor) => floor.floorName === activeFloor)
  const floorId = dbFloor?.floorId
  const zoneRequest = zoneRequests[floorId]
  const dbZones = zoneRequest?.items ?? EMPTY_ZONES
  const currentSlot = selectedSlot?.floor === activeFloor ? selectedSlot : null
  const selectedZone = currentSlot && dbZones.find((zone) => zone.zoneName === currentSlot.zone)
  const selectedZoneId = selectedZone?.zoneId
  const selectedZoneName = selectedZone?.zoneName
  const selectedSeatId = currentSlot?.seatId
  const detectedSeatId = numericSeatId(String(currentSlot?.id ?? ''))
  const seatLookupVersion = seatLookupVersions[selectedZoneId]
  const seatLookupKey = selectedZoneId == null ? null : `${selectedZoneId}:${selectedSeatId == null ? `bay-${detectedSeatId}` : `seat-${selectedSeatId}`}`
  const foundSeatKey = seatLookup?.seat ? seatLookup.key : null
  const currentSeatLookup = seatLookup?.key === seatLookupKey ? seatLookup : null
  const selectedSeat = currentSeatLookup?.seat
  const zoneEditor = editor?.kind === 'zone' && editor.item ? editor : null
  const addingZone = editor?.kind === 'zone' && !editor.item
  const notice = managementNotice?.floorName === activeFloor ? managementNotice : null
  const selectedZoneNotice = notice?.zoneName && (!currentSlot || currentSlot.zone === notice.zoneName) ? notice : null

  const displayedFloors = Array.from(new Set([
    ...floors,
    ...(floorRequest?.items ?? []).map((floor) => floor.floorName).filter((name) => /^B[1-9]\d*$/.test(name)),
  ])).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))

  useEffect(() => {
    if (floorRequest?.items || floorRequest?.error) return

    let ignore = false
    function setResponse(response) {
      if (!ignore) setFloorRequest((previous) => previous === floorRequest ? response : previous)
    }
    getParkingFloors().then(
      (items) => setResponse({ items }),
      (error) => setResponse({ error: errorMessage(error) }),
    )
    return () => { ignore = true }
  }, [floorRequest])

  useEffect(() => {
    if (floorId == null || zoneRequest?.items || zoneRequest?.error) return

    let ignore = false
    function setResponse(response) {
      if (ignore) return
      setZoneRequests((previous) => previous[floorId] === zoneRequest ? { ...previous, [floorId]: response } : previous)
    }
    getParkingZones(floorId).then(
      (items) => setResponse({ items }),
      (error) => setResponse({ error: errorMessage(error) }),
    )
    return () => { ignore = true }
  }, [floorId, zoneRequest])

  useEffect(() => {
    const pending = dbZones.filter(({ zoneId }) => !savedSeatRequests[zoneId])
    if (pending.length === 0) return

    const controller = new AbortController()
    const { signal } = controller
    Promise.all(pending.map(async ({ zoneId }) => {
      try {
        return [zoneId, { items: await getParkingSeats(zoneId, signal) }]
      } catch (error) {
        return [zoneId, { error: errorMessage(error) }]
      }
    })).then((entries) => {
      if (!signal.aborted) {
        setSavedSeatRequests((previous) => {
          const loaded = entries.filter(([zoneId]) => !previous[zoneId])
          return loaded.length > 0 ? { ...previous, ...Object.fromEntries(loaded) } : previous
        })
      }
    })

    return () => controller.abort()
  }, [dbZones, savedSeatRequests])

  useEffect(() => {
    if (!seatLookupKey || foundSeatKey === seatLookupKey) return

    let ignore = false
    getParkingSeats(selectedZoneId).then(
      (items) => {
        if (ignore) return
        const seat = items.find((item) => selectedSeatId != null
          ? item.seatId === selectedSeatId
          : detectedSeatId != null && savedSeatId(item.seatNo, selectedZoneName) === detectedSeatId)
        setSeatLookup({ key: seatLookupKey, seat })
      },
      (error) => {
        if (!ignore) setSeatLookup({ key: seatLookupKey, error: errorMessage(error) })
      },
    )
    return () => { ignore = true }
  }, [seatLookupKey, foundSeatKey, selectedZoneId, selectedZoneName, selectedSeatId, detectedSeatId, seatLookupVersion])

  useEffect(() => {
    if (!zoneEditor) return
    zoneEditorRef.current?.querySelector('select')?.focus({ preventScroll: true })
    zoneEditorRef.current?.scrollIntoView({ block: 'nearest' })
  }, [zoneEditor])

  function selectFloor(floor) {
    if (savingEditor || floor === activeFloor) return
    setSelectedSlot(null)
    setEditor(null)
    setManagementNotice(null)
    setActiveFloor(floor)
  }

  // 층 추가 (B5까지)
  const handleAddFloor = () => {
    if (!floors.includes('B5')) {
      setFloors([...floors, 'B5'])
      selectFloor('B5')
    }
  }

  function storeFloor(floor) {
    setFloorRequest((previous) => previous?.items
      ? { items: [...previous.items.filter((item) => item.floorId !== floor.floorId), floor] }
      : {})
  }

  function storeZone(zone) {
    setZoneRequests((previous) => {
      const items = previous[zone.floorId]?.items
      return {
        ...previous,
        [zone.floorId]: items ? { items: [...items.filter((item) => item.zoneId !== zone.zoneId), zone] } : {},
      }
    })
  }

  function openFloorEditor() {
    setManagementNotice(null)
    setEditor({ kind: 'floor', item: dbFloor, floorName: activeFloor })
  }

  function openZoneEditor(item) {
    setManagementNotice(null)
    const zoneName = item?.zoneName
    if (item && currentSlot?.zone !== zoneName) setSelectedSlot(null)
    setEditor({ kind: 'zone', item, floorId, floorName: activeFloor, zoneName })
  }

  async function saveFloor({ item, floorName }, { floorOrder, floorType, description, active }) {
    if (!item) {
      if (floorRequest.items.some((floor) => floor.floorName === `B${floorOrder}`)) {
        throw new Error(`B${floorOrder} 층이 이미 등록되어 있습니다.`)
      }
      const floor = await createParkingFloor(floorOrder)
      storeFloor(floor)
      setActiveFloor((current) => current === floorName ? floor.floorName : current)
      return `${floor.floorName} 층을 등록했습니다.`
    }

    const current = floorRequest.items.find((floor) => floor.floorId === item.floorId)
    const changes = {}
    if (floorType !== current.floorType) changes.floorType = floorType
    if (description !== (current.description ?? '')) changes.description = description

    if (Object.keys(changes).length > 0) {
      storeFloor(await updateParkingFloor(item.floorId, changes))
    }
    if (active !== current.active) {
      storeFloor(await setParkingFloorActive(item.floorId, active))
    }
    return `${item.floorName} 층 정보를 저장했습니다.`
  }

  async function saveZone({ item, floorId }, { zoneName, description, active }) {
    if (!item) {
      const zone = await createParkingZone(floorId, zoneName)
      storeZone(zone)
      return `${zone.zoneName} 구역을 등록했습니다.`
    }

    const current = zoneRequests[floorId].items.find((zone) => zone.zoneId === item.zoneId)
    if (description !== (current.description ?? '')) {
      storeZone(await updateParkingZone(item.zoneId, { description }))
    }
    if (active !== current.active) {
      storeZone(await setParkingZoneActive(item.zoneId, active))
    }
    return `${item.zoneName} 구역 정보를 저장했습니다.`
  }

  async function saveEditor(values) {
    setSavingEditor(true)
    try {
      const isFloor = editor.kind === 'floor'
      const message = await (isFloor ? saveFloor(editor, values) : saveZone(editor, values))
      setManagementNotice({
        message,
        kind: editor.kind,
        floorName: isFloor && !editor.item ? `B${values.floorOrder}` : editor.floorName,
        zoneName: zoneEditor?.zoneName,
      })
      setEditor(null)
    } finally {
      setSavingEditor(false)
    }
  }

  function refreshSeatLookup(zoneId) {
    setSeatLookupVersions((previous) => ({ ...previous, [zoneId]: (previous[zoneId] ?? 0) + 1 }))
  }

  function handleSeatsSaved(floor, zone, seats) {
    if (!floorRequest?.items?.some((item) => item.floorId === floor.floorId)) storeFloor(floor)
    if (!zoneRequests[zone.floorId]?.items?.some((item) => item.zoneId === zone.zoneId)) storeZone(zone)
    setSavedSeatRequests((previous) => ({ ...previous, [zone.zoneId]: { items: seats } }))
    refreshSeatLookup(zone.zoneId)
  }

  function storeSavedSeat(seat) {
    setSeatLookup({ key: seatLookupKey, seat })
    setSavedSeatRequests((previous) => {
      const items = previous[seat.zoneId]?.items
      if (!items) return previous
      return { ...previous, [seat.zoneId]: { items: items.map((item) => item.seatId === seat.seatId ? seat : item) } }
    })
  }

  async function saveSelectedSeat({ seatType, active }) {
    setSavingEditor(true)
    let savedSeat = selectedSeat
    try {
      if (seatType !== savedSeat.seatType) {
        savedSeat = await updateParkingSeat(savedSeat.seatId, seatType)
        storeSavedSeat(savedSeat)
      }
      if (active !== savedSeat.active) {
        savedSeat = await setParkingSeatActive(savedSeat.seatId, active)
        storeSavedSeat(savedSeat)
      }
      return savedSeat
    } catch (error) {
      if (savedSeat !== selectedSeat) {
        throw new Error(`주차면 유형을 저장했습니다. 사용 상태를 저장하지 못했습니다. ${errorMessage(error)}`, { cause: error })
      }
      throw error
    } finally {
      setSavingEditor(false)
    }
  }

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
      const token = localStorage.getItem('token')
      if (!token) throw new Error('로그인이 필요합니다.')

      const response = await fetch(`${API_URL}/parkseat`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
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

  function selectSlot(zone, slotName, seatDetails) {
    if (savingEditor) return
    if (zoneEditor && zoneEditor.zoneName !== zone) setEditor(null)
    setSelectedSlot({
      floor: activeFloor,
      zone,
      fullId: `${activeFloor}-${slotName}`,
      ...seatDetails,
    })
  }

  function handleSlotClick(zone, bay) {
    selectSlot(zone, `${zone}${padZero(bay.id)}`, { id: bay.id, available: bay.available })
  }

  function handleSavedSeatClick(zone, seat) {
    selectSlot(zone, savedSlotName(zone, seat), { seatId: seat.seatId })
  }

  const zones = useMemo(() => [...new Set([...DEFAULT_ZONES, ...dbZones.map((zone) => zone.zoneName)])], [dbZones])
  const currentFloorResults = results[activeFloor] || EMPTY_RESULTS
  const currentFloorLoading = loading[activeFloor] || {}

  const savedCount = dbZones.reduce((total, zone) => total + (savedSeatRequests[zone.zoneId]?.items?.length ?? 0), 0)
  const detectedCount = Object.values(currentFloorResults).reduce((total, result) => total + (result.total_bays ?? 0), 0)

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
  }, [currentFloorResults, activeFloor, zones])

  // 현재 시각 포맷팅
  const now = new Date()
  const timeString = `${now.getFullYear()}.${padZero(now.getMonth() + 1)}.${padZero(now.getDate())} ${padZero(now.getHours())}:${padZero(now.getMinutes())}`

  return (
    <div className="page-body wook-floor-page">

      {/* 상단 층수 탭 및 실시간 시계 */}
      <div className="wook-top-bar">
        <div className="wook-floor-selector">
          <div className="floor-tabs">
            {displayedFloors.map(floor => (
              <button
                key={floor}
                type="button"
                className={`floor-tab ${activeFloor === floor ? 'is-active' : ''}`}
                disabled={savingEditor}
                onClick={() => selectFloor(floor)}
              >
                {floor}
              </button>
            ))}
          </div>
          {!displayedFloors.includes('B5') && (
            <button type="button" className="add-floor-btn" disabled={savingEditor} onClick={handleAddFloor}>+ B5 추가</button>
          )}
          {dbFloor && (
            <div className="wook-floor-type">
              <span>층 유형</span>
              <strong>{dbFloor.floorType === 'VIP_ONLY' ? 'VIP 전용' : '일반'}</strong>
            </div>
          )}
          <button type="button" className="btn btn--sm" disabled={!floorRequest?.items || Boolean(editor) || savingEditor} onClick={openFloorEditor}>
            {dbFloor ? '층 수정' : '층 등록'}
          </button>
        </div>
        <div className="wook-status-time">
          <i className="wook-status-dot" /> 실시간 - {timeString}
        </div>
      </div>

      {floorRequest?.error && (
        <div className="wook-management-actions">
          <p className="wook-management-message" role="alert">층 목록을 불러오지 못했습니다. {floorRequest.error}</p>
          <button type="button" className="btn btn--sm" onClick={() => setFloorRequest(null)}>다시 조회</button>
        </div>
      )}
      {zoneRequest?.error && (
        <div className="wook-management-actions">
          <p className="wook-management-message" role="alert">구역 목록을 불러오지 못했습니다. {zoneRequest.error}</p>
          <button type="button" className="btn btn--sm" onClick={() => setZoneRequests((previous) => ({ ...previous, [floorId]: undefined }))}>
            다시 조회
          </button>
        </div>
      )}
      {notice?.kind === 'floor' && <p className="wook-management-message" role="status">{notice.message}</p>}
      {editor?.kind === 'floor' && (
        <WookParkingEditor
          kind="floor"
          item={editor.item}
          floorOrder={Number(editor.floorName.slice(1)) || 1}
          onSave={saveEditor}
          onCancel={() => setEditor(null)}
        />
      )}

      {/* 타이틀 및 요약 정보 */}
      <div className="wook-floor-header">
        <div>
          <h1 className="wook-floor-title">주차면 등록 (지하 {activeFloor.replace('B', '')}층)</h1>
          <p className="wook-floor-subtitle">
            저장 {savedCount}면 · 사진 인식 {detectedCount}면
          </p>
        </div>
        <div className="wook-legend">
          <span className="wook-legend-item"><i className="wook-legend-dot wook-legend-dot--available" />빈자리</span>
          <span className="wook-legend-item"><i className="wook-legend-dot wook-legend-dot--occupied" />주차 중</span>
          <span className="wook-legend-item"><i className="wook-legend-dot parking-slot--unknown" />점유 미확인</span>
          <span className="wook-legend-item"><i className="wook-legend-dot parking-slot--inactive" />사용 금지</span>
        </div>
      </div>

      {/* 주차장 평면도 (A~D 구역) */}
      <div className="wook-floor-board">
        <div className="wook-zone-grid">
          {zones.map((zone) => {
            const isLoading = currentFloorLoading[zone]
            const result = currentFloorResults[zone]
            const hasValidBays = result && result.total_bays > 0
            const dbZone = dbZones.find((item) => item.zoneName === zone)
            const savedRequest = savedSeatRequests[dbZone?.zoneId]
            const rows = (hasValidBays
              ? [result.left ?? [], result.right ?? []]
              : savedParkingRows(zone, savedRequest?.items ?? [])
            ).filter((row) => row.length > 0)
            const uploadClass = rows.length > 0 ? 'wook-zone-photo' : 'wook-upload-placeholder'

            return (
              <div key={zone} className="wook-zone-section">
                <div className="wook-zone-heading">
                  <div className="wook-zone-label">ZONE {zone}</div>
                  {dbZone && (
                    <button
                      type="button"
                      className="btn btn--sm"
                      disabled={Boolean(editor) || savingEditor}
                      onClick={() => openZoneEditor(dbZone)}
                    >
                      구역 수정
                    </button>
                  )}
                </div>

                {rows.length > 0 && (
                  <div className="parking-map-wrapper">
                    {rows.map((row, index) => (
                      <div key={index}>
                        {index > 0 && <div className="parking-aisle" />}
                        <div className="parking-row">
                          {row.map((bay) => {
                            const slotName = hasValidBays ? `${zone}${padZero(bay.id)}` : savedSlotName(zone, bay)
                            const status = hasValidBays
                              ? (bay.available ? 'available' : 'occupied')
                              : savedParkingStatus(bay, dbZone, dbFloor)
                            return (
                              <button
                                key={hasValidBays ? bay.id : bay.seatId}
                                type="button"
                                aria-pressed={currentSlot?.fullId === `${activeFloor}-${slotName}`}
                                disabled={savingEditor}
                                onClick={() => hasValidBays ? handleSlotClick(zone, bay) : handleSavedSeatClick(zone, bay)}
                                className={`parking-slot parking-slot--${status}`}
                              >
                                {slotName}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {isLoading ? (
                  <div className={uploadClass} role="status">변환 중…</div>
                ) : !hasValidBays && (
                  <div className={uploadClass}>
                    {rows.length === 0 && (
                      <span className="wook-empty-text">
                        {dbZone && !savedRequest ? '저장된 주차면을 불러오는 중…' : '사진을 등록해주세요'}
                      </span>
                    )}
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
                {savedRequest?.error && (
                  <div className="wook-management-actions">
                    <p className="wook-management-message" role="alert">저장된 주차면 조회에 실패했습니다. {savedRequest.error}</p>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => setSavedSeatRequests((previous) => ({ ...previous, [dbZone.zoneId]: null }))}
                    >
                      다시 조회
                    </button>
                  </div>
                )}
                <WookSeatManager
                  key={activeFloor}
                  floorName={activeFloor}
                  zoneName={zone}
                  result={result}
                  saveDisabled={isLoading || Boolean(editor) || savingEditor}
                  selectionDisabled={savingEditor}
                  onSelectSeat={(seat) => handleSavedSeatClick(zone, seat)}
                  onSeatsSaved={handleSeatsSaved}
                />
              </div>
            )
          })}
          {dbFloor && (
            <div className="wook-zone-add" hidden>
              {addingZone ? (
                <WookParkingEditor kind="zone" onSave={saveEditor} onCancel={() => setEditor(null)} />
              ) : (
                <div className="wook-upload-placeholder">
                  <button
                    type="button"
                    className="btn btn--dark"
                    disabled={!zoneRequest?.items || Boolean(editor) || savingEditor}
                    onClick={() => openZoneEditor()}
                  >
                    + 구역 추가
                  </button>
                </div>
              )}
              {notice?.kind === 'zone' && !notice.zoneName && (
                <p className="wook-management-message" role="status">{notice.message}</p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 하단 상세 정보 & 전체 로그 */}
      <div className="wook-bottom-section">
        {/* 선택 주차면 정보창 */}
        <div className="wook-info-panel">
          <div className="wook-info-label">선택 주차면</div>
          {currentSlot && (
            <>
              <div className="wook-info-value">{currentSlot.fullId}</div>
              {currentSlot.available != null && (
                <div className={`wook-info-status ${currentSlot.available ? 'wook-status--available' : 'wook-status--occupied'}`}>
                  사진 인식 결과 {currentSlot.available ? '빈자리' : '점유'}
                </div>
              )}
              {selectedSeat ? (
                <WookSeatDetails key={seatLookupKey} seat={selectedSeat} onSave={saveSelectedSeat} canEdit={!editor} />
              ) : (
                <div className="wook-seat-details-message">
                  {currentSeatLookup?.error ? (
                    <div className="wook-management-actions">
                      <p className="wook-management-message" role="alert">{currentSeatLookup.error}</p>
                      <button type="button" className="btn btn--sm" onClick={() => refreshSeatLookup(selectedZoneId)}>다시 조회</button>
                    </div>
                  ) : (seatLookupKey && !currentSeatLookup) || (dbFloor && !zoneRequest?.items && !zoneRequest?.error) ? (
                    <p className="wook-management-message" role="status">주차면 정보를 불러오는 중…</p>
                  ) : (
                    <p className="wook-management-message">주차면 저장 후 유형과 사용 상태를 설정할 수 있습니다.</p>
                  )}
                </div>
              )}
            </>
          )}
          {!currentSlot && !zoneEditor && !selectedZoneNotice && (
            <div className="wook-seat-hint">도식도에서 주차면을 클릭해주세요.</div>
          )}
          {(zoneEditor || selectedZone || selectedZoneNotice) && (
            <div className="wook-selected-zone" ref={zoneEditorRef}>
              {zoneEditor ? (
                <WookParkingEditor
                  kind="zone"
                  item={zoneEditor.item}
                  onSave={saveEditor}
                  onCancel={() => setEditor(null)}
                />
              ) : selectedZone && (
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={Boolean(editor) || savingEditor}
                  onClick={() => openZoneEditor(selectedZone)}
                >
                  구역 수정
                </button>
              )}
              {selectedZoneNotice && <p className="wook-management-message" role="status">{selectedZoneNotice.message}</p>}
            </div>
          )}
        </div>

        {/* 현재 층 주차면 로그 테이블 */}
        <div className="wook-log-panel">
          <div className="wook-info-label wook-log-title">{activeFloor} 사진 인식 내역</div>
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
                    <td className={`wook-log-status ${log.available ? 'wook-status--available' : 'wook-status--occupied'}`}>
                      {log.available ? '빈자리' : '점유'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="wook-log-empty">
              사진 인식 내역이 없습니다.
            </div>
          )}
        </div>
      </div>

    </div>
  )
}
