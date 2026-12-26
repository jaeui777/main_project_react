import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import useParkingDbSync from '../hooks/useParkingDbSync.js'
import { errorMessage } from '../api/client.js'
import {
  WOOK_EXIT_INITIAL_MISMATCH_MESSAGE,
  formatWookExitMetricItems,
} from '../api/wookExitApi.js'
import {
  getParkingSeats,
  getParkingZones,
  notifyParkingOccupancyChanged,
} from '../api/wookParkingApi.js'
import useCurrentAdmin from '../hooks/useCurrentAdmin.js'
import useOccupancyFloors from '../hooks/useOccupancyFloors.js'
import {
  buildWookExitSeatStates,
  buildWookExitTrackedVehicles,
  canUndoWookExitLog,
  deriveWookExitStatus,
  formatExitTimeMs,
  wookExitStore,
} from '../stores/wookExitStore.js'
import WookExitVideoPlayer from './WookExitVideoPlayer.jsx'
import './WookExitPage.css'

const formatFileSize = (bytes) => (
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
)

function formatServerTime(raw) {
  if (!raw) return '-'
  return String(raw).replace('T', ' ').slice(0, 19)
}

const APPLY_STATUS_META = {
  SAVING: { label: '이탈 감지 · 저장 중', tone: 'warn' },
  SAVED: { label: '저장 완료', tone: 'ok' },
  FAILED: { label: '저장 실패', tone: 'bad' },
  UNDONE: { label: '되돌림 완료', tone: 'muted' },
  PARKED: { label: '주차됨', tone: 'run' },
}

const RECORD_STATUS_LABEL = {
  PARKED: '주차됨 (PARKED)',
  EXITING: '출차 중 (EXITING)',
}

const OCCUPANCY_LABEL = {
  OCCUPIED: '점유됨 (OCCUPIED)',
  EMPTY: '빈자리 (EMPTY)',
  UNKNOWN: '점유 미확인 (UNKNOWN)',
}

function formatOccupancyLabel(raw) {
  if (!raw) return '-'
  const upper = String(raw).trim().toUpperCase()
  return OCCUPANCY_LABEL[upper] ?? String(raw)
}

/* ───────── 첫 화면 불일치 상세 (주차면별 서버 실제 사유) ───────── */

export function WookExitValidationMismatchPanel({ validationDetails = null }) {
  const mismatches = Array.isArray(validationDetails?.mismatches) ? validationDetails.mismatches : []
  return (
    <div className="wex-alert wex-alert--banner" role="alert">
      <strong>{WOOK_EXIT_INITIAL_MISMATCH_MESSAGE}</strong>
      <p>
        {validationDetails?.summary
          || '첫 프레임의 차량 배치와 현재 DB 점유 정보가 일치하지 않아 본 분석을 중단했습니다. DB는 변경되지 않았습니다.'}
      </p>
      {mismatches.length > 0 && (
        <div className="wex-tablewrap wex-mismatch-tablewrap">
          <table className="wex-table wex-table--mismatch" aria-label="주차면별 불일치 사유">
            <thead>
              <tr>
                <th>주차면</th>
                <th>현재 DB 상태</th>
                <th>첫 화면 감지</th>
                <th>불일치 사유 (서버)</th>
              </tr>
            </thead>
            <tbody>
              {mismatches.map((item, idx) => (
                <tr key={`${item.seatId ?? item.seatNo ?? 'row'}-${idx}`}>
                  <td>
                    <strong className="wex-mono">{item.seatNo ?? (item.seatId ? `seat_id: ${item.seatId}` : '-')}</strong>
                    {item.seatId && <span className="wex-submeta wex-mono">seat_id: {item.seatId}</span>}
                  </td>
                  <td>
                    <span>{formatOccupancyLabel(item.dbStatus)}</span>
                    {item.expectedPlate && <span className="wex-submeta wex-mono">{item.expectedPlate}</span>}
                    {item.recordId && <span className="wex-submeta wex-mono">recordId: {item.recordId}</span>}
                  </td>
                  <td>{formatOccupancyLabel(item.videoStatus)}</td>
                  <td>{item.reason ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/* ───────── 추적 ID · DB 차량 연결 현황 ───────── */

export function WookExitTrackedVehiclesPanel({ vehicles = [] }) {
  if (!vehicles.length) {
    return (
      <p className="wex-empty">
        첫 화면과 현재 DB 점유 정보가 일치하면 차량별 추적 ID와 DB 차량번호·vehicleId·recordId·주차면 연결 정보가 표시됩니다.
      </p>
    )
  }

  return (
    <div className="wex-tablewrap">
      <table className="wex-table" aria-label="추적 차량 DB 연결 목록">
        <thead>
          <tr>
            <th>추적 ID</th>
            <th>연결된 DB 차량번호</th>
            <th>DB 식별자 (vehicleId / recordId)</th>
            <th>연결 주차면</th>
            <th>추적 상태</th>
            <th>신뢰도 · 겹침률</th>
          </tr>
        </thead>
        <tbody>
          {vehicles.map((vehicle) => {
            const metricItems = formatWookExitMetricItems(vehicle.metrics)
            return (
              <tr key={vehicle.key} data-tracked-vehicle={vehicle.trackId ?? vehicle.key}>
                <td>
                  <strong className="wex-mono">{vehicle.trackId ? `추적 #${vehicle.trackId}` : '추적 ID 미할당'}</strong>
                  {vehicle.analysisVehicleId && (
                    <span className="wex-submeta wex-mono">분석 ID: {vehicle.analysisVehicleId}</span>
                  )}
                </td>
                <td>
                  <span className={`wex-plate-tag${vehicle.plateNumber ? ' is-valid' : ''}`}>
                    {vehicle.plateNumber ?? '미연결'}
                  </span>
                </td>
                <td>
                  <span className="wex-mono">vehicleId: {vehicle.vehicleId ?? '-'}</span>
                  <span className="wex-submeta wex-mono">recordId: {vehicle.recordId ?? '-'}</span>
                </td>
                <td>
                  <strong>{vehicle.originSeatNo ?? (vehicle.originSeatId ? `seat_id: ${vehicle.originSeatId}` : '-')}</strong>
                  {vehicle.originSeatId && (
                    <span className="wex-submeta wex-mono">seat_id: {vehicle.originSeatId}</span>
                  )}
                </td>
                <td>
                  <span className={`wex-pill wex-pill--${vehicle.statusTone}`}>{vehicle.statusLabel}</span>
                </td>
                <td>
                  {metricItems.length > 0 ? (
                    <ul className="wex-metric-list">
                      {metricItems.map((item) => (
                        <li key={item.key}>
                          <span>{item.label}</span>
                          <span className="wex-mono">{item.text}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="wex-submeta">측정값 없음</span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/* ───────── 주차면별 점유 상태 (읽기 전용 관리자 사용금지 구분) ───────── */

export function WookExitSeatGrid({ seats = [], loading = false, error = '', onRetry }) {
  if (error) {
    return (
      <p className="wex-alert" role="alert">
        주차면 상태 조회 실패: {error}{' '}
        {onRetry && <button type="button" className="wex-link" onClick={onRetry}>다시 조회</button>}
      </p>
    )
  }

  if (loading && !seats.length) {
    return <p className="wex-empty">선택 구역의 주차면 상태를 불러오는 중입니다…</p>
  }

  if (!seats.length) {
    return <p className="wex-empty">층과 주차구역을 선택하면 주차면별 점유 상태가 표시됩니다.</p>
  }

  const occupiedCount = seats.filter((s) => s.dbOccupancyStatus === 'OCCUPIED').length
  const availableCount = seats.filter((s) => s.dbOccupancyStatus === 'EMPTY' && !s.isAdminDisabled).length
  const unknownCount = seats.filter((s) => s.dbOccupancyStatus === 'UNKNOWN').length
  const disabledCount = seats.filter((s) => s.isAdminDisabled).length

  return (
    <div className="wex-seats-wrap">
      <div className="wex-seat-summary" aria-label="주차면 요약">
        <span>전체 <strong>{seats.length}</strong>면</span>
        <span className="is-occupied">점유됨 <strong>{occupiedCount}</strong></span>
        <span className="is-available">사용 가능 <strong>{availableCount}</strong></span>
        {unknownCount > 0 && (
          <span className="is-unknown">점유 미확인 <strong>{unknownCount}</strong></span>
        )}
        {disabledCount > 0 && (
          <span className="is-disabled">관리자 사용금지 <strong>{disabledCount}</strong></span>
        )}
      </div>

      <div className="wex-seat-grid">
        {seats.map((seat) => (
          <article
            key={seat.seatId}
            className={`wex-seat-card is-${seat.displayTone}`}
            data-seat-id={seat.seatId}
          >
            <div className="wex-seat-card__head">
              <strong className="wex-mono">{seat.seatNo}</strong>
              <span className={`wex-pill wex-pill--${seat.displayTone === 'available' ? 'ok' : seat.displayTone === 'occupied' ? 'run' : seat.displayTone === 'disabled' ? 'muted' : seat.displayTone}`}>
                {seat.displayLabel}
              </span>
            </div>

            {seat.isAdminDisabled && (
              <p className="wex-seat-card__admin-note">
                관리자 사용금지 설정 (표시 전용) · 물리 상태: {seat.dbOccupancyStatus === 'EMPTY' ? '빈자리' : seat.dbOccupancyStatus === 'OCCUPIED' ? '점유됨' : '점유 미확인'}
              </p>
            )}

            {seat.dbOccupancyStatus === 'OCCUPIED' && seat.plateNumber && (
              <p className="wex-seat-card__plate wex-mono">{seat.plateNumber}</p>
            )}

            {seat.departurePending && (
              <p className="wex-seat-card__meta">이탈 감지됨 · DB 반영 대기 중 (아직 빈자리 미확정)</p>
            )}

            {seat.saveFailed && (
              <p className="wex-seat-card__error" role="alert">
                DB 저장 실패: {seat.failureReason || '원인 미상'} (점유 상태 유지)
              </p>
            )}

            {seat.dbOccupancyStatus === 'EMPTY' && seat.lastDepartedPlate && (
              <p className="wex-seat-card__meta">
                <span className="wex-mono">{seat.lastDepartedPlate}</span> 출차 중
                {seat.lastSavedAt ? ` · ${formatServerTime(seat.lastSavedAt)}` : ''}
              </p>
            )}

            {seat.restoredAt && seat.dbOccupancyStatus === 'OCCUPIED' && (
              <p className="wex-seat-card__meta">
                되돌림 복원 · {formatServerTime(seat.restoredAt)}
              </p>
            )}
          </article>
        ))}
      </div>
    </div>
  )
}

/* ───────── 하단 차량별 출차 처리 로그 및 개별 되돌리기 ───────── */

export function WookExitLogTable({
  logs = [],
  sessionStatus = null,
  undoStateByEventId = {},
  onUndo,
}) {
  if (!logs.length) {
    return (
      <p className="wex-empty">
        차량이 원래 주차면을 완전히 벗어나면 이탈 감지·서버 자동 저장 결과와 되돌리기 이력이 여기에 표시됩니다.
      </p>
    )
  }

  return (
    <div className="wex-tablewrap">
      <table className="wex-table">
        <thead>
          <tr>
            <th>차량 번호판</th>
            <th>원래 주차면</th>
            <th>분석 차량 ID · 추적 ID</th>
            <th>이탈 감지 영상 시각</th>
            <th>실제 서버 반영 시각</th>
            <th>탐지 신뢰도 · 겹침률</th>
            <th>처리 상태</th>
            <th>되돌리기</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => {
            const statusMeta = APPLY_STATUS_META[log.applyStatus] ?? {
              label: log.applyStatus ?? '대기',
              tone: 'muted',
            }
            const metricItems = formatWookExitMetricItems(log.metrics)
            const undoEntry = log.eventId ? undoStateByEventId[log.eventId] : null
            const pendingUndo = Boolean(undoEntry?.pending)
            const pendingSet = pendingUndo && log.eventId ? new Set([log.eventId]) : null
            const undoCheck = canUndoWookExitLog(log, sessionStatus, pendingSet)

            const recordLabel = log.recordStatus
              ? (RECORD_STATUS_LABEL[log.recordStatus] ?? log.recordStatus)
              : null

            return (
              <tr key={log.rowKey} data-log-row={log.eventId ?? log.rowKey}>
                <td>
                  <span className={`wex-plate-tag${log.plateNumber ? ' is-valid' : ''}`}>
                    {log.plateNumber ?? '미확인'}
                  </span>
                  {(log.vehicleId || log.recordId) && (
                    <span className="wex-submeta wex-mono">
                      {[log.vehicleId && `vehicleId:${log.vehicleId}`, log.recordId && `recordId:${log.recordId}`].filter(Boolean).join(' · ')}
                    </span>
                  )}
                  {recordLabel && (
                    <span className="wex-submeta">{recordLabel}</span>
                  )}
                  {log.recordStatus === 'EXITING' && !log.exitTime && (
                    <span className="wex-submeta">출차 시각: 미확정 (NULL)</span>
                  )}
                </td>
                <td>
                  <strong>{log.originSeatNo ?? (log.originSeatId ? `seat_id: ${log.originSeatId}` : '-')}</strong>
                  {log.originSeatId && (
                    <span className="wex-submeta wex-mono">seat_id: {log.originSeatId}</span>
                  )}
                </td>
                <td>
                  <strong className="wex-mono">{log.analysisVehicleId ?? '-'}</strong>
                  <span className="wex-submeta wex-mono">추적 ID: {log.trackId ?? '-'}</span>
                  {log.disappeared && (
                    <span className="wex-submeta">화면 이탈(추적 종료)</span>
                  )}
                </td>
                <td>
                  <span className="wex-mono">
                    {log.departedVideoTimeMs !== null ? formatExitTimeMs(log.departedVideoTimeMs) : '-'}
                  </span>
                </td>
                <td>
                  <span className="wex-mono">{formatServerTime(log.savedAt)}</span>
                  {log.undoneAt && (
                    <span className="wex-submeta wex-mono">되돌림: {formatServerTime(log.undoneAt)}</span>
                  )}
                </td>
                <td>
                  {metricItems.length > 0 ? (
                    <ul className="wex-metric-list" aria-label="차량 탐지 신뢰도 및 겹침률">
                      {metricItems.map((item) => (
                        <li key={item.key}>
                          <span>{item.label}</span>
                          <span className="wex-mono">{item.text}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="wex-submeta">측정값 없음</span>
                  )}
                </td>
                <td>
                  <span className={`wex-pill wex-pill--${statusMeta.tone}`}>{statusMeta.label}</span>
                  {log.applyStatus === 'FAILED' && log.failureReason && (
                    <span className="wex-row-error" role="alert">{log.failureReason}</span>
                  )}
                  {log.applyStatus === 'UNDONE' && (
                    <span className="wex-submeta">주차됨(PARKED) · 점유(OCCUPIED) 복원</span>
                  )}
                </td>
                <td>
                  <div className="wex-undo-cell">
                    {log.applyStatus === 'UNDONE' ? (
                      <span className="wex-submeta">되돌림 완료 (원본 로그 보존)</span>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="wex-btn wex-btn--undo"
                          disabled={!undoCheck.allowed || pendingUndo}
                          onClick={() => log.eventId && onUndo?.(log.eventId)}
                        >
                          {pendingUndo ? '되돌리는 중…' : '되돌리기'}
                        </button>
                        {!undoCheck.allowed && undoCheck.reason && (
                          <span className="wex-block-reason">{undoCheck.reason}</span>
                        )}
                      </>
                    )}
                    {undoEntry?.error && (
                      <span className="wex-row-error" role="alert">{undoEntry.error}</span>
                    )}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/* ───────── 분석 영상 생성·다운로드 (서버 렌더링 MP4) ───────── */

const EXPORT_STATUS_META = {
  IDLE: { label: '대기', tone: 'muted' },
  REQUESTING: { label: '생성 중', tone: 'run' },
  QUEUED: { label: '생성 중', tone: 'run' },
  RENDERING: { label: '생성 중', tone: 'run' },
  READY: { label: '완료', tone: 'ok' },
  FAILED: { label: '실패', tone: 'bad' },
  EXPIRED: { label: '만료', tone: 'warn' },
}

export function WookExitExportPanel({
  session,
  exportState,
  onRequestExport,
  onDownloadExport,
}) {
  const completed = session?.status === 'COMPLETED' && Boolean(session?.sessionId)
  const sameSession = Boolean(completed && exportState?.sessionId === session.sessionId)
  const status = sameSession ? (exportState.status ?? 'IDLE') : 'IDLE'
  const statusMeta = EXPORT_STATUS_META[status] ?? EXPORT_STATUS_META.IDLE
  const isGenerating = status === 'REQUESTING' || status === 'QUEUED' || status === 'RENDERING'
  const isReady = status === 'READY' && Boolean(sameSession && exportState.downloadUrl)
  const canRequest = completed && !isGenerating && !isReady
  const progress = sameSession && typeof exportState.progress === 'number' ? exportState.progress : null

  let detailText = '전체 분석이 완료된 뒤 ‘분석 영상 생성’을 누르면 서버가 분석 결과가 합성된 MP4를 생성합니다. (자동 생성 없음)'
  if (completed && status === 'IDLE') {
    detailText = '출차 분석이 완료되었습니다. 필요할 때 ‘분석 영상 생성’ 버튼을 눌러 서버 렌더링 MP4를 생성하세요.'
  } else if (status === 'REQUESTING') {
    detailText = '서버에 분석 영상 MP4 생성을 요청하고 있습니다.'
  } else if (status === 'QUEUED') {
    detailText = '서버 분석 영상 생성 대기열(QUEUED)에 등록되었습니다. 완료될 때까지 상태를 확인하고 있습니다.'
  } else if (status === 'RENDERING') {
    detailText = progress !== null
      ? `서버에서 분석 영상 MP4를 렌더링 중입니다 (${progress}%).`
      : '서버에서 분석 영상 MP4를 렌더링 중입니다.'
  } else if (isReady) {
    detailText = '서버가 생성한 분석 영상 MP4가 준비되었습니다. 아래 버튼으로 다운로드할 수 있습니다.'
  } else if (status === 'EXPIRED') {
    detailText = exportState.errorMessage || '생성된 분석 영상 보관 기간이 만료되었습니다. 필요 시 다시 생성해 주세요.'
  } else if (status === 'FAILED') {
    detailText = exportState.errorMessage || '분석 영상 생성에 실패했습니다.'
  }

  return (
    <div className="wex-export" data-export-status={status}>
      <div className="wex-export__row">
        <div className="wex-export__info">
          <div className="wex-export__status-line">
            <span className={`wex-pill wex-pill--${statusMeta.tone}`} role="status">
              {statusMeta.label}
            </span>
            {sameSession && exportState.exportId && (
              <span className="wex-mono wex-export__id">export_id: {exportState.exportId}</span>
            )}
          </div>
          <p className="wex-export__desc">{detailText}</p>
          {isGenerating && progress !== null && (
            <div className="wex-export__progress">
              <progress className="wex-progress-bar" value={progress} max={100} aria-label="분석 영상 생성 진행률" />
              <span className="wex-mono">{progress}%</span>
            </div>
          )}
        </div>

        <div className="wex-export__actions">
          {!isReady && (
            <button
              type="button"
              className="wex-btn wex-btn--primary"
              disabled={!canRequest}
              onClick={onRequestExport}
            >
              {isGenerating
                ? '분석 영상 생성 중…'
                : status === 'FAILED' || status === 'EXPIRED'
                  ? '분석 영상 다시 생성'
                  : '분석 영상 생성'}
            </button>
          )}
          {isReady && (
            <button
              type="button"
              className="wex-btn wex-btn--download"
              disabled={Boolean(exportState.downloading)}
              onClick={onDownloadExport}
            >
              {exportState.downloading ? '다운로드 중…' : 'MP4 다운로드'}
            </button>
          )}
        </div>
      </div>

      {sameSession && status === 'FAILED' && exportState.errorMessage && (
        <p className="wex-alert" role="alert">
          {exportState.errorCode ? `[${exportState.errorCode}] ` : ''}
          {exportState.errorMessage}
        </p>
      )}
      {sameSession && status === 'EXPIRED' && (
        <p className="wex-notice" role="status">
          {exportState.errorMessage || '분석 영상이 만료되었습니다. ‘분석 영상 다시 생성’을 눌러 새로 생성해 주세요.'}
        </p>
      )}
      {sameSession && exportState.downloadError && (
        <p className="wex-alert" role="alert">{exportState.downloadError}</p>
      )}
    </div>
  )
}

/* ───────── 메인 출차하기 페이지 ───────── */

export default function WookExitPage() {
  const snapshot = useSyncExternalStore(
    wookExitStore.subscribe,
    wookExitStore.getSnapshot,
    wookExitStore.getSnapshot,
  )
  const { admin } = useCurrentAdmin()
  const { branch, floors, error: floorError, reload: reloadFloors } = useOccupancyFloors()
  const [zoneListState, setZoneListState] = useState({ floorId: '', items: null, error: '' })

  const adminId = admin?.adminId ?? admin?.id ?? admin?.loginId ?? null
  const branchId = admin?.branchId ?? branch?.branchId ?? null

  const {
    selection,
    file,
    zoneSeats,
    phase,
    session,
    logs,
    timelineSessionId,
    timelineRevision,
    analyzedUntilMs,
    timelineDurationMs,
    undoStateByEventId,
    exportState,
    sync,
    inputError,
    validationMismatch,
    validationDetails,
    errorCode,
    errorMessage: storeErrorMessage,
    busy,
  } = snapshot

  // 읽기 전용 공용 주차면 조회 및 점유 변경 알림 연결
  useEffect(() => {
    wookExitStore.configure({
      getParkingSeats,
      onOccupancyChanged: notifyParkingOccupancyChanged,
    })
  }, [])

  // 진입·복귀·새로고침 시 현재 관리자·지점의 최근 출차 세션 복원
  useEffect(() => {
    if (adminId == null || branchId == null) return
    void wookExitStore.syncWithServer({ adminId, branchId })
  }, [adminId, branchId])

  // 선택한 층의 구역 목록 조회
  useEffect(() => {
    if (!selection.floorId) return undefined
    const controller = new AbortController()
    getParkingZones(selection.floorId, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setZoneListState({ floorId: selection.floorId, items: Array.isArray(items) ? items : [], error: '' })
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setZoneListState({ floorId: selection.floorId, items: [], error: errorMessage(error) })
        }
      })
    return () => controller.abort()
  }, [selection.floorId])

  // 복원된 세션에 zoneId만 있고 floorId가 비어 있으면 해당 층을 찾아 선택 복원
  useEffect(() => {
    const targetZoneId = session?.zoneId
    if (!targetZoneId || selection.floorId || !floors?.length) return undefined
    const controller = new AbortController()
    void (async () => {
      for (const floor of floors) {
        try {
          const list = await getParkingZones(floor.floorId, controller.signal)
          if (controller.signal.aborted || !Array.isArray(list)) return
          const matched = list.find((item) => String(item.zoneId) === String(targetZoneId))
          if (matched) {
            setZoneListState({ floorId: String(floor.floorId), items: list, error: '' })
            wookExitStore.setSelection({
              floorId: String(floor.floorId),
              zoneId: String(matched.zoneId),
            })
            return
          }
        } catch {
          if (controller.signal.aborted) return
        }
      }
    })()
    return () => controller.abort()
  }, [session?.zoneId, selection.floorId, floors])

  // 현재 DB 점유 상태는 항상 사용자가 선택한 구역(미선택 시 세션 구역)의 최신 Spring DB 조회값만 사용합니다.
  const targetSeatZoneId = selection.zoneId || session?.zoneId || ''
  useParkingDbSync(useCallback(() => {
    if (!targetSeatZoneId) return
    return wookExitStore.loadZoneSeats(targetSeatZoneId, { force: true, getParkingSeats })
  }, [targetSeatZoneId]))

  // 페이지 복귀 시 진행 중이던 MP4 생성 폴링 재개, 이탈 시 폴링만 정리(분석 작업은 취소하지 않음)
  useEffect(() => {
    wookExitStore.resumeExportPolling()
    return () => {
      wookExitStore.stopExportPolling()
    }
  }, [session?.sessionId])

  const getSavedPlayback = useCallback((sid) => wookExitStore.getPlaybackState(sid), [])
  const recordPlayback = useCallback((sid, patch) => wookExitStore.recordPlaybackState(sid, patch), [])

  const zones = zoneListState.floorId === selection.floorId ? zoneListState.items : null
  const canStart = !busy && Boolean(selection.floorId && selection.zoneId && file)

  const timeline = session?.sessionId && timelineSessionId === session.sessionId
    ? wookExitStore.getTimeline(session.sessionId)
    : null

  const statusInfo = deriveWookExitStatus({
    phase,
    session,
    errorMessage: storeErrorMessage,
    validationMismatch,
  })

  // 이전 세션이 다른 구역이었다면 해당 로그는 현재 선택 구역의 DB 표시 오버레이에 섞지 않습니다.
  const logsForCurrentZone = session?.zoneId && targetSeatZoneId && String(session.zoneId) !== String(targetSeatZoneId)
    ? []
    : logs

  const seatStates = buildWookExitSeatStates({
    zoneSeats: zoneSeats.seats,
    logs: logsForCurrentZone,
  })

  const trackedVehicles = buildWookExitTrackedVehicles({
    initialSnapshot: session?.initialSnapshot ?? null,
    logs,
    phase,
  })

  function handleStart() {
    void wookExitStore.startAnalysis({
      adminId,
      branchId,
      floorId: selection.floorId,
      zoneId: selection.zoneId,
    })
  }

  return (
    <div className="wex">
      <header className="wex-top">
        <div>
          <p className="wex-eyebrow">EXIT ANALYSIS · LIVE TRACKING</p>
          <h1>출차하기</h1>
        </div>
        <div className="wex-top__status">
          <span
            className={`wex-pill wex-pill--${
              statusInfo.validationStatus === 'matched'
                ? 'ok'
                : statusInfo.validationStatus === 'mismatch'
                  ? 'bad'
                  : statusInfo.validationStatus === 'validating'
                    ? 'run'
                    : 'muted'
            }`}
            aria-label="첫 화면 검증 상태"
          >
            {statusInfo.validationLabel}
          </span>
          <span className={`wex-pill wex-pill--${statusInfo.tone}`} role="status">
            {statusInfo.label}
          </span>
        </div>
      </header>

      {sync.notice && <p className="wex-notice" role="status">{sync.notice}</p>}

      <div className="wex-layout">
        <aside className="wex-panel wex-sidebar">
          <h2>출차 분석 설정</h2>
          <p className="wex-branch">
            담당 지점: <strong>{branch?.name ?? (floorError ? '확인 실패' : '확인 중…')}</strong>
          </p>

          {floorError && (
            <p className="wex-alert" role="alert">
              층 목록 조회 실패: {floorError}{' '}
              <button type="button" className="wex-link" onClick={reloadFloors}>다시 시도</button>
            </p>
          )}

          <label className="wex-field">
            <span>층</span>
            <select
              value={selection.floorId}
              disabled={busy || !floors}
              onChange={(event) => wookExitStore.setSelection({ floorId: event.target.value, zoneId: '' })}
            >
              <option value="">
                {floors ? (floors.length ? '층 선택' : '등록된 층 없음') : '불러오는 중…'}
              </option>
              {floors?.map((item) => (
                <option key={item.floorId} value={String(item.floorId)} disabled={item.active === false}>
                  {item.floorName}{item.active === false ? ' (사용 중지)' : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="wex-field">
            <span>주차구역</span>
            <select
              value={selection.zoneId}
              disabled={busy || !selection.floorId || !zones}
              onChange={(event) => wookExitStore.setSelection({ zoneId: event.target.value })}
            >
              <option value="">
                {!selection.floorId ? '층을 먼저 선택' : !zones ? '불러오는 중…' : zones.length ? '구역 선택' : '등록된 구역 없음'}
              </option>
              {zones?.map((item) => (
                <option key={item.zoneId} value={String(item.zoneId)} disabled={item.active === false}>
                  {item.zoneName}{item.active === false ? ' (사용 중지)' : ''}
                </option>
              ))}
            </select>
          </label>

          {zoneListState.error && zoneListState.floorId === selection.floorId && (
            <p className="wex-alert" role="alert">구역 조회 실패: {zoneListState.error}</p>
          )}

          <div className="wex-file">
            <label htmlFor="wex-exit-video" className="wex-file__label">출차 영상 (1개)</label>
            <input
              id="wex-exit-video"
              type="file"
              accept="video/*"
              disabled={busy}
              onChange={(event) => wookExitStore.setVideoFile(event.target.files?.[0] ?? null)}
            />
            {file ? (
              <p className="wex-file__meta">
                <strong>{file.name}</strong> · {formatFileSize(file.size)}
              </p>
            ) : (
              <p className="wex-file__meta">선택된 출차 영상 없음</p>
            )}
          </div>

          {inputError && <p className="wex-alert" role="alert">{inputError}</p>}

          <div className="wex-actions">
            <button
              type="button"
              className="wex-btn wex-btn--primary"
              disabled={!canStart}
              onClick={handleStart}
            >
              {phase === 'uploading'
                ? '업로드 중…'
                : phase === 'validating'
                  ? '초기 검증 중…'
                  : phase === 'analyzing'
                    ? '분석 진행 중…'
                    : '분석 시작'}
            </button>
          </div>

          <div className="wex-status-card" aria-label="출차 분석 상태 요약">
            <div className="wex-status-card__row">
              <span>첫 화면 검증</span>
              <span className={`wex-pill wex-pill--${statusInfo.validationStatus === 'matched' ? 'ok' : statusInfo.validationStatus === 'mismatch' ? 'bad' : statusInfo.validationStatus === 'validating' ? 'run' : 'muted'}`}>
                {statusInfo.validationLabel}
              </span>
            </div>
            <div className="wex-status-card__row">
              <span>추적 상태</span>
              <span className={`wex-pill wex-pill--${statusInfo.trackingStatus === 'tracking' ? 'run' : statusInfo.trackingStatus === 'completed' ? 'ok' : 'muted'}`}>
                {statusInfo.trackingLabel}
              </span>
            </div>
            <p className="wex-status-card__desc">{statusInfo.detail}</p>
            {statusInfo.progressText && (
              <p className="wex-mono wex-progress-caption">{statusInfo.progressText}</p>
            )}
            {session?.sessionId && (
              <div className="wex-status-card__row">
                <span>세션 ID</span>
                <span className="wex-mono wex-session-id">{session.sessionId}</span>
              </div>
            )}
          </div>

          <p className="wex-hint">
            차량이 원래 주차면을 완전히 벗어나면 Spring이 자동으로 출차 중(EXITING)·빈자리(EMPTY) 상태를 저장하며, 출차 시각(exit_time)은 NULL로 유지됩니다. 다른 페이지로 이동해도 서버 분석은 취소되지 않습니다.
          </p>
        </aside>

        <section className="wex-main">
          <div className="wex-panel wex-stage-panel">
            <div className="wex-stage-panel__head">
              <div>
                <h2>출차 영상 분석 · 재생 시점 상태</h2>
                <p className="wex-hint">영상 재생 시각 기준 오버레이 (현재 DB 점유 상태와 구분 · 되돌리기 후에도 원래 분석 결과 유지)</p>
              </div>
              <div className="wex-legend" aria-label="오버레이 상태 색상 안내">
                <span><i className="wex-dot is-parked" />주차됨</span>
                <span><i className="wex-dot is-saving" />이탈 감지 · 저장 중</span>
                <span><i className="wex-dot is-exiting" />출차 중 (저장 완료)</span>
                <span><i className="wex-dot is-failed" />저장 실패</span>
              </div>
            </div>

            {validationMismatch && (
              <WookExitValidationMismatchPanel validationDetails={validationDetails} />
            )}

            {!validationMismatch && (phase === 'error' || phase === 'expired') && (
              <div className="wex-alert wex-alert--banner" role="alert">
                <strong>
                  {phase === 'expired' ? '세션 보관 만료' : '출차 분석 오류'}
                  {errorCode ? ` (${errorCode})` : ''}
                </strong>
                <p>{storeErrorMessage || statusInfo.detail}</p>
              </div>
            )}

            <WookExitVideoPlayer
              sessionId={session?.sessionId ?? null}
              mediaUrl={session?.mediaUrl ?? null}
              phase={phase}
              durationMs={timelineDurationMs || session?.durationMs || 0}
              analyzedUntilMs={analyzedUntilMs}
              timelineRevision={timelineRevision}
              statusInfo={statusInfo}
              validationDetails={validationDetails}
              timeline={timeline}
              getSavedPlayback={getSavedPlayback}
              onRecordPlayback={recordPlayback}
            />
          </div>

          <div className="wex-panel">
            <div className="wex-panel__head">
              <div>
                <h2>현재 DB 주차면 점유 상태</h2>
                <p className="wex-hint">최신 Spring DB 조회값 기준 · 이전 분석 스냅샷이나 영상 재생 시점으로 덮어쓰지 않음 (관리자 사용금지는 읽기 전용)</p>
              </div>
              {targetSeatZoneId && (
                <button
                  type="button"
                  className="wex-btn wex-btn--seek"
                  disabled={zoneSeats.status === 'loading'}
                  onClick={() => void wookExitStore.loadZoneSeats(targetSeatZoneId, { force: true, getParkingSeats })}
                >
                  {zoneSeats.status === 'loading' ? '조회 중…' : 'DB 새로고침'}
                </button>
              )}
            </div>
            <WookExitSeatGrid
              seats={seatStates}
              loading={zoneSeats.status === 'loading'}
              error={zoneSeats.status === 'error' ? zoneSeats.error : ''}
              onRetry={() => void wookExitStore.loadZoneSeats(targetSeatZoneId, { force: true, getParkingSeats })}
            />
          </div>

          <div className="wex-panel">
            <div className="wex-panel__head">
              <h2>추적 차량 · DB 연결 현황</h2>
              <span className="wex-hint">첫 화면 일치 차량의 추적 ID와 DB 차량번호·vehicleId·recordId·주차면 연결 (차량번호를 추적 ID로 미사용)</span>
            </div>
            <WookExitTrackedVehiclesPanel vehicles={trackedVehicles} />
          </div>

          <div className="wex-panel">
            <div className="wex-panel__head">
              <h2>차량별 출차 처리 로그</h2>
              <span className="wex-hint">분석 종료 후 서버 허용 항목만 개별 되돌리기 가능 (원본 로그 보존)</span>
            </div>
            <WookExitLogTable
              logs={logs}
              sessionStatus={session?.status ?? null}
              undoStateByEventId={undoStateByEventId}
              onUndo={(eventId) => void wookExitStore.undoLog(eventId)}
            />
          </div>

          <div className="wex-panel">
            <div className="wex-panel__head">
              <h2>분석 영상 생성·다운로드</h2>
              <span className="wex-hint">전체 분석 완료 후 서버가 생성한 분석 MP4만 다운로드 (원본 영상과 구분 · 자동 생성 없음)</span>
            </div>
            <WookExitExportPanel
              session={session}
              exportState={exportState}
              onRequestExport={() => void wookExitStore.requestAnalysisExport()}
              onDownloadExport={() => void wookExitStore.downloadAnalysisExport()}
            />
          </div>
        </section>
      </div>
    </div>
  )
}
