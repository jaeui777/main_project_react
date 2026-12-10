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
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .wook-floor-type {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.8rem;
    color: #5c564e;
  }

  .wook-floor-type strong {
    color: #1f1d1a;
  }

  .floor-tabs {
    display: inline-flex;
    flex-wrap: wrap;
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

  .wook-zone-add:not([hidden]) {
    display: grid;
    align-content: start;
    gap: 0.5rem;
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
    padding: 0;
    border: 0;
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

  .parking-slot[aria-pressed='true'] {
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

  .parking-slot--unknown {
    background: #eee9e0;
    border: 1px dashed #a59d90;
    color: #514a40;
  }

  .parking-slot--inactive {
    background: #d5d5d5;
    color: #514a40;
  }

  .wook-zone-photo {
    margin-top: 0.6rem;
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

  .wook-seat-details {
    display: grid;
    justify-items: start;
    gap: 0.5rem;
    margin-top: 0.75rem;
  }

  .wook-seat-details form {
    width: 100%;
  }

  .wook-seat-details form .wook-management-actions {
    margin-top: 0.5rem;
  }

  .wook-seat-details-message {
    margin-top: 0.75rem;
  }

  .wook-selected-zone {
    display: grid;
    justify-items: start;
    gap: 0.5rem;
    margin-top: 1rem;
  }

  .wook-selected-zone .wook-parking-editor {
    width: 100%;
    padding: 0.75rem 0 0;
    border: 0;
    border-top: 1px solid var(--line);
    border-radius: 0;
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

  .wook-floor-page .wook-management-actions,
  .wook-floor-page .wook-zone-heading {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .wook-floor-page .wook-zone-heading {
    justify-content: space-between;
    min-height: 28px;
    margin-bottom: 0.5rem;
  }

  .wook-floor-page .wook-zone-heading .wook-zone-label {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .wook-floor-page .wook-management-message {
    margin: 0;
    color: var(--muted, #7d766d);
    font-size: 0.8rem;
  }

  .wook-floor-page .wook-management-message[role='alert'] {
    color: var(--red, #ad4c39);
  }

  .wook-floor-page .wook-seat-management {
    display: grid;
    gap: 0.5rem;
    margin-top: 0.65rem;
  }

  .wook-floor-page .wook-saved-seat-list {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    list-style: none;
    padding: 0;
    margin: 0;
    font-size: 0.8rem;
  }

`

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
    <>
      <style>{styles}</style>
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
            <span className="wook-legend-item"><i className="wook-legend-dot" style={{ backgroundColor: '#46885b' }} />빈자리</span>
            <span className="wook-legend-item"><i className="wook-legend-dot" style={{ backgroundColor: '#d6cfc8' }} />주차 중</span>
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
                  <div className="wook-info-status" style={{ color: currentSlot.available ? '#46885b' : '#7d766d' }}>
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
              <div style={{ color: '#a8a29a', marginTop: '1rem' }}>도식도에서 주차면을 클릭해주세요.</div>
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
            <div className="wook-info-label" style={{ marginBottom: '1rem' }}>{activeFloor} 사진 인식 내역</div>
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
                사진 인식 내역이 없습니다.
              </div>
            )}
          </div>
        </div>

      </div>
    </>
  )
}
