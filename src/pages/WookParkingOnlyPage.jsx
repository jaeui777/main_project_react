import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import useParkingDbSync from '../hooks/useParkingDbSync.js'
import useCurrentAdmin from '../hooks/useCurrentAdmin.js'
import { wookParkingOnlyStore } from '../stores/wookParkingOnlyStore.js'
import {
  composeParkingOnlySeats,
  DEFAULT_VEHICLE_RETENTION_SEC,
  deriveParkingOnlyPipeline,
  evaluateParkingOnlyRowSave,
  extractParkingOnlyAnalysisLogs,
  extractSavedParkingLogs,
  formatDateTimeText,
  groupParkingOnlySeatsIntoRows,
  MAX_VEHICLE_RETENTION_SEC,
  MIN_VEHICLE_RETENTION_SEC,
  PARKING_ONLY_BRANCHES,
  parseVehicleRetentionSec,
} from './wookParkingOnlyState.js'
import './WookParkingOnlyPage.css'

const fmtSize = (bytes) => (
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
)

function Pill({ tone = 'muted', children }) {
  return <span className={`wpo-pill wpo-pill--${tone}`}>{children}</span>
}

export function ParkingOnlyPipeline({ steps, session, sessionError }) {
  const serverStatus = String(session?.status ?? '').toUpperCase()
  const showProgress = typeof session?.progress === 'number' && Number.isFinite(session.progress)
  const appliedRetention = session?.analysisOptions?.vehicleRetentionSec

  return (
    <div className="wpo-pipeline-wrap">
      <ol className="wpo-pipeline">
        {steps.map((item) => (
          <li key={item.step} className={`wpo-stage wpo-stage--${item.tone}`}>
            <span className="wpo-stage__step">{item.step}</span>
            <div>
              <strong>{item.title}</strong>
              <p className="wpo-stage__state">{item.state}</p>
            </div>
          </li>
        ))}
      </ol>

      {session?.sessionId && (
        <div className="wpo-status-bar" role="status">
          <div className="wpo-status-bar__meta">
            <Pill tone={serverStatus === 'COMPLETED' ? 'ok' : serverStatus === 'FAILED' ? 'bad' : 'run'}>
              {session.stage || session.status || 'RUNNING'}
            </Pill>
            <span className="wpo-status-bar__msg">{session.message || '서버 상태를 확인하는 중입니다.'}</span>
            <span className="wpo-mono wpo-status-bar__sid">세션: {session.sessionId}</span>
            {session.parkingEngine && (
              <span className="wpo-mono wpo-status-bar__sid">판별: {session.parkingEngine}</span>
            )}
            {typeof appliedRetention === 'number' && Number.isFinite(appliedRetention) && (
              <span className="wpo-mono wpo-status-bar__sid">차량 유지: {appliedRetention}초</span>
            )}
          </div>
          {showProgress && (
            <div className="wpo-progress">
              <progress value={session.progress} max={100} />
              <span className="wpo-mono">{session.progress}%</span>
            </div>
          )}
        </div>
      )}

      {(session?.error?.message || sessionError) && (
        <div className="wpo-alert" role="alert">
          {session?.error?.code && <strong className="wpo-mono">[{session.error.code}] </strong>}
          {session?.error?.message || sessionError}
        </div>
      )}
    </div>
  )
}

export function ParkingOnlySeatsPanel({
  branchName,
  floor,
  zone,
  seatsState,
  composedSeats,
  onRefresh,
}) {
  if (!zone) {
    return <p className="wpo-empty">지점, 층, 주차구역을 선택하면 실제 DB의 주차면 상태를 불러옵니다.</p>
  }

  const emptyCount = composedSeats.filter((seat) => seat.dbState === 'EMPTY').length
  const occupiedCount = composedSeats.filter((seat) => seat.dbState === 'OCCUPIED').length
  const unknownCount = composedSeats.filter((seat) => seat.dbState === 'UNKNOWN').length
  const analysisUnsavedCount = composedSeats.filter((seat) => seat.hasUnsavedAnalysisParked).length
  const seatRows = groupParkingOnlySeatsIntoRows(composedSeats, zone.zoneName)
  const maxRowCols = seatRows.reduce((max, row) => Math.max(max, row.length), 1)

  return (
    <div className="wpo-seats-panel">
      <div className="wpo-seats-head">
        <div>
          <strong className="wpo-seats-title">
            {branchName} · {floor?.floorName} · {zone.zoneName}
            {zone.active === false && ' (사용 금지)'}
          </strong>
          {seatsState.status === 'loaded' && (
            <p className="wpo-hint">
              총 {composedSeats.length}면 · 빈자리 {emptyCount} · 주차 중(DB) {occupiedCount}
              {unknownCount > 0 ? ` · 점유 미확인 ${unknownCount}` : ''}
              {analysisUnsavedCount > 0 ? ` · 분석 감지(미저장) ${analysisUnsavedCount}` : ''}
            </p>
          )}
        </div>
        <div className="wpo-seats-tools">
          <div className="wpo-legend">
            <span><i className="wpo-swatch is-empty" />빈자리</span>
            <span><i className="wpo-swatch is-occupied" />주차 중(DB)</span>
            {unknownCount > 0 && <span><i className="wpo-swatch is-unknown" />점유 미확인</span>}
            <span><i className="wpo-swatch is-analysis" />분석 감지(미저장)</span>
            <span><i className="wpo-swatch is-inactive" />사용 금지</span>
          </div>
          <button
            type="button"
            className="wpo-btn wpo-btn--ghost"
            disabled={seatsState.status === 'loading'}
            onClick={onRefresh}
          >
            {seatsState.status === 'loading' ? '조회 중…' : '주차면 새로고침'}
          </button>
        </div>
      </div>

      {seatsState.status === 'loading' && composedSeats.length === 0 && (
        <p className="wpo-empty" role="status">선택한 구역의 주차면을 불러오는 중…</p>
      )}

      {seatsState.status === 'error' && (
        <div className="wpo-alert" role="alert">
          주차면 조회 실패: {seatsState.error}{' '}
          <button type="button" className="wpo-link" onClick={onRefresh}>다시 조회</button>
        </div>
      )}

      {seatsState.status === 'loaded' && composedSeats.length === 0 && (
        <p className="wpo-empty">이 구역에 등록된 주차면이 없습니다.</p>
      )}

      {seatRows.length > 0 && (
        <div className="wpo-seat-board" aria-label={`${zone.zoneName} 주차면 현황`}>
          <div className="wpo-seat-rows" style={{ '--wpo-board-cols': maxRowCols }}>
            {seatRows.map((row, rowIdx) => (
              <div key={row.map((seat) => seat.seatKey).join('-')} className="wpo-seat-row-group">
                {rowIdx > 0 && <div className="wpo-seat-aisle" aria-hidden="true" />}
                <div
                  className={`wpo-seat-row${row.length > 10 ? ' wpo-seat-row--wrap' : ''}`}
                  style={{ '--wpo-row-cols': row.length }}
                >
                  {row.map((seat) => {
                    const baseClass = seat.dbState === 'OCCUPIED'
                      ? 'is-occupied'
                      : seat.dbState === 'INACTIVE'
                        ? 'is-inactive'
                        : seat.dbState === 'EMPTY'
                          ? 'is-empty'
                          : 'is-unknown'
                    const statusText = seat.dbState === 'OCCUPIED'
                      ? '주차 중'
                      : seat.dbState === 'INACTIVE'
                        ? '사용 금지'
                        : seat.dbState === 'EMPTY'
                          ? '빈자리'
                          : '점유 미확인'
                    const cardText = seat.cardLabel ?? (seat.dbState === 'OCCUPIED'
                      ? (seat.occupiedPlateNumber ?? '차량 정보 없음')
                      : statusText)
                    const unsavedIds = seat.analysisHits.filter((hit) => !hit.saved).map((hit) => hit.analysisVehicleId)
                    return (
                      <div
                        key={seat.seatKey}
                        data-seat-id={seat.seatKey}
                        data-db-state={seat.dbState}
                        className={`wpo-seat-card ${baseClass}${seat.hasUnsavedAnalysisParked ? ' is-analysis-parked' : ''}`}
                        title={`${seat.seatNo} (seatId: ${seat.seatId}) · DB ${statusText}${seat.dbState === 'OCCUPIED' ? ` (${cardText})` : ''}${unsavedIds.length ? ` · 분석 감지 ${unsavedIds.join(', ')}` : ''}`}
                      >
                        <span className="wpo-seat-card__no">{seat.seatNo}</span>
                        <span className={seat.dbState === 'OCCUPIED' && seat.occupiedPlateNumber ? 'wpo-seat-card__plate' : 'wpo-seat-card__state'}>
                          {cardText}
                        </span>
                        {seat.hasUnsavedAnalysisParked && (
                          <span className={`wpo-seat-card__analysis${seat.dbOccupied ? ' is-blocked' : ''}`}>
                            {seat.dbOccupied ? '분석 감지 · 저장불가' : `분석 PARKED (${unsavedIds.join(', ')})`}
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function ParkingOnlyResultsPanel({
  session,
  isRunning,
  seats,
  occupiedSeatIds,
  rowStates,
  onChangeRowField,
  onSaveRow,
}) {
  const status = String(session?.status ?? '').toUpperCase()

  if (status !== 'COMPLETED') {
    return (
      <p className="wpo-empty" role={isRunning ? 'status' : undefined}>
        {isRunning
          ? '주차 분석이 진행 중입니다. 분석 완료 후 최종 결과 표가 표시됩니다.'
          : status === 'FAILED'
            ? '분석이 실패하여 최종 결과 표를 표시할 수 없습니다.'
            : '지점·층·구역과 주차 영상을 선택한 뒤 분석 시작을 눌러 주세요.'}
      </p>
    )
  }

  const results = Array.isArray(session?.results) ? session.results : []
  if (results.length === 0) {
    return <p className="wpo-empty">분석이 완료되었지만 확인된 주차 결과가 없습니다.</p>
  }

  return (
    <div className="wpo-tablewrap">
      <table className="wpo-table">
        <thead>
          <tr>
            <th>분석 식별자</th>
            <th>주차면 / seatId</th>
            <th>판정 상태</th>
            <th>차량 ID (DB)</th>
            <th>번호판 · 입차 시각 입력</th>
            <th>저장</th>
          </tr>
        </thead>
        <tbody>
          {results.map((result) => {
            const id = result.analysisVehicleId
            const rowState = rowStates[id] ?? {
              plateNumber: '',
              entryTime: '',
              saving: false,
              error: '',
              errorCode: '',
              record: null,
            }
            const evalState = evaluateParkingOnlyRowSave({
              result,
              rowState,
              seats,
              occupiedSeatIds,
              rowStates,
            })
            const statusUpper = String(result.parkingStatus ?? '').toUpperCase()
            const statusTone = statusUpper === 'PARKED' ? 'ok' : 'warn'
            const editable = evalState.canSave && !rowState.saving

            return (
              <tr key={id} className="wpo-result-row" data-analysis-vehicle-id={id}>
                <td>
                  <span className="wpo-mono wpo-id">{id}</span>
                  <span className="wpo-submeta">분석 식별자</span>
                </td>
                <td>
                  <strong>{result.seatNo ?? '-'}</strong>
                  <span className="wpo-submeta wpo-mono">seatId: {result.seatId ?? '-'}</span>
                </td>
                <td>
                  <Pill tone={statusTone}>{result.parkingStatus ?? '-'}</Pill>
                </td>
                <td>
                  {evalState.saved ? (
                    <span className="wpo-mono wpo-id">{evalState.record?.vehicleId ?? '-'}</span>
                  ) : (
                    <span className="wpo-submeta">-</span>
                  )}
                </td>
                <td>
                  {evalState.saved ? (
                    <div className="wpo-saved-inputs">
                      <strong className="wpo-mono">{evalState.record?.plateNumber ?? rowState.plateNumber ?? '-'}</strong>
                      <span className="wpo-submeta">{formatDateTimeText(evalState.record?.entryTime)}</span>
                    </div>
                  ) : (
                    <div className="wpo-row-inputs">
                      <label className="wpo-inline-field">
                        <span>번호판</span>
                        <input
                          type="text"
                          value={rowState.plateNumber}
                          placeholder="예: 12가3456"
                          disabled={!editable}
                          onChange={(event) => onChangeRowField(id, 'plateNumber', event.target.value)}
                        />
                      </label>
                      <label className="wpo-inline-field">
                        <span>입차 시각</span>
                        <input
                          type="datetime-local"
                          step="1"
                          value={rowState.entryTime}
                          disabled={!editable}
                          onChange={(event) => onChangeRowField(id, 'entryTime', event.target.value)}
                        />
                      </label>
                    </div>
                  )}
                </td>
                <td>
                  <div className="wpo-save-cell">
                    {evalState.saved ? (
                      <Pill tone="ok">저장 완료</Pill>
                    ) : (
                      <button
                        type="button"
                        className="wpo-btn wpo-btn--save"
                        disabled={!editable}
                        onClick={() => onSaveRow(result)}
                      >
                        {rowState.saving ? '저장 중…' : '저장'}
                      </button>
                    )}
                    {!evalState.saved && !evalState.canSave && evalState.reason && (
                      <span className="wpo-block-reason">{evalState.reason}</span>
                    )}
                    {rowState.error && (
                      <span className="wpo-row-error" role="alert">{rowState.error}</span>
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

export function ParkingOnlyLogsPanel({ logs }) {
  if (!logs.length) {
    return <p className="wpo-empty">행별 저장을 완료하면 DB 저장 로그가 여기에 표시됩니다.</p>
  }

  return (
    <div className="wpo-tablewrap">
      <table className="wpo-table wpo-table--logs">
        <thead>
          <tr>
            <th>branch_id</th>
            <th>seat_id</th>
            <th>차량 ID</th>
            <th>입차 시각</th>
            <th>출차 시각</th>
            <th>주차 상태</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => (
            <tr key={log.key}>
              <td className="wpo-mono">{log.branchId}</td>
              <td className="wpo-mono">{log.seatId}</td>
              <td className="wpo-mono">{log.vehicleId}</td>
              <td className="wpo-mono">{log.entryTime}</td>
              <td className="wpo-mono">{log.exitTime}</td>
              <td><Pill tone="ok">{log.status}</Pill></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ParkingOnlyAnalysisLogsPanel({ analysisLogs }) {
  if (!Array.isArray(analysisLogs) || analysisLogs.length === 0) {
    return <p className="wpo-empty">표시할 저장 전 분석 로그가 없습니다.</p>
  }

  return (
    <ul className="wpo-analysis-logs">
      {analysisLogs.map((entry, idx) => {
        const text = typeof entry === 'string'
          ? entry
          : entry?.message ?? entry?.text ?? JSON.stringify(entry)
        const time = typeof entry === 'object' && entry !== null
          ? (entry.videoTimeSec ?? entry.video_time_sec ?? entry.timestamp ?? null)
          : null
        return (
          <li key={entry?.id ?? entry?.seq ?? idx} className="wpo-analysis-log-item">
            {time != null && <span className="wpo-mono wpo-analysis-log-time">{typeof time === 'number' ? `${time}초` : String(time)}</span>}
            <span>{text}</span>
          </li>
        )
      })}
    </ul>
  )
}

export default function WookParkingOnlyPage() {
  const snapshot = useSyncExternalStore(
    wookParkingOnlyStore.subscribe,
    wookParkingOnlyStore.getSnapshot,
    wookParkingOnlyStore.getSnapshot,
  )
  const { admin } = useCurrentAdmin()

  const adminId = admin?.adminId ?? admin?.id ?? admin?.loginId ?? null
  const adminBranchId = admin?.branchId ?? null

  const {
    selection,
    video,
    floorsState,
    zonesState,
    seatsState,
    phase,
    uploadProgress,
    session,
    rowStates,
    sync,
    inputError,
    sessionError,
  } = snapshot

  const { branchId, floorId, zoneId, parkingEngine, vehicleRetentionSecInput } = selection
  useParkingDbSync(useCallback(() => {
    if (!branchId || !floorId || !zoneId) return
    return wookParkingOnlyStore.loadSeats(branchId, floorId, zoneId, { keepExisting: true, force: true })
  }, [branchId, floorId, zoneId]))
  const isRunning = phase === 'uploading' || phase === 'running'
  const canClearResults = !isRunning && Boolean(session || sessionError || phase !== 'idle')
  const retentionValidation = useMemo(
    () => parseVehicleRetentionSec(vehicleRetentionSecInput),
    [vehicleRetentionSecInput],
  )

  // 페이지 진입·복귀 시 위치 목록이 비어 있으면 보완 조회합니다. 언마운트 시 진행 작업을 중단하지 않습니다.
  useEffect(() => {
    wookParkingOnlyStore.ensureLocationLoaded()
  }, [])

  // 로그인 관리자·지점 범위 확인 및 서버 최근 세션 대조
  useEffect(() => {
    if (adminId == null && adminBranchId == null) return
    void wookParkingOnlyStore.syncWithServer({
      adminId,
      adminBranchId,
      branchId,
    })
  }, [adminId, adminBranchId, branchId])

  const branch = PARKING_ONLY_BRANCHES.find((item) => String(item.branchId) === String(branchId)) ?? null
  const floor = floorsState.items.find((item) => String(item.floorId) === String(floorId)) ?? null
  const zone = zonesState.items.find((item) => String(item.zoneId) === String(zoneId)) ?? null
  const results = useMemo(() => (Array.isArray(session?.results) ? session.results : []), [session])
  const analysisLogs = useMemo(() => extractParkingOnlyAnalysisLogs(session), [session])

  const composedSeats = useMemo(
    () => composeParkingOnlySeats({
      seats: seatsState.seats,
      occupiedSeatIds: seatsState.occupiedSeatIds,
      occupiedRecords: seatsState.occupiedRecords,
      session,
      rowStates,
      selectedBranchId: branchId,
      selectedFloorId: floorId,
      selectedZoneId: zoneId,
    }),
    [seatsState.seats, seatsState.occupiedSeatIds, seatsState.occupiedRecords, session, rowStates, branchId, floorId, zoneId],
  )

  const pipelineSteps = useMemo(
    () => deriveParkingOnlyPipeline({ phase, uploadProgress, session, results, rowStates, sessionError }),
    [phase, uploadProgress, session, results, rowStates, sessionError],
  )

  const savedLogs = useMemo(
    () => extractSavedParkingLogs(results, rowStates),
    [results, rowStates],
  )

  const topStatusPill = phase === 'uploading'
    ? ['영상 업로드 중', 'run']
    : phase === 'running'
      ? ['분석 진행 중', 'run']
      : phase === 'completed'
        ? ['분석 완료', 'ok']
        : phase === 'failed' || phase === 'upload_failed'
          ? ['오류 발생', 'bad']
          : null

  return (
    <div className="wpo">
      <header className="wpo-top">
        <div>
          <p className="wpo-eyebrow">PARKING ONLY</p>
          <h1>주차하기</h1>
        </div>
        <div className="wpo-top__status">
          {topStatusPill && <Pill tone={topStatusPill[1]}>{topStatusPill[0]}</Pill>}
        </div>
      </header>

      {sync.notice && <p className="wpo-notice" role="status">{sync.notice}</p>}

      <div className="wpo-layout">
        <aside className="wpo-panel wpo-input">
          <h2>분석 입력</h2>

          <label className="wpo-field">
            <span>지점</span>
            <select
              value={branchId}
              disabled={isRunning}
              onChange={(event) => wookParkingOnlyStore.setBranchId(event.target.value)}
            >
              {PARKING_ONLY_BRANCHES.map((item) => (
                <option key={item.branchId} value={String(item.branchId)}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>

          <label className="wpo-field">
            <span>층</span>
            <select
              value={floorId}
              disabled={isRunning || floorsState.status !== 'loaded'}
              onChange={(event) => wookParkingOnlyStore.setFloorId(event.target.value)}
            >
              <option value="">
                {floorsState.status === 'loading'
                  ? '불러오는 중…'
                  : floorsState.status === 'error'
                    ? '층 조회 실패'
                    : floorsState.items.length
                      ? '층 선택'
                      : '등록된 층 없음'}
              </option>
              {floorsState.items.map((item) => (
                <option key={item.floorId} value={String(item.floorId)} disabled={item.active === false}>
                  {item.floorName}{item.active === false ? ' (사용 중지)' : ''}
                </option>
              ))}
            </select>
          </label>
          {floorsState.error && (
            <p className="wpo-alert" role="alert">층 조회 실패: {floorsState.error}</p>
          )}

          <label className="wpo-field">
            <span>주차구역</span>
            <select
              value={zoneId}
              disabled={isRunning || !floorId || zonesState.status !== 'loaded'}
              onChange={(event) => wookParkingOnlyStore.setZoneId(event.target.value)}
            >
              <option value="">
                {!floorId
                  ? '층을 먼저 선택'
                  : zonesState.status === 'loading'
                    ? '불러오는 중…'
                    : zonesState.status === 'error'
                      ? '구역 조회 실패'
                      : zonesState.items.length
                        ? '구역 선택'
                        : '등록된 구역 없음'}
              </option>
              {zonesState.items.map((item) => (
                <option key={item.zoneId} value={String(item.zoneId)} disabled={item.active === false}>
                  {item.zoneName}{item.active === false ? ' (사용 중지)' : ''}
                </option>
              ))}
            </select>
          </label>
          {zonesState.error && (
            <p className="wpo-alert" role="alert">구역 조회 실패: {zonesState.error}</p>
          )}

          <div className="wpo-file">
            <label htmlFor="wpo-parking-video" className="wpo-file__label">주차 영상</label>
            <input
              id="wpo-parking-video"
              type="file"
              accept="video/*"
              disabled={isRunning}
              onChange={(event) => wookParkingOnlyStore.setVideoFile(event.target.files?.[0] ?? null)}
            />
            {video.file ? (
              <>
                <p className="wpo-file__meta">
                  <strong>{video.file.name}</strong> · {fmtSize(video.file.size)}
                </p>
                {video.url && (
                  <video className="wpo-file__preview" src={video.url} controls muted preload="metadata" />
                )}
              </>
            ) : (
              <p className="wpo-file__meta">선택된 주차 영상 없음</p>
            )}
          </div>

          <fieldset className="wpo-field wpo-engine" disabled={isRunning}>
            <legend>주차 판별 방식</legend>
            {['geometry', 'slot'].map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="wpo-parking-engine"
                  value={value}
                  checked={parkingEngine === value}
                  onChange={() => wookParkingOnlyStore.setParkingEngine(value)}
                />{' '}
                {value}
              </label>
            ))}
          </fieldset>

          <label className="wpo-field">
            <span>차량 객체 유지 시간 (초)</span>
            <input
              type="text"
              inputMode="decimal"
              value={vehicleRetentionSecInput}
              disabled={isRunning}
              placeholder={`미입력 시 ${DEFAULT_VEHICLE_RETENTION_SEC}초 (${MIN_VEHICLE_RETENTION_SEC}~${MAX_VEHICLE_RETENTION_SEC})`}
              aria-describedby="wpo-retention-help"
              onChange={(event) => wookParkingOnlyStore.setVehicleRetentionSecInput(event.target.value)}
            />
            <span id="wpo-retention-help" className="wpo-hint">
              차량이 잠깐 가려지거나 검출되지 않을 때 기존 차량 ID를 유지하고 재연결하는 시간입니다.
              미입력 시 {DEFAULT_VEHICLE_RETENTION_SEC}초를 사용합니다. ({MIN_VEHICLE_RETENTION_SEC}~{MAX_VEHICLE_RETENTION_SEC}초 · 번호판 OCR 대기 시간이나 주차 정차 판정 시간이 아닙니다.)
            </span>
          </label>
          {!retentionValidation.valid && (
            <p className="wpo-alert" role="alert">{retentionValidation.error}</p>
          )}

          {inputError && <p className="wpo-alert" role="alert">{inputError}</p>}

          <button
            type="button"
            className="wpo-btn wpo-btn--primary"
            disabled={isRunning}
            onClick={() => void wookParkingOnlyStore.startAnalysis({ adminId, adminBranchId })}
          >
            {phase === 'uploading' ? '업로드 중…' : phase === 'running' ? '분석 진행 중…' : '분석 시작'}
          </button>

          {phase === 'uploading' && (
            <button
              type="button"
              className="wpo-btn wpo-btn--stop"
              onClick={() => wookParkingOnlyStore.cancelUpload()}
            >
              업로드 중지
            </button>
          )}

          {canClearResults && (
            <button
              type="button"
              className="wpo-btn wpo-btn--ghost"
              onClick={() => wookParkingOnlyStore.clearResults()}
            >
              결과 초기화
            </button>
          )}

          <p className="wpo-hint">
            주차 영상만 분석하며, 다른 페이지로 이동해도 업로드·분석과 미저장 입력값이 유지됩니다.
            완료 후 행별로 번호판과 입차 시각을 입력해 수동 저장합니다.
          </p>
        </aside>

        <section className="wpo-main">
          <div className="wpo-panel">
            <h2>처리 흐름</h2>
            <ParkingOnlyPipeline steps={pipelineSteps} session={session} sessionError={sessionError} />
          </div>

          <div className="wpo-panel">
            <h2>선택 구역 주차면</h2>
            <ParkingOnlySeatsPanel
              branchName={branch?.name ?? ''}
              floor={floor}
              zone={zone}
              seatsState={seatsState}
              composedSeats={composedSeats}
              onRefresh={() => void wookParkingOnlyStore.loadSeats(branchId, floorId, zoneId, { keepExisting: true, force: true })}
            />
          </div>

          <div className="wpo-panel wpo-panel--hero">
            <h2>분석 결과 및 수동 저장</h2>
            <ParkingOnlyResultsPanel
              session={session}
              isRunning={isRunning}
              seats={seatsState.seats}
              occupiedSeatIds={seatsState.occupiedSeatIds}
              rowStates={rowStates}
              onChangeRowField={(id, field, value) => wookParkingOnlyStore.changeRowField(id, field, value)}
              onSaveRow={(result) => void wookParkingOnlyStore.saveRow(result)}
            />
          </div>

          {analysisLogs.length > 0 && (
            <div className="wpo-panel">
              <h2>저장 전 분석 로그</h2>
              <ParkingOnlyAnalysisLogsPanel analysisLogs={analysisLogs} />
            </div>
          )}

          <div className="wpo-panel">
            <h2>저장된 주차 로그 (DB 반영)</h2>
            <ParkingOnlyLogsPanel logs={savedLogs} />
          </div>
        </section>
      </div>
    </div>
  )
}
