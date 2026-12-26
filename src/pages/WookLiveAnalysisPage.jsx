import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import useParkingDbSync from '../hooks/useParkingDbSync.js'
import { errorMessage } from '../api/client.js'
import { getParkingZones } from '../api/wookParkingApi.js'
import useCurrentAdmin from '../hooks/useCurrentAdmin.js'
import useOccupancyFloors from '../hooks/useOccupancyFloors.js'
import { wookLiveAnalysisStore } from '../stores/wookLiveAnalysisStore.js'
import {
  deriveLiveAnalysisStatus,
  formatLiveConfidenceItems,
} from './wookLiveAnalysisBuffer.js'
import WookLiveVideoPlayer from './WookLiveVideoPlayer.jsx'
import './WookLiveAnalysisPage.css'

const formatFileSize = (bytes) => (
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
)

const MATCH_STATUS_LABEL = {
  MATCHED: ['매칭 완료', 'ok'],
  OCR_ERROR: ['OCR 실패', 'warn'],
  QUEUE_EMPTY: ['큐 부족', 'warn'],
  UNMATCHED: ['미매칭', 'warn'],
  PENDING: ['매칭 대기', 'muted'],
}

const PARKING_STATUS_LABEL = {
  PARKED: ['주차 완료', 'ok'],
  NOT_PARKED: ['미주차', 'muted'],
  WRONG_PARKING: ['오주차', 'bad'],
}

function mapLabel(table, code, fallback = '-') {
  if (!code) return [fallback, 'muted']
  return table[code] ?? [String(code), 'muted']
}

function formatSavedEntryTime(raw) {
  if (!raw) return '-'
  return String(raw).replace('T', ' ').slice(0, 19)
}

/* ───────── A. 차량 분석 결과 (원본 AI 분석 결과 전용) ───────── */

export function LiveAnalysisResultsPanel({ resultRows = [], sessionCompleted = false }) {
  if (!resultRows.length) {
    return (
      <p className="wla-empty">
        {sessionCompleted
          ? '이 분석 세션에서 검출된 차량 분석 결과가 없습니다.'
          : '전체 분석이 완료되면 차량별 원본 분석 결과가 여기에 표시됩니다.'}
      </p>
    )
  }

  return (
    <div className="wla-tablewrap">
      <table className="wla-table">
        <thead>
          <tr>
            <th>차량 분석 ID / 추적 ID</th>
            <th>번호판 · OCR 상태</th>
            <th>매칭 상태</th>
            <th>주차 상태</th>
            <th>실제 주차면</th>
            <th>신뢰도</th>
          </tr>
        </thead>
        <tbody>
          {resultRows.map((row) => {
            const [matchText, matchTone] = mapLabel(MATCH_STATUS_LABEL, row.matchStatus, '미확인')
            const [parkingText, parkingTone] = mapLabel(PARKING_STATUS_LABEL, row.parkingStatus, '미확인')
            const confidenceItems = formatLiveConfidenceItems(row.confidence)
            const plateDisplay = row.ocrStatus === 'OCR_ERROR'
              ? 'OCR 인식 실패'
              : row.plate ?? '미인식'
            const ocrLabel = row.ocrStatus === 'OK'
              ? 'OCR 정상'
              : row.ocrStatus === 'OCR_ERROR'
                ? 'OCR_ERROR'
                : row.ocrStatus ?? '상태 없음'
            const seatText = row.seatNos.length > 0
              ? row.seatNos.join(', ')
              : row.seatIds.length > 0
                ? `seat_id: ${row.seatIds.join(', ')}`
                : '미확정'

            return (
              <tr key={row.analysisVehicleId} data-analysis-row={row.analysisVehicleId}>
                <td>
                  <strong className="wla-mono">{row.analysisVehicleId}</strong>
                  <span className="wla-submeta wla-mono">추적 ID: {row.trackId ?? '-'}</span>
                </td>
                <td>
                  <span className={`wla-plate-tag${row.plate ? ' is-valid' : ''}`}>{plateDisplay}</span>
                  <span className="wla-submeta">{ocrLabel}</span>
                </td>
                <td>
                  <span className={`wla-pill wla-pill--${matchTone}`}>{matchText}</span>
                </td>
                <td>
                  <span className={`wla-pill wla-pill--${parkingTone}`}>{parkingText}</span>
                </td>
                <td>
                  <strong>{seatText}</strong>
                </td>
                <td>
                  {confidenceItems.length > 0 ? (
                    <ul className="wla-confidence-list" aria-label="차량 분석 신뢰도">
                      {confidenceItems.map((item) => (
                        <li key={item.key}>
                          <span>{item.label}</span>
                          <span className="wla-mono">{item.text}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="wla-submeta">측정값 없음</span>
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

/* ───────── B. 주차 기록 저장 (사용자 확인·입력 및 행별 수동 저장) ───────── */

export function LiveAnalysisSavePanel({
  session,
  rowDrafts = {},
  zoneSeats,
  onChangeDraft,
  onSaveRow,
  onRetrySeats,
}) {
  const completed = session?.status === 'COMPLETED'
  const resultRows = session?.resultRows ?? []

  if (!completed) {
    return (
      <p className="wla-empty">
        분석이 완료된 후 차량별 번호판·주차면·실제 입차 시각을 확인해 직접 저장할 수 있습니다. (자동 저장 없음)
      </p>
    )
  }

  if (!resultRows.length) {
    return <p className="wla-empty">저장할 차량 분석 결과가 없습니다.</p>
  }

  const seats = Array.isArray(zoneSeats?.seats) ? zoneSeats.seats : []

  return (
    <div className="wla-save-panel">
      <p className="wla-hint">
        사용자 입력·보정값은 저장 요청에만 사용되며 위 원본 AI 분석 결과를 덮어쓰지 않습니다. 실제 입차 날짜와 시각을 직접 확인해 입력해 주세요.
      </p>

      {zoneSeats?.status === 'error' && (
        <p className="wla-alert" role="alert">
          구역 주차면 목록 조회 실패: {zoneSeats.error}{' '}
          <button type="button" className="wla-link" onClick={onRetrySeats}>다시 조회</button>
        </p>
      )}

      <div className="wla-tablewrap">
        <table className="wla-table wla-table--save">
          <thead>
            <tr>
              <th>차량 분석 ID</th>
              <th>번호판 확인·입력</th>
              <th>실제 구역 주차면</th>
              <th>실제 입차 시각</th>
              <th>저장 상태 · 실행</th>
            </tr>
          </thead>
          <tbody>
            {resultRows.map((row) => {
              const id = row.analysisVehicleId
              const draft = rowDrafts[id] ?? {
                plateNumber: row.plate ?? '',
                seatId: row.seatIds.length === 1 ? String(row.seatIds[0]) : '',
                entryTime: '',
                saving: false,
                error: '',
              }
              const savedRecord = row.record
              const isSaved = Boolean(savedRecord) || row.saveStatus === 'SAVED' || row.saveStatus === 'UPDATED'
              const blockedBySpring = !isSaved && row.canSave === false
              const disabledInputs = isSaved || blockedBySpring || draft.saving

              return (
                <tr key={id} data-save-row={id}>
                  <td>
                    <strong className="wla-mono">{id}</strong>
                    <span className="wla-submeta wla-mono">v{row.version}</span>
                  </td>
                  <td>
                    {isSaved ? (
                      <strong className="wla-mono">{savedRecord?.plateNumber ?? draft.plateNumber ?? '-'}</strong>
                    ) : (
                      <input
                        type="text"
                        className="wla-input"
                        value={draft.plateNumber}
                        placeholder="예: 123가4567"
                        disabled={disabledInputs}
                        aria-label={`${id} 번호판 입력`}
                        onChange={(event) => onChangeDraft(id, 'plateNumber', event.target.value)}
                      />
                    )}
                  </td>
                  <td>
                    {isSaved ? (
                      <span>
                        <strong>{savedRecord?.seatNo ?? row.seatNos[0] ?? '-'}</strong>
                        {savedRecord?.seatId != null && (
                          <span className="wla-submeta wla-mono">seat_id: {savedRecord.seatId}</span>
                        )}
                      </span>
                    ) : (
                      <select
                        className="wla-input"
                        value={draft.seatId}
                        disabled={disabledInputs || zoneSeats?.status === 'loading'}
                        aria-label={`${id} 주차면 선택`}
                        onChange={(event) => onChangeDraft(id, 'seatId', event.target.value)}
                      >
                        <option value="">
                          {zoneSeats?.status === 'loading' ? '주차면 불러오는 중…' : '주차면 선택'}
                        </option>
                        {seats.map((seat) => (
                          <option
                            key={seat.seatId}
                            value={String(seat.seatId)}
                            disabled={seat.active === false}
                          >
                            {seat.seatNo} (ID: {seat.seatId}){seat.active === false ? ' · 사용 중지' : ''}
                          </option>
                        ))}
                        {draft.seatId && !seats.some((seat) => String(seat.seatId) === String(draft.seatId)) && (
                          <option value={draft.seatId}>
                            {row.seatNos[0] ? `${row.seatNos[0]} (ID: ${draft.seatId})` : `seat_id: ${draft.seatId}`}
                          </option>
                        )}
                      </select>
                    )}
                  </td>
                  <td>
                    {isSaved ? (
                      <span className="wla-mono">{formatSavedEntryTime(savedRecord?.entryTime ?? draft.entryTime)}</span>
                    ) : (
                      <input
                        type="datetime-local"
                        step="1"
                        className="wla-input"
                        value={draft.entryTime}
                        disabled={disabledInputs}
                        aria-label={`${id} 실제 입차 시각`}
                        onChange={(event) => onChangeDraft(id, 'entryTime', event.target.value)}
                      />
                    )}
                  </td>
                  <td>
                    <div className="wla-save-cell">
                      {isSaved ? (
                        <>
                          <span className="wla-pill wla-pill--ok">저장 완료</span>
                          {savedRecord?.recordId != null && (
                            <span className="wla-submeta wla-mono">기록 ID: {savedRecord.recordId}</span>
                          )}
                        </>
                      ) : (
                        <button
                          type="button"
                          className="wla-btn wla-btn--save"
                          disabled={disabledInputs}
                          onClick={() => onSaveRow(id)}
                        >
                          {draft.saving ? '저장 중…' : '저장'}
                        </button>
                      )}
                      {blockedBySpring && (
                        <span className="wla-block-reason">
                          {row.saveBlockReason || 'Spring 저장 조건 미충족'}
                        </span>
                      )}
                      {draft.error && (
                        <span className="wla-row-error" role="alert">{draft.error}</span>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/* ───────── C. 분석 영상 생성·다운로드 (서버 렌더링 MP4) ───────── */

const EXPORT_STATUS_META = {
  IDLE: { label: '대기', tone: 'muted' },
  REQUESTING: { label: '생성 중', tone: 'run' },
  QUEUED: { label: '생성 중', tone: 'run' },
  RENDERING: { label: '생성 중', tone: 'run' },
  READY: { label: '완료', tone: 'ok' },
  FAILED: { label: '실패', tone: 'bad' },
  EXPIRED: { label: '만료', tone: 'warn' },
}

export function LiveAnalysisExportPanel({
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
    detailText = '분석이 완료되었습니다. 필요할 때 ‘분석 영상 생성’ 버튼을 눌러 서버 렌더링 MP4를 생성하세요.'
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
    <div className="wla-export" data-export-status={status}>
      <div className="wla-export__row">
        <div className="wla-export__info">
          <div className="wla-export__status-line">
            <span className={`wla-pill wla-pill--${statusMeta.tone}`} role="status">
              {statusMeta.label}
            </span>
            {sameSession && exportState.exportId && (
              <span className="wla-mono wla-export__id">export_id: {exportState.exportId}</span>
            )}
          </div>
          <p className="wla-export__desc">{detailText}</p>
          {isGenerating && progress !== null && (
            <div className="wla-export__progress">
              <progress className="wla-progress-bar" value={progress} max={100} aria-label="분석 영상 생성 진행률" />
              <span className="wla-mono">{progress}%</span>
            </div>
          )}
        </div>

        <div className="wla-export__actions">
          {!isReady && (
            <button
              type="button"
              className="wla-btn wla-btn--primary"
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
              className="wla-btn wla-btn--save"
              disabled={Boolean(exportState.downloading)}
              onClick={onDownloadExport}
            >
              {exportState.downloading ? '다운로드 중…' : 'MP4 다운로드'}
            </button>
          )}
        </div>
      </div>

      {sameSession && status === 'FAILED' && exportState.errorMessage && (
        <p className="wla-alert" role="alert">
          {exportState.errorCode ? `[${exportState.errorCode}] ` : ''}
          {exportState.errorMessage}
        </p>
      )}
      {sameSession && status === 'EXPIRED' && (
        <p className="wla-notice" role="status">
          {exportState.errorMessage || '분석 영상이 만료되었습니다. ‘분석 영상 다시 생성’을 눌러 새로 생성해 주세요.'}
        </p>
      )}
      {sameSession && exportState.downloadError && (
        <p className="wla-alert" role="alert">{exportState.downloadError}</p>
      )}
    </div>
  )
}

/* ───────── 메인 페이지 ───────── */

export default function WookLiveAnalysisPage() {
  const snapshot = useSyncExternalStore(
    wookLiveAnalysisStore.subscribe,
    wookLiveAnalysisStore.getSnapshot,
    wookLiveAnalysisStore.getSnapshot,
  )
  const { admin } = useCurrentAdmin()
  const { branch, floors, error: floorError, reload: reloadFloors } = useOccupancyFloors()
  const [zoneListState, setZoneListState] = useState({ floorId: '', items: null, error: '' })

  const adminId = admin?.adminId ?? admin?.id ?? admin?.loginId ?? null
  const branchId = admin?.branchId ?? branch?.branchId ?? null

  const {
    selection,
    files,
    zoneSeats,
    phase,
    session,
    timelineSessionId,
    timelineDurationMs,
    rowDrafts,
    exportState,
    sync,
    cancel,
    inputError,
    errorCode,
    errorMessage: storeErrorMessage,
    busy,
  } = snapshot

  // 진입·복귀·새로고침 시 현재 관리자·지점의 최근 세션을 서버에서 복원합니다.
  useEffect(() => {
    if (adminId == null || branchId == null) return
    void wookLiveAnalysisStore.syncWithServer({ adminId, branchId })
  }, [adminId, branchId])

  // 선택한 층의 구역 목록 조회 (기존 API 사용)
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

  // 복원된 세션에 zoneId만 있고 floorId가 비어 있으면 해당 층을 찾아 선택을 복원합니다.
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
            wookLiveAnalysisStore.setSelection({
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

  // 구역 선택 또는 세션 복원 시 실제 구역 주차면 조회
  const targetSeatZoneId = session?.zoneId ?? selection.zoneId
  useParkingDbSync(useCallback(() => {
    if (!targetSeatZoneId) return
    return wookLiveAnalysisStore.loadZoneSeats(targetSeatZoneId, { force: true })
  }, [targetSeatZoneId]))

  // 페이지 복귀 시 진행 중이던 MP4 생성 폴링 재개, 이탈 시 폴링만 정리(분석 작업은 취소하지 않음)
  useEffect(() => {
    wookLiveAnalysisStore.resumeExportPolling()
    return () => {
      wookLiveAnalysisStore.stopExportPolling()
    }
  }, [session?.sessionId])

  const getSavedPlayback = useCallback((sid) => wookLiveAnalysisStore.getPlaybackState(sid), [])
  const recordPlayback = useCallback((sid, patch) => wookLiveAnalysisStore.recordPlaybackState(sid, patch), [])

  const zones = zoneListState.floorId === selection.floorId ? zoneListState.items : null
  const isRunning = phase === 'uploading' || phase === 'running' || phase === 'loading_playback'
  const locked = busy || cancel.pending
  const canStart = !locked && Boolean(selection.floorId && selection.zoneId && files.plate && files.parking)

  const timeline = phase === 'ready' && session?.sessionId && timelineSessionId === session.sessionId
    ? wookLiveAnalysisStore.getTimeline(session.sessionId)
    : null

  const statusInfo = deriveLiveAnalysisStatus({
    phase,
    session,
    errorMessage: storeErrorMessage,
  })

  const queueTotal = session?.plateQueueTotal ?? 0
  const queueConsumed = session?.plateQueueConsumed ?? 0

  function handleStart() {
    void wookLiveAnalysisStore.startAnalysis({
      adminId,
      branchId,
      floorId: selection.floorId,
      zoneId: selection.zoneId,
    })
  }

  return (
    <div className="wla">
      <header className="wla-top">
        <div>
          <p className="wla-eyebrow">LIVE ANALYSIS · TIMELINE PLAYBACK</p>
          <h1>실시간 분석</h1>
        </div>
        <div className="wla-top__status">
          <span className={`wla-pill wla-pill--${statusInfo.tone}`} role="status">
            {statusInfo.label}
          </span>
          {(queueTotal > 0 || queueConsumed > 0) && (
            <span className="wla-queue-pill" aria-label="번호판 큐 현황">
              번호판 큐 <strong>사용 {queueConsumed}</strong> / 전체 {queueTotal}
            </span>
          )}
        </div>
      </header>

      {sync.notice && <p className="wla-notice" role="status">{sync.notice}</p>}
      {cancel.error && <p className="wla-alert" role="alert">{cancel.error}</p>}

      <div className="wla-layout">
        <aside className="wla-panel wla-sidebar">
          <h2>분석 설정</h2>
          <p className="wla-branch">
            담당 지점: <strong>{branch?.name ?? (floorError ? '확인 실패' : '확인 중…')}</strong>
          </p>

          {floorError && (
            <p className="wla-alert" role="alert">
              층 목록 조회 실패: {floorError}{' '}
              <button type="button" className="wla-link" onClick={reloadFloors}>다시 시도</button>
            </p>
          )}

          <label className="wla-field">
            <span>층</span>
            <select
              value={selection.floorId}
              disabled={locked || !floors}
              onChange={(event) => wookLiveAnalysisStore.setSelection({ floorId: event.target.value, zoneId: '' })}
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

          <label className="wla-field">
            <span>주차구역</span>
            <select
              value={selection.zoneId}
              disabled={locked || !selection.floorId || !zones}
              onChange={(event) => wookLiveAnalysisStore.setSelection({ zoneId: event.target.value })}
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
            <p className="wla-alert" role="alert">구역 조회 실패: {zoneListState.error}</p>
          )}

          <div className="wla-file">
            <label htmlFor="wla-plate-video" className="wla-file__label">번호판 영상</label>
            <input
              id="wla-plate-video"
              type="file"
              accept="video/*"
              disabled={locked}
              onChange={(event) => wookLiveAnalysisStore.setVideoFile('plate', event.target.files?.[0] ?? null)}
            />
            {files.plate ? (
              <p className="wla-file__meta">
                <strong>{files.plate.name}</strong> · {formatFileSize(files.plate.size)}
              </p>
            ) : (
              <p className="wla-file__meta">선택된 파일 없음</p>
            )}
          </div>

          <div className="wla-file">
            <label htmlFor="wla-parking-video" className="wla-file__label">주차 영상</label>
            <input
              id="wla-parking-video"
              type="file"
              accept="video/*"
              disabled={locked}
              onChange={(event) => wookLiveAnalysisStore.setVideoFile('parking', event.target.files?.[0] ?? null)}
            />
            {files.parking ? (
              <p className="wla-file__meta">
                <strong>{files.parking.name}</strong> · {formatFileSize(files.parking.size)}
              </p>
            ) : (
              <p className="wla-file__meta">선택된 파일 없음</p>
            )}
          </div>

          {inputError && <p className="wla-alert" role="alert">{inputError}</p>}

          <div className="wla-actions">
            <button
              type="button"
              className="wla-btn wla-btn--primary"
              disabled={!canStart}
              onClick={handleStart}
            >
              {phase === 'uploading'
                ? '업로드 중…'
                : isRunning
                  ? statusInfo.label
                  : '분석 시작'}
            </button>
            <button
              type="button"
              className="wla-btn wla-btn--stop"
              disabled={!isRunning || cancel.pending}
              onClick={() => void wookLiveAnalysisStore.cancelAnalysis()}
            >
              {cancel.pending ? '중지 요청 중…' : '분석 중지'}
            </button>
          </div>

          <div className="wla-status-card" aria-label="실시간 분석 상태 요약">
            <div className="wla-status-card__row">
              <span>분석 상태</span>
              <span className={`wla-pill wla-pill--${statusInfo.tone}`}>{statusInfo.label}</span>
            </div>
            <p className="wla-status-card__desc">{statusInfo.detail}</p>
            {statusInfo.progressText && (
              <p className="wla-mono wla-progress-caption">{statusInfo.progressText}</p>
            )}
            {session?.sessionId && (
              <div className="wla-status-card__row">
                <span>세션 ID</span>
                <span className="wla-mono wla-session-id">{session.sessionId}</span>
              </div>
            )}
          </div>

          <p className="wla-hint">
            분석 중 다른 메뉴로 이동해도 서버 분석은 계속 진행되며, 복귀 시 최근 세션과 재생 위치를 다시 불러옵니다.
          </p>
        </aside>

        <section className="wla-main">
          <div className="wla-panel wla-stage-panel">
            <div className="wla-stage-panel__head">
              <h2>주차 영상 재생 · 오버레이</h2>
              <div className="wla-legend" aria-label="오버레이 색상 안내">
                <span><i className="wla-dot is-track" />추적 ID</span>
                <span><i className="wla-dot is-plate" />번호판 매칭</span>
                <span><i className="wla-dot is-parked" />주차 완료</span>
                <span><i className="wla-dot is-wrong" />오주차</span>
              </div>
            </div>

            {(phase === 'error' || phase === 'expired') && (
              <div className="wla-alert wla-alert--banner" role="alert">
                <strong>
                  {phase === 'expired' ? '세션 보관 만료' : '실시간 분석 오류'}
                  {errorCode ? ` (${errorCode})` : ''}
                </strong>
                <p>{storeErrorMessage || statusInfo.detail}</p>
              </div>
            )}

            <WookLiveVideoPlayer
              sessionId={session?.sessionId ?? null}
              mediaUrl={session?.mediaUrl ?? null}
              phase={phase}
              durationMs={timelineDurationMs || session?.durationMs || 0}
              statusInfo={statusInfo}
              timeline={timeline}
              getSavedPlayback={getSavedPlayback}
              onRecordPlayback={recordPlayback}
            />
          </div>

          <div className="wla-panel">
            <div className="wla-panel__head">
              <h2>차량 분석 결과</h2>
              <span className="wla-hint">서버가 반환한 원본 AI 분석 결과</span>
            </div>
            <LiveAnalysisResultsPanel
              resultRows={session?.resultRows ?? []}
              sessionCompleted={session?.status === 'COMPLETED'}
            />
          </div>

          <div className="wla-panel">
            <div className="wla-panel__head">
              <h2>주차 기록 저장</h2>
              <span className="wla-hint">차량별 확인 후 수동 저장 (자동 저장 없음)</span>
            </div>
            <LiveAnalysisSavePanel
              session={session}
              rowDrafts={rowDrafts}
              zoneSeats={zoneSeats}
              onChangeDraft={(vehicleId, field, value) => wookLiveAnalysisStore.updateRowDraft(vehicleId, field, value)}
              onSaveRow={(vehicleId) => void wookLiveAnalysisStore.saveVehicleRow(vehicleId)}
              onRetrySeats={() => void wookLiveAnalysisStore.loadZoneSeats(targetSeatZoneId, { force: true })}
            />
          </div>

          <div className="wla-panel">
            <div className="wla-panel__head">
              <h2>분석 영상 생성·다운로드</h2>
              <span className="wla-hint">전체 분석 완료 후 서버가 생성한 분석 MP4만 다운로드 (원본 영상과 구분 · 자동 생성 없음)</span>
            </div>
            <LiveAnalysisExportPanel
              session={session}
              exportState={exportState}
              onRequestExport={() => void wookLiveAnalysisStore.requestAnalysisExport()}
              onDownloadExport={() => void wookLiveAnalysisStore.downloadAnalysisExport()}
            />
          </div>
        </section>
      </div>
    </div>
  )
}
