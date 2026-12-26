import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import useCurrentAdmin from '../hooks/useCurrentAdmin.js'
import {
  canExecuteNagagiExit,
  formatNagagiDateTime,
  formatNagagiFileSize,
  formatNagagiMinutes,
  formatNagagiVideoTime,
  formatNagagiWon,
  getNagagiAnalysisStatusLabel,
  getNagagiExitBlockMessage,
  getNagagiPaymentStateLabel,
  getNagagiPushStatusLabel,
  getNagagiRecognitionStatusLabel,
  getNagagiRecordStatusLabel,
  isNagagiSessionActive,
} from '../api/nagagiApi.js'
import { nagagiStore } from '../stores/nagagiStore.js'
import './NagagiPage.css'

function getStatusBadgeClass(status) {
  switch (status) {
    case 'COMPLETED':
    case 'DONE':
    case 'EXITED':
    case 'PAID':
    case 'FREE':
    case 'CONFIRMED':
    case 'ACCEPTED':
      return 'ngg-badge ngg-badge--ok'
    case 'UPLOADING':
    case 'QUEUED':
    case 'PENDING':
    case 'STARTED':
    case 'RUNNING':
    case 'ANALYZING':
    case 'PROCESSING':
    case 'IN_PROGRESS':
    case 'EXITING':
      return 'ngg-badge ngg-badge--run'
    case 'FAILED':
    case 'ERROR':
    case 'UNPAID':
    case 'UNREADABLE':
      return 'ngg-badge ngg-badge--bad'
    case 'CANCELED':
    case 'NO_MEMBER':
    case 'NO_DEVICE':
    case 'UNKNOWN':
    case 'PARKED':
    case 'ENTERED':
      return 'ngg-badge ngg-badge--warn'
    default:
      return 'ngg-badge ngg-badge--muted'
  }
}

function getErrorBannerTitle(errorKind) {
  switch (errorKind) {
    case 'auth_expired':
      return '인증 만료'
    case 'session_expired':
      return '세션 만료'
    case 'network':
      return '네트워크 통신 오류'
    case 'unavailable':
      return '서버 API 미연결'
    case 'validation':
      return '입력 확인'
    default:
      return '오류'
  }
}

export function NagagiVideoPlayer({
  mediaUrl,
  sessionId,
  initialPlaybackTimeMs = 0,
  seekTargetMs = null,
  seekNonce = 0,
  onPlaybackChange,
}) {
  const videoRef = useRef(null)
  const restoredSessionRef = useRef(null)

  useEffect(() => {
    const video = videoRef.current
    if (!video || seekTargetMs == null || !Number.isFinite(Number(seekTargetMs))) return
    const seconds = Math.max(0, Number(seekTargetMs) / 1000)
    if (video.readyState >= 1) {
      video.currentTime = seconds
    }
  }, [seekTargetMs, seekNonce])

  function handleLoadedMetadata(event) {
    const video = event.currentTarget
    if (sessionId && restoredSessionRef.current !== sessionId) {
      restoredSessionRef.current = sessionId
      if (initialPlaybackTimeMs > 0) {
        const targetSec = initialPlaybackTimeMs / 1000
        if (!Number.isFinite(video.duration) || targetSec < video.duration) {
          video.currentTime = targetSec
        }
      }
    }
  }

  function emitPlayback(event) {
    if (typeof onPlaybackChange !== 'function') return
    const video = event.currentTarget
    onPlaybackChange({
      playbackTimeMs: Math.max(0, Math.floor((video.currentTime || 0) * 1000)),
      paused: Boolean(video.paused),
    })
  }

  if (!mediaUrl) {
    return (
      <div className="ngg-player ngg-player--empty">
        <p className="ngg-player__placeholder">
          출구 영상을 선택하고 분석을 시작하면 서버에 보관된 원본 영상을 재생·탐색할 수 있습니다.
        </p>
      </div>
    )
  }

  return (
    <div className="ngg-player">
      <video
        ref={videoRef}
        key={mediaUrl}
        className="ngg-player__video"
        src={mediaUrl}
        controls
        preload="metadata"
        playsInline
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={emitPlayback}
        onPause={emitPlayback}
        onPlay={emitPlayback}
        onSeeked={emitPlayback}
      />
    </div>
  )
}

export function NagagiDetectionTable({
  detections = [],
  exitingIds = [],
  rowErrors = {},
  onExitDetection,
  onSeekVideo,
}) {
  if (!detections.length) {
    return (
      <div className="ngg-empty">
        인식된 출구 차량 결과가 아직 없습니다. 분석이 진행되면 차량별 번호판과 서버 산정 요금이 순차적으로 표시됩니다.
      </div>
    )
  }

  return (
    <div className="ngg-table-wrap">
      <table className="ngg-table">
        <thead>
          <tr>
            <th>번호판</th>
            <th>인식 시각</th>
            <th>입차 시각</th>
            <th>주차 시간</th>
            <th className="ngg-num">산정 요금</th>
            <th className="ngg-num">기결제 금액</th>
            <th className="ngg-num">남은 금액</th>
            <th>주차 상태</th>
            <th>결제 상태</th>
            <th>알림 상태</th>
            <th>출차 처리</th>
            <th>처리 불가 사유</th>
          </tr>
        </thead>
        <tbody>
          {detections.map((item) => {
            const isExiting = exitingIds.includes(item.detectionId)
            const canExit = canExecuteNagagiExit(item)
            const rowError = rowErrors[item.detectionId] || null
            const blockMessage = rowError || (canExit ? '' : getNagagiExitBlockMessage(item))

            return (
              <tr key={item.detectionId} data-detection-id={item.detectionId}>
                <td>
                  <div className="ngg-plate-cell">
                    <strong className="ngg-plate-number">
                      {item.plateNumber || '판독 불가'}
                    </strong>
                    <div className="ngg-sub-row">
                      <span className={getStatusBadgeClass(item.recognitionStatus)}>
                        {getNagagiRecognitionStatusLabel(item.recognitionStatus)}
                      </span>
                      {item.videoTimeMs != null && (
                        typeof onSeekVideo === 'function' ? (
                          <button
                            type="button"
                            className="ngg-time-link"
                            onClick={() => onSeekVideo(item.videoTimeMs)}
                            title="영상의 해당 시점으로 이동"
                          >
                            {formatNagagiVideoTime(item.videoTimeMs)}
                          </button>
                        ) : (
                          <span className="ngg-mono">{formatNagagiVideoTime(item.videoTimeMs)}</span>
                        )
                      )}
                    </div>
                  </div>
                </td>
                <td className="ngg-mono">{formatNagagiDateTime(item.recognizedAt)}</td>
                <td className="ngg-mono">{formatNagagiDateTime(item.entryTime)}</td>
                <td>{formatNagagiMinutes(item.parkedMinutes, item.freeMinutes)}</td>
                <td className="ngg-num ngg-mono">{formatNagagiWon(item.totalFee)}</td>
                <td className="ngg-num ngg-mono">{formatNagagiWon(item.paidAmount)}</td>
                <td className="ngg-num ngg-mono">
                  <strong>{formatNagagiWon(item.amountDue)}</strong>
                </td>
                <td>
                  <div className="ngg-status-cell">
                    <span className={getStatusBadgeClass(item.recordStatus)}>
                      {getNagagiRecordStatusLabel(item.recordStatus)}
                    </span>
                    {item.exitTime && (
                      <span className="ngg-sub-text ngg-mono">
                        {formatNagagiDateTime(item.exitTime)}
                      </span>
                    )}
                  </div>
                </td>
                <td>
                  <span className={getStatusBadgeClass(item.paymentState)}>
                    {getNagagiPaymentStateLabel(item.paymentState)}
                  </span>
                </td>
                <td>
                  <span className={getStatusBadgeClass(item.pushStatus)}>
                    {getNagagiPushStatusLabel(item.pushStatus)}
                  </span>
                </td>
                <td>
                  <button
                    type="button"
                    className="ngg-btn ngg-btn--exit"
                    disabled={!canExit || isExiting}
                    onClick={() => onExitDetection?.(item.detectionId)}
                  >
                    {isExiting ? '처리 중...' : '출차 처리'}
                  </button>
                </td>
                <td>
                  {rowError ? (
                    <span className="ngg-reason ngg-reason--error">{rowError}</span>
                  ) : blockMessage ? (
                    <span className="ngg-reason">{blockMessage}</span>
                  ) : (
                    <span className="ngg-reason ngg-reason--ready">
                      {item.paymentState === 'UNPAID' ? '미정산 상태에서도 출차 처리 가능' : '처리 가능'}
                    </span>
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

export default function NagagiPage() {
  const { admin, branch, error: adminError } = useCurrentAdmin()
  const snapshot = useSyncExternalStore(
    nagagiStore.subscribe,
    nagagiStore.getSnapshot,
    nagagiStore.getSnapshot,
  )

  const [selectedFile, setSelectedFile] = useState(null)
  const [seekRequest, setSeekRequest] = useState({ ms: null, nonce: 0 })
  const fileInputRef = useRef(null)

  const adminId = admin?.adminId ?? admin?.id ?? admin?.loginId ?? ''
  const branchId = branch?.branchId ?? admin?.branchId ?? ''
  const branchName = branch?.branchName ?? branch?.name ?? ''

  useEffect(() => {
    nagagiStore.attachPage({ adminId, branchId })
    return () => {
      // unmount 시에는 구독/완료 후 상태 폴링 타이머만 정리한다.
      // 업로드·스트림·분석은 취소하지 않는다.
      nagagiStore.detachPage()
    }
  }, [adminId, branchId])

  const isActive = snapshot.uploading || isNagagiSessionActive(snapshot.analysisStatus)
  const canStart = Boolean(selectedFile) && !isActive && !snapshot.canceling
  const canCancel = Boolean(snapshot.sessionId)
    && isNagagiSessionActive(snapshot.analysisStatus)
    && !snapshot.uploading
    && !snapshot.canceling

  const progressPercent = snapshot.progress != null ? Math.round(snapshot.progress) : null
  const savedPlayback = nagagiStore.getPlaybackState()

  function handleFileChange(event) {
    const file = event.target.files?.[0] ?? null
    setSelectedFile(file)
    if (snapshot.errorKind === 'validation') {
      nagagiStore.clearError()
    }
  }

  async function handleStartClick() {
    if (!selectedFile || !canStart) return
    await nagagiStore.startAnalysis(selectedFile)
  }

  async function handleCancelClick() {
    if (!canCancel) return
    await nagagiStore.cancelAnalysis()
  }

  async function handleManualRefresh() {
    if (!snapshot.sessionId) {
      await nagagiStore.syncWithServer({ adminId, branchId })
      return
    }
    await nagagiStore.refreshSessionStatus(snapshot.sessionId, { silent: false })
  }

  function handleSeekVideo(videoTimeMs) {
    setSeekRequest((prev) => ({ ms: videoTimeMs, nonce: prev.nonce + 1 }))
  }

  const displayFileName = selectedFile?.name || snapshot.selectedFileName
  const displayFileSize = selectedFile?.size || snapshot.selectedFileSize

  return (
    <div className="ngg">
      <header className="ngg-top">
        <div>
          <p className="ngg-eyebrow">EXIT GATE PLATE &amp; FEE</p>
          <h1>출차 번호판 인식</h1>
          <p className="ngg-lead">
            출구 번호판 영상을 분석해 서버 기준 주차 요금과 정산 알림 상태를 확인하고, 출차 중(EXITING) 차량의 최종 출차를 처리합니다.
          </p>
        </div>

        <div className="ngg-top__status">
          {branchName && (
            <span className="ngg-chip">
              담당 지점: <strong>{branchName}</strong>
            </span>
          )}
          <span className={getStatusBadgeClass(snapshot.analysisStatus)}>
            {getNagagiAnalysisStatusLabel(snapshot.analysisStatus)}
          </span>
          {snapshot.streamConnected && (
            <span className="ngg-badge ngg-badge--run">실시간 수신 중</span>
          )}
          {snapshot.reconnecting && (
            <span className="ngg-badge ngg-badge--warn">재연결 중...</span>
          )}
          {snapshot.statusWatching && (
            <span className="ngg-badge ngg-badge--muted">미출차 상태 자동 갱신 중</span>
          )}
        </div>
      </header>

      {adminError && (
        <div className="ngg-alert ngg-alert--warn" role="alert">
          <strong>관리자 정보 확인 필요</strong>
          <span>{adminError}</span>
        </div>
      )}

      {snapshot.error && (
        <div
          className={`ngg-alert ${
            snapshot.errorKind === 'auth_expired' || snapshot.errorKind === 'session_expired'
              ? 'ngg-alert--warn'
              : 'ngg-alert--error'
          }`}
          role="alert"
        >
          <div>
            <strong>{getErrorBannerTitle(snapshot.errorKind)}</strong>
            <span>{snapshot.error}</span>
          </div>
          <button
            type="button"
            className="ngg-btn ngg-btn--ghost"
            onClick={() => nagagiStore.clearError()}
          >
            닫기
          </button>
        </div>
      )}

      <div className="ngg-layout">
        <aside className="ngg-panel ngg-controls">
          <div className="ngg-panel__head">
            <h2>출구 영상 업로드</h2>
            {snapshot.sessionId && (
              <span className="ngg-mono ngg-session-id" title={snapshot.sessionId}>
                세션 {snapshot.sessionId.slice(0, 12)}
              </span>
            )}
          </div>

          <label className="ngg-file">
            <span className="ngg-file__label">출구 번호판 영상 선택</span>
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*"
              disabled={isActive}
              onChange={handleFileChange}
            />
            {displayFileName ? (
              <span className="ngg-file__meta">
                {displayFileName}
                {displayFileSize > 0 ? ` (${formatNagagiFileSize(displayFileSize)})` : ''}
              </span>
            ) : (
              <span className="ngg-file__meta">선택된 영상 파일이 없습니다.</span>
            )}
          </label>

          <div className="ngg-actions">
            <button
              type="button"
              className="ngg-btn ngg-btn--primary"
              disabled={!canStart}
              onClick={handleStartClick}
            >
              {snapshot.uploading ? '업로드 중...' : '분석 시작'}
            </button>
            <button
              type="button"
              className="ngg-btn ngg-btn--danger"
              disabled={!canCancel}
              onClick={handleCancelClick}
            >
              {snapshot.canceling ? '중단 요청 중...' : '분석 중단'}
            </button>
          </div>

          <section className="ngg-progress-box" aria-label="분석 진행 상태">
            <div className="ngg-progress-box__row">
              <span>진행 상태</span>
              <strong>{getNagagiAnalysisStatusLabel(snapshot.analysisStatus)}</strong>
            </div>
            <div className="ngg-progress-box__row">
              <span>진행률</span>
              <span className="ngg-mono">
                {progressPercent != null ? `${progressPercent}%` : '-'}
              </span>
            </div>
            <div
              className="ngg-progress-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent ?? 0}
            >
              <div
                className="ngg-progress-bar__fill"
                style={{ width: `${progressPercent ?? 0}%` }}
              />
            </div>
            <div className="ngg-progress-box__meta">
              <span>인식 차량 {snapshot.detections.length}건</span>
              <span>마지막 이벤트 #{snapshot.lastSeq}</span>
            </div>
          </section>

          <ul className="ngg-notes">
            <li>요금은 번호판 확정 이벤트를 서버가 최초 수신한 시각 기준으로 산정됩니다.</li>
            <li>출차 중(EXITING) 차량만 관리자가 출차 처리할 수 있으며, 미정산 차량도 출차 처리가 가능합니다.</li>
            <li>다른 페이지로 이동해도 진행 중인 분석은 중단되지 않으며 복귀 시 이어서 표시됩니다.</li>
          </ul>
        </aside>

        <main className="ngg-main">
          <section className="ngg-panel">
            <div className="ngg-panel__head">
              <h2>원본 출구 영상</h2>
              <button
                type="button"
                className="ngg-btn ngg-btn--ghost"
                disabled={snapshot.syncing || snapshot.uploading}
                onClick={handleManualRefresh}
              >
                {snapshot.syncing ? '동기화 중...' : '최신 상태 새로고침'}
              </button>
            </div>
            <NagagiVideoPlayer
              mediaUrl={snapshot.mediaUrl}
              sessionId={snapshot.sessionId}
              initialPlaybackTimeMs={savedPlayback.playbackTimeMs}
              seekTargetMs={seekRequest.nonce > 0 ? seekRequest.ms : null}
              seekNonce={seekRequest.nonce}
              onPlaybackChange={(next) => nagagiStore.recordPlaybackState(next)}
            />
          </section>

          <section className="ngg-panel">
            <div className="ngg-panel__head">
              <h2>차량별 인식 · 요금 · 출차 처리</h2>
              <span className="ngg-panel__sub">
                앱 결제로 출차 완료된 차량은 서버 상태 조회 시 자동 반영됩니다.
              </span>
            </div>
            <NagagiDetectionTable
              detections={snapshot.detections}
              exitingIds={snapshot.exitingIds}
              rowErrors={snapshot.rowErrors}
              onExitDetection={(detectionId) => nagagiStore.exitDetection(detectionId)}
              onSeekVideo={snapshot.mediaUrl ? handleSeekVideo : undefined}
            />
          </section>
        </main>
      </div>
    </div>
  )
}
