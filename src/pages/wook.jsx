import { useMemo, useRef, useState } from 'react'
import { errorMessage } from '../api/client.js'
import {
  setParkingFloorActive,
  setParkingSeatActive,
  setParkingZoneActive,
  updateParkingFloor,
  updateParkingSeat,
  updateParkingZone,
} from '../api/wookParkingApi.js'
import {
  createManagedZone,
  createParkingRequestId,
  describeWookParkingError,
  emitParkingFloorsChanged,
  emitParkingOccupancyChanged,
} from '../api/wookParkingManagementApi.js'
import { useNotifications } from '../components/notification/notificationContext.js'
import WookForceExitDialog from '../components/parking/WookForceExitDialog.jsx'
import WookParkingFloorCreateDialog from '../components/parking/WookParkingFloorCreateDialog.jsx'
import WookSeatPhotoReplacePanel from '../components/parking/WookSeatPhotoReplacePanel.jsx'
import WookSeatGeometry from '../components/parking/WookSeatGeometry.jsx'
import { buildSavedSeatMapGeometry } from '../utils/seatGeometry.js'
import { formatPhotoConfidence } from '../utils/photoAnalysisPresentation.js'
import { savedSeatId } from '../data/wookSeatNumbers.js'
import useWookParkingManagement, { formatSeoulDateTime } from '../hooks/useWookParkingManagement.js'
import WookParkingEditor from './WookParkingEditor.jsx'
import WookSeatDetails from './WookSeatDetails.jsx'
import './wook.css'

const padZero = (num) => String(num).padStart(2, '0')
const SEAT_ORDER = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

function savedSlotName(zoneName, seat) {
  const number = savedSeatId(seat.seatNo, zoneName)
  return number == null ? seat.seatNo : `${zoneName}${padZero(number)}`
}

function savedParkingRows(zoneName, seats) {
  const near = []
  const far = []
  const sorted = [...(seats ?? [])].sort((a, b) => SEAT_ORDER.compare(savedSlotName(zoneName, a), savedSlotName(zoneName, b)))
  for (const seat of sorted) {
    const number = Number(savedSeatId(seat.seatNo, zoneName))
    const row = number >= 11 && number <= 20 ? far : near
    row.push(seat)
  }
  return [near, far].filter((row) => row.length > 0)
}

function savedParkingStatus(seat, zone, floor) {
  if (!seat.active || !zone?.active || !floor?.active) return 'inactive'
  if (seat.occupancyStatus === 'EMPTY') return 'available'
  if (seat.occupancyStatus === 'OCCUPIED') return 'occupied'
  return 'unknown'
}

const OCCUPANCY_LABEL = {
  available: '빈자리',
  occupied: '주차 중',
  unknown: '점유 미확인',
  inactive: '사용 금지',
}

export default function WookPage() {
  const notificationCtx = useNotifications()
  const {
    floorsState,
    selectedFloorId,
    activeFloor,
    zonesState,
    activeZones,
    layoutsByZoneId,
    lastSyncedAt,
    selectFloorById,
    fetchFloors,
    fetchZonesForFloor,
    fetchZoneLayout,
    beginMutation,
    endMutation,
  } = useWookParkingManagement()

  const [selectedTarget, setSelectedTarget] = useState(null) // { floorId, zoneId, seatId }
  const [floorCreateOpen, setFloorCreateOpen] = useState(false)
  const [forceExitOpen, setForceExitOpen] = useState(false)
  const [editor, setEditor] = useState(null) // { kind: 'floor' | 'zone', item, floorId }
  const [savingEditor, setSavingEditor] = useState(false)
  const [pageNotice, setPageNotice] = useState('')
  const zoneEditorRef = useRef(null)

  const currentSelection = selectedTarget && selectedTarget.floorId === selectedFloorId ? selectedTarget : null
  const selectedZone = currentSelection
    ? activeZones.find((zone) => Number(zone.zoneId) === Number(currentSelection.zoneId)) ?? null
    : null
  const selectedLayout = selectedZone ? layoutsByZoneId[String(selectedZone.zoneId)] : null
  const selectedSeat = currentSelection && selectedLayout?.seats
    ? selectedLayout.seats.find((seat) => Number(seat.seatId) === Number(currentSelection.seatId)) ?? null
    : null

  const zoneEditor = editor?.kind === 'zone' && editor.item ? editor : null
  const addingZone = editor?.kind === 'zone' && !editor.item

  const summary = useMemo(() => {
    let total = 0
    let occupied = 0
    for (const zone of activeZones) {
      const seats = layoutsByZoneId[String(zone.zoneId)]?.seats ?? []
      total += seats.length
      occupied += seats.filter((seat) => seat.occupancyStatus === 'OCCUPIED').length
    }
    return { total, occupied }
  }, [activeZones, layoutsByZoneId])

  const openRecords = useMemo(() => {
    const list = []
    for (const zone of activeZones) {
      const seats = layoutsByZoneId[String(zone.zoneId)]?.seats ?? []
      for (const seat of seats) {
        if (seat.openRecordSummary) {
          list.push({
            zoneId: zone.zoneId,
            zoneName: zone.zoneName,
            seat,
            record: seat.openRecordSummary,
          })
        }
      }
    }
    return list
  }, [activeZones, layoutsByZoneId])

  function handleSelectFloor(floorId) {
    if (savingEditor || Number(floorId) === Number(selectedFloorId)) return
    setSelectedTarget(null)
    setEditor(null)
    setForceExitOpen(false)
    setPageNotice('')
    selectFloorById(floorId)
  }

  async function handleFloorCreated(createdFloor) {
    setFloorCreateOpen(false)
    setSelectedTarget(null)
    setEditor(null)
    setPageNotice(`${createdFloor.floorName} 층을 등록했습니다. 구역을 추가한 뒤 사진 등록을 진행하세요.`)
    await fetchFloors({ preferredFloorId: createdFloor.floorId })
  }

  async function saveEditor(values) {
    setSavingEditor(true)
    beginMutation()
    try {
      if (editor.kind === 'floor' && editor.item) {
        const changes = {}
        if (values.floorType !== editor.item.floorType) changes.floorType = values.floorType
        if (values.description !== (editor.item.description ?? '')) changes.description = values.description
        if (Object.keys(changes).length > 0) {
          await updateParkingFloor(editor.item.floorId, changes)
        }
        if (values.active !== editor.item.active) {
          await setParkingFloorActive(editor.item.floorId, values.active)
        }
        emitParkingFloorsChanged()
        await fetchFloors({ preferredFloorId: editor.item.floorId })
        setPageNotice(`${editor.item.floorName} 층 정보를 저장했습니다.`)
      } else if (editor.kind === 'zone' && !editor.item) {
        const createdZone = await createManagedZone(activeFloor.floorId, {
          requestId: createParkingRequestId(),
          zoneName: values.zoneName,
          description: values.description ?? '',
        })
        await fetchZonesForFloor(activeFloor.floorId)
        setPageNotice(`${createdZone.zoneName} 구역을 등록했습니다.`)
      } else if (editor.kind === 'zone' && editor.item) {
        if (values.description !== (editor.item.description ?? '')) {
          await updateParkingZone(editor.item.zoneId, { description: values.description })
        }
        if (values.active !== editor.item.active) {
          await setParkingZoneActive(editor.item.zoneId, values.active)
        }
        emitParkingOccupancyChanged({ zoneId: editor.item.zoneId })
        await fetchZonesForFloor(activeFloor.floorId)
        setPageNotice(`${editor.item.zoneName} 구역 정보를 저장했습니다.`)
      }
      setEditor(null)
    } catch (failure) {
      throw new Error(
        failure?.isAxiosError ? errorMessage(failure) : describeWookParkingError(failure),
        { cause: failure },
      )
    } finally {
      endMutation()
      setSavingEditor(false)
    }
  }

  async function saveSelectedSeat({ seatType, active }) {
    if (!selectedSeat) return null
    setSavingEditor(true)
    beginMutation()
    let updated = selectedSeat
    try {
      if (seatType !== updated.seatType) {
        updated = await updateParkingSeat(updated.seatId, seatType)
      }
      if (active !== updated.active) {
        updated = await setParkingSeatActive(updated.seatId, active)
      }
      emitParkingOccupancyChanged({ zoneId: selectedZone.zoneId, seatId: updated.seatId })
      await fetchZoneLayout(selectedZone.zoneId)
      return updated
    } catch (error) {
      throw new Error(error?.isAxiosError ? errorMessage(error) : describeWookParkingError(error), { cause: error })
    } finally {
      endMutation()
      setSavingEditor(false)
    }
  }

  async function handleForceExitSuccess(result) {
    setForceExitOpen(false)
    setPageNotice(
      `강제 출차 완료 (recordId ${result.recordId} · 출차 시각: ${formatSeoulDateTime(result.exitTime)})`,
    )
    if (selectedZone) {
      await fetchZoneLayout(selectedZone.zoneId)
    }
  }

  const sseLabel = notificationCtx?.connected === true
    ? '실시간 연결됨'
    : notificationCtx?.connected === false
      ? '실시간 연결 끊김'
      : '실시간 연결 확인 중'

  return (
    <div className="page-body wook-floor-page">
      {/* 상단 층 선택 탭 + 항상 표시되는 층 추가 버튼 + 실제 연결·조회 시각 */}
      <div className="wook-top-bar">
        <div className="wook-floor-selector">
          <div className="floor-tabs" role="tablist" aria-label="주차장 층 선택">
            {floorsState.items.map((floor) => (
              <button
                key={floor.floorId}
                type="button"
                role="tab"
                aria-selected={Number(selectedFloorId) === Number(floor.floorId)}
                className={`floor-tab ${Number(selectedFloorId) === Number(floor.floorId) ? 'is-active' : ''}`}
                disabled={savingEditor}
                onClick={() => handleSelectFloor(floor.floorId)}
              >
                {floor.floorName}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="add-floor-btn"
            disabled={savingEditor}
            onClick={() => setFloorCreateOpen(true)}
          >
            + 층 추가
          </button>
          {activeFloor && (
            <>
              <div className="wook-floor-type">
                <span>층 유형</span>
                <strong>{activeFloor.floorType === 'VIP_ONLY' ? 'VIP 전용' : '일반'}</strong>
              </div>
              <button
                type="button"
                className="btn btn--sm"
                disabled={Boolean(editor) || savingEditor}
                onClick={() => setEditor({ kind: 'floor', item: activeFloor, floorId: activeFloor.floorId })}
              >
                층 수정
              </button>
            </>
          )}
        </div>

        <div className="wook-status-time">
          <i className={`wook-status-dot${notificationCtx?.connected === false ? ' is-offline' : ''}`} />
          <span>{sseLabel}</span>
          <span>· 마지막 조회 {lastSyncedAt ? formatSeoulDateTime(lastSyncedAt) : '조회 전'}</span>
          <button
            type="button"
            className="btn btn--sm"
            disabled={savingEditor}
            onClick={() => {
              void fetchFloors({ preferredFloorId: selectedFloorId })
              if (selectedFloorId != null) void fetchZonesForFloor(selectedFloorId)
            }}
          >
            새로고침
          </button>
        </div>
      </div>

      {floorsState.error && (
        <div className="wook-management-actions">
          <p className="wook-management-message" role="alert">층 목록을 불러오지 못했습니다. {floorsState.error}</p>
          <button type="button" className="btn btn--sm" onClick={() => void fetchFloors()}>다시 조회</button>
        </div>
      )}

      {zonesState.error && zonesState.floorId === selectedFloorId && (
        <div className="wook-management-actions">
          <p className="wook-management-message" role="alert">구역 목록을 불러오지 못했습니다. {zonesState.error}</p>
          <button type="button" className="btn btn--sm" onClick={() => void fetchZonesForFloor(selectedFloorId)}>
            다시 조회
          </button>
        </div>
      )}

      {pageNotice && <p className="wook-management-message" role="status">{pageNotice}</p>}

      {editor?.kind === 'floor' && (
        <WookParkingEditor
          kind="floor"
          item={editor.item}
          onSave={saveEditor}
          onCancel={() => setEditor(null)}
        />
      )}

      <h1 className="visually-hidden">주차장·구역·면 관리 ({activeFloor?.floorName ?? '층 미선택'})</h1>

      <div className="wook-floor-header">
        <p className="wook-floor-summary">
          {activeFloor ? `${activeFloor.floorName} · ` : ''}
          구역 {activeZones.length}개 · DB 주차면 {summary.total}면 · 현재 점유 {summary.occupied}면
        </p>
        <div className="wook-legend">
          <span className="wook-legend-item"><i className="wook-legend-dot wook-legend-dot--available" />빈자리</span>
          <span className="wook-legend-item"><i className="wook-legend-dot wook-legend-dot--occupied" />주차 중</span>
          <span className="wook-legend-item"><i className="wook-legend-dot parking-slot--unknown" />점유 미확인</span>
          <span className="wook-legend-item"><i className="wook-legend-dot parking-slot--inactive" />사용 금지</span>
        </div>
      </div>

      {/* 주차장 구역·면 DB 현재 배치 보드 */}
      <div className="wook-floor-board">
        {floorsState.status === 'loading' && floorsState.items.length === 0 ? (
          <p className="wook-management-message" role="status">층 목록을 불러오는 중…</p>
        ) : !activeFloor ? (
          <p className="wook-management-message">등록된 층이 없습니다. 상단의 ‘+ 층 추가’ 버튼으로 층을 등록하세요.</p>
        ) : (
          <div className="wook-zone-grid">
            {zonesState.floorId !== selectedFloorId && zonesState.status !== 'error' && (
              <div className="wook-zone-section">
                <div className="wook-upload-placeholder" role="status">
                  <span className="wook-empty-text">구역 목록을 불러오는 중…</span>
                </div>
              </div>
            )}

            {activeZones.length === 0 && zonesState.floorId === selectedFloorId && zonesState.status === 'loaded' && (
              <div className="wook-zone-section">
                <div className="wook-upload-placeholder">
                  <span className="wook-empty-text">
                    {activeFloor.floorName} 층에 등록된 구역과 주차면이 없습니다. 구역을 추가한 뒤 사진을 등록해 주세요.
                  </span>
                </div>
              </div>
            )}

            {activeZones.map((zone) => {
              const layout = layoutsByZoneId[String(zone.zoneId)]
              const seats = layout?.seats ?? []
              const rows = savedParkingRows(zone.zoneName, seats)
              const geometry = buildSavedSeatMapGeometry(layout)

              return (
                <div key={zone.zoneId} className="wook-zone-section">
                  <div className="wook-zone-heading">
                    <div className="wook-zone-label">
                      ZONE {zone.zoneName}
                      {layout?.status === 'loaded' && ` · DB 현재 배치 (rev ${layout.revision})`}
                      {!zone.active && ' · 비활성'}
                    </div>
                    <button
                      type="button"
                      className="btn btn--sm"
                      disabled={Boolean(editor) || savingEditor}
                      onClick={() => setEditor({ kind: 'zone', item: zone, floorId: activeFloor.floorId })}
                    >
                      구역 수정
                    </button>
                  </div>

                  {layout?.status === 'loading' && seats.length === 0 && (
                    <div className="wook-upload-placeholder" role="status">DB 주차면 배치를 불러오는 중…</div>
                  )}

                  {layout?.status === 'error' && (
                    <div className="wook-management-actions">
                      <p className="wook-management-message" role="alert">배치 조회 실패: {layout.error}</p>
                      <button type="button" className="btn btn--sm" onClick={() => void fetchZoneLayout(zone.zoneId)}>
                        다시 조회
                      </button>
                    </div>
                  )}

                  {geometry ? (
                    <WookSeatGeometry
                      geometry={geometry}
                      label={`ZONE ${zone.zoneName} DB 현재 배치`}
                      getSeatLabel={(seat) => savedSlotName(zone.zoneName, seat)}
                      getSeatStatus={(seat) => savedParkingStatus(seat, zone, activeFloor)}
                      getSeatTitle={(seat) => `${seat.seatNo} (seatId: ${seat.seatId}) · ${OCCUPANCY_LABEL[savedParkingStatus(seat, zone, activeFloor)]} · 검출 신뢰도 ${formatPhotoConfidence(seat.confidence)}${seat.openRecordSummary ? ` · ${seat.openRecordSummary.plateNumber}` : ''}`}
                      isSeatSelected={(seat) => Boolean(currentSelection
                        && Number(currentSelection.zoneId) === Number(zone.zoneId)
                        && Number(currentSelection.seatId) === Number(seat.seatId))}
                      disabled={savingEditor}
                      onSeatSelect={(seat) => setSelectedTarget({
                        floorId: activeFloor.floorId,
                        zoneId: zone.zoneId,
                        seatId: seat.seatId,
                      })}
                    />
                  ) : rows.length > 0 ? (
                    <div className="parking-map-wrapper" aria-label={`ZONE ${zone.zoneName} DB 현재 배치`}>
                      {rows.map((row, index) => (
                        <div key={index}>
                          {index > 0 && <div className="parking-aisle" />}
                          <div className="parking-row">
                            {row.map((seat) => {
                              const slotName = savedSlotName(zone.zoneName, seat)
                              const status = savedParkingStatus(seat, zone, activeFloor)
                              const isPressed = currentSelection
                                && Number(currentSelection.zoneId) === Number(zone.zoneId)
                                && Number(currentSelection.seatId) === Number(seat.seatId)
                              return (
                                <button
                                  key={seat.seatId}
                                  type="button"
                                  aria-pressed={Boolean(isPressed)}
                                  disabled={savingEditor}
                                  title={`${seat.seatNo} (seatId: ${seat.seatId}) · ${OCCUPANCY_LABEL[status]}${seat.openRecordSummary ? ` · ${seat.openRecordSummary.plateNumber}` : ''}`}
                                  onClick={() => setSelectedTarget({
                                    floorId: activeFloor.floorId,
                                    zoneId: zone.zoneId,
                                    seatId: seat.seatId,
                                  })}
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
                  ) : layout?.status === 'loaded' && (
                    <div className="wook-upload-placeholder">
                      <span className="wook-empty-text">아직 저장된 주차면이 없습니다. 아래에서 사진을 분석하고 ‘분석 결과 저장’을 눌러 등록하세요.</span>
                    </div>
                  )}

                  {/* 이미 저장된 주차면이 있어도 항상 사진 변경/재분석 패널 제공 */}
                  <WookSeatPhotoReplacePanel
                    key={`${activeFloor.floorId}-${zone.zoneId}`}
                    floorId={activeFloor.floorId}
                    zone={zone}
                    layout={layout}
                    disabled={Boolean(editor) || savingEditor || layout?.status !== 'loaded'}
                    onBeginMutation={beginMutation}
                    onEndMutation={endMutation}
                    onReplaced={async (zoneId) => {
                      await fetchZoneLayout(zoneId)
                    }}
                    onRefreshLayout={fetchZoneLayout}
                  />
                </div>
              )
            })}

            {/* 새 층에서도 구역 추가 → 사진 등록으로 바로 이어질 수 있도록 표시 */}
            <div className="wook-zone-add">
              {addingZone ? (
                <WookParkingEditor kind="zone" onSave={saveEditor} onCancel={() => setEditor(null)} />
              ) : (
                <div className="wook-upload-placeholder">
                  <button
                    type="button"
                    className="btn btn--dark"
                    disabled={zonesState.status === 'loading' || Boolean(editor) || savingEditor}
                    onClick={() => setEditor({ kind: 'zone', item: null, floorId: activeFloor.floorId })}
                  >
                    + 구역 추가
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 하단 선택 주차면 상세(설정 + 관리자 강제 출차) & 현재 층 미출차 현황 */}
      <div className="wook-bottom-section">
        <div className="wook-info-panel">
          <div className="wook-info-label">선택 주차면</div>
          {selectedSeat && selectedZone && activeFloor ? (
            <>
              <div className="wook-info-value">
                {activeFloor.floorName}-{savedSlotName(selectedZone.zoneName, selectedSeat)}
              </div>
              <p className="wook-management-message">
                DB 상태: <strong>{OCCUPANCY_LABEL[savedParkingStatus(selectedSeat, selectedZone, activeFloor)]}</strong>
                {' · '}seatId {selectedSeat.seatId}
              </p>

              {selectedSeat.openRecordSummary && (
                <div className="wook-open-record-box">
                  <p className="wook-management-message">
                    미출차 차량: <strong>{selectedSeat.openRecordSummary.plateNumber ?? '-'}</strong>
                  </p>
                  <p className="wook-management-message">
                    기록 ID: {selectedSeat.openRecordSummary.recordId} · 입차: {formatSeoulDateTime(selectedSeat.openRecordSummary.entryTime)}
                  </p>
                  <button
                    type="button"
                    className="btn btn--sm wpm-btn-danger"
                    disabled={savingEditor}
                    onClick={() => setForceExitOpen(true)}
                  >
                    주차 강제 취소(출차 처리)
                  </button>
                </div>
              )}

              <WookSeatDetails
                key={`${selectedZone.zoneId}-${selectedSeat.seatId}`}
                seat={selectedSeat}
                onSave={saveSelectedSeat}
                canEdit={!editor && !savingEditor}
              />
            </>
          ) : (
            <div className="wook-seat-hint">도식도에서 DB 주차면을 클릭하면 상세 설정과 강제 출차를 진행할 수 있습니다.</div>
          )}

          {zoneEditor && (
            <div className="wook-selected-zone" ref={zoneEditorRef}>
              <WookParkingEditor
                kind="zone"
                item={zoneEditor.item}
                onSave={saveEditor}
                onCancel={() => setEditor(null)}
              />
            </div>
          )}
        </div>

        <div className="wook-log-panel">
          <div className="wook-info-label wook-log-title">
            {activeFloor ? `${activeFloor.floorName} 현재 미출차 주차면` : '현재 미출차 주차면'}
          </div>
          {openRecords.length > 0 ? (
            <table className="wook-log-table">
              <thead>
                <tr>
                  <th>구역</th>
                  <th>주차면</th>
                  <th>차량번호</th>
                  <th>입차 시각</th>
                </tr>
              </thead>
              <tbody>
                {openRecords.map(({ zoneId, zoneName, seat, record }) => (
                  <tr
                    key={`${zoneId}-${seat.seatId}-${record.recordId}`}
                    onClick={() => setSelectedTarget({
                      floorId: activeFloor.floorId,
                      zoneId,
                      seatId: seat.seatId,
                    })}
                    style={{ cursor: 'pointer' }}
                  >
                    <td>ZONE {zoneName}</td>
                    <td><strong>{seat.seatNo}</strong></td>
                    <td>{record.plateNumber ?? '-'}</td>
                    <td>{formatSeoulDateTime(record.entryTime)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="wook-log-empty">현재 층에 확인된 미출차 주차 기록이 없습니다.</div>
          )}
        </div>
      </div>

      {floorCreateOpen && (
        <WookParkingFloorCreateDialog
          existingFloors={floorsState.items}
          onCreated={handleFloorCreated}
          onClose={() => setFloorCreateOpen(false)}
          onBeginMutation={beginMutation}
          onEndMutation={endMutation}
        />
      )}

      {forceExitOpen && selectedSeat && selectedZone && activeFloor && (
        <WookForceExitDialog
          floorName={activeFloor.floorName}
          zoneName={selectedZone.zoneName}
          seat={selectedSeat}
          onClose={() => setForceExitOpen(false)}
          onSuccess={handleForceExitSuccess}
          onConflictRefresh={fetchZoneLayout}
          onBeginMutation={beginMutation}
          onEndMutation={endMutation}
        />
      )}
    </div>
  )
}
