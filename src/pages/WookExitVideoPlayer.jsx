import { useCallback, useEffect, useRef, useState } from 'react'
import { WOOK_EXIT_INITIAL_MISMATCH_MESSAGE } from '../api/wookExitApi.js'
import {
  WOOK_EXIT_TIMELINE_CONFIG,
  computeLivePlaybackDecision,
  formatExitTimeMs,
  renderWookExitOverlay,
} from '../stores/wookExitStore.js'
import { clearLiveOverlay } from './wookLiveOverlayRenderer.js'

function describeVideoError(videoElement) {
  const code = videoElement?.error?.code
  switch (code) {
    case 1:
      return '영상 재생이 중단되었습니다.'
    case 2:
      return '네트워크 오류로 출차 영상을 불러오지 못했습니다.'
    case 3:
      return '출차 영상 디코딩 중 오류가 발생했습니다.'
    case 4:
      return '출차 영상을 재생할 수 없습니다. 세션 보관 기간이 만료되었거나 로그인 세션이 해제되었을 수 있습니다.'
    default:
      return '출차 영상을 불러오는 중 오류가 발생했습니다.'
  }
}

/* ───────────── 출차 영상 + Canvas 플레이어 ───────────── */

export default function WookExitVideoPlayer({
  sessionId,
  mediaUrl,
  phase,
  durationMs = 0,
  analyzedUntilMs = 0,
  timelineRevision = 0,
  statusInfo,
  validationDetails = null,
  timeline,
  getSavedPlayback,
  onRecordPlayback,
}) {
  const stageRef = useRef(null)
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const timelineRef = useRef(timeline)
  const sessionIdRef = useRef(sessionId)
  const isLiveRef = useRef(phase === 'analyzing')
  const userPausedRef = useRef(false)
  const waitingForAnalysisRef = useRef(false)
  const getSavedPlaybackRef = useRef(getSavedPlayback)
  const onRecordPlaybackRef = useRef(onRecordPlayback)
  const lastHudSyncAtRef = useRef(0)
  const lastRecordAtRef = useRef(0)

  const [mediaMeta, setMediaMeta] = useState({ url: null, durationMs: 0, error: '' })
  const [hud, setHud] = useState({
    url: null,
    playbackTimeMs: 0,
    isPlaying: false,
    ended: false,
    waitingForAnalysis: false,
    playbackRate: 1.0,
  })

  const isLiveAnalyzing = phase === 'analyzing'
  const canRenderVideo = Boolean(
    mediaUrl
    && timeline
    && (phase === 'analyzing' || phase === 'ready' || ((phase === 'error' || phase === 'canceled') && timeline.frameCount > 0)),
  )

  useEffect(() => {
    timelineRef.current = timeline
  }, [timeline])

  useEffect(() => {
    sessionIdRef.current = sessionId
  }, [sessionId])

  useEffect(() => {
    isLiveRef.current = isLiveAnalyzing
  }, [isLiveAnalyzing])

  useEffect(() => {
    getSavedPlaybackRef.current = getSavedPlayback
  }, [getSavedPlayback])

  useEffect(() => {
    onRecordPlaybackRef.current = onRecordPlayback
  }, [onRecordPlayback])

  const drawAtTime = useCallback((timeMs) => {
    const video = videoRef.current
    const canvas = canvasRef.current
    const tl = timelineRef.current
    if (!video || !canvas || !tl) return null
    const renderState = tl.queryAt(timeMs)
    renderWookExitOverlay({
      canvas,
      containerWidth: video.clientWidth,
      containerHeight: video.clientHeight,
      mediaWidth: video.videoWidth,
      mediaHeight: video.videoHeight,
      devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      renderState,
    })
    return renderState
  }, [])

  const syncFrame = useCallback((rawTimeMs, { forceHud = false, forceRecord = false } = {}) => {
    const video = videoRef.current
    const tl = timelineRef.current
    if (!video || !tl) return

    let effectiveTimeMs = Math.max(0, rawTimeMs)
    const decision = computeLivePlaybackDecision({
      isLiveAnalyzing: isLiveRef.current,
      currentTimeMs: effectiveTimeMs,
      analyzedUntilMs: tl.analyzedUntilMs,
      frameCount: tl.frameCount,
      userPaused: userPausedRef.current,
      waitingForAnalysis: waitingForAnalysisRef.current,
    })

    if (decision.clampToMs !== null) {
      effectiveTimeMs = decision.clampToMs
      try {
        video.currentTime = effectiveTimeMs / 1000
      } catch {
        // 탐색 불가 시 현재 위치 유지
      }
    }

    if (video.playbackRate !== decision.playbackRate) {
      try {
        video.playbackRate = decision.playbackRate
      } catch {
        // 일부 환경에서 배속 변경 불가 시 기본 배속 유지
      }
    }

    waitingForAnalysisRef.current = decision.waitingForAnalysis
    if (decision.shouldPause && !video.paused) {
      video.pause()
    } else if (decision.shouldResume && video.paused && !userPausedRef.current && !video.ended) {
      void video.play().catch(() => {})
    }

    drawAtTime(effectiveTimeMs)

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const isPlaying = !video.paused && !video.ended
    const ended = Boolean(video.ended)
    const sid = sessionIdRef.current

    if (sid && (forceRecord || now - lastRecordAtRef.current >= 500)) {
      lastRecordAtRef.current = now
      onRecordPlaybackRef.current?.(sid, {
        timeMs: effectiveTimeMs,
        paused: !isPlaying,
        ended,
      })
    }

    const intervalElapsed = now - lastHudSyncAtRef.current >= WOOK_EXIT_TIMELINE_CONFIG.UI_SYNC_INTERVAL_MS
    setHud((prev) => {
      const sameUrl = prev.url === mediaUrl
      const discreteChanged = !sameUrl
        || prev.isPlaying !== isPlaying
        || prev.ended !== ended
        || prev.waitingForAnalysis !== decision.waitingForAnalysis
        || prev.playbackRate !== decision.playbackRate
      if (!forceHud && !discreteChanged && !intervalElapsed) return prev
      lastHudSyncAtRef.current = now
      return {
        url: mediaUrl,
        playbackTimeMs: effectiveTimeMs,
        isPlaying,
        ended,
        waitingForAnalysis: decision.waitingForAnalysis,
        playbackRate: decision.playbackRate,
      }
    })
  }, [drawAtTime, mediaUrl])

  // 새 분석 프레임/이벤트가 도착하거나 완료로 전환될 때 대기 중 재생 재개 및 오버레이 갱신
  useEffect(() => {
    const video = videoRef.current
    const tl = timelineRef.current
    if (!canRenderVideo || !video || !tl) return
    const currentMs = Math.max(0, video.currentTime * 1000)
    if (!isLiveAnalyzing) {
      waitingForAnalysisRef.current = false
      if (video.playbackRate !== 1.0) {
        try {
          video.playbackRate = 1.0
        } catch {
          // 무시
        }
      }
      drawAtTime(currentMs)
      return
    }
    const decision = computeLivePlaybackDecision({
      isLiveAnalyzing: true,
      currentTimeMs: currentMs,
      analyzedUntilMs: tl.analyzedUntilMs,
      frameCount: tl.frameCount,
      userPaused: userPausedRef.current,
      waitingForAnalysis: waitingForAnalysisRef.current,
    })
    waitingForAnalysisRef.current = decision.waitingForAnalysis
    if (decision.shouldResume && video.paused && !userPausedRef.current && !video.ended) {
      void video.play().catch(() => {})
    }
    drawAtTime(decision.clampToMs !== null ? decision.clampToMs : currentMs)
  }, [canRenderVideo, isLiveAnalyzing, timelineRevision, analyzedUntilMs, drawAtTime])

  // <video> 이벤트·requestVideoFrameCallback·ResizeObserver 바인딩 (unmount 시 서버 cancel 없음)
  useEffect(() => {
    const video = videoRef.current
    const stage = stageRef.current
    const canvas = canvasRef.current
    if (!canRenderVideo || !video || !mediaUrl) {
      clearLiveOverlay(canvas)
      return undefined
    }

    let active = true
    let rvfcId = null
    let rafId = null
    let restored = false
    waitingForAnalysisRef.current = false
    userPausedRef.current = false

    const currentTimeMs = () => Math.max(0, video.currentTime * 1000)

    const onLoadedMetadata = () => {
      if (!active) return
      const videoDurationMs = Number.isFinite(video.duration) && video.duration > 0
        ? Math.round(video.duration * 1000)
        : 0
      setMediaMeta({ url: mediaUrl, durationMs: videoDurationMs, error: '' })

      if (!restored && sessionIdRef.current) {
        restored = true
        const saved = getSavedPlaybackRef.current?.(sessionIdRef.current)
        const tl = timelineRef.current
        const upperLimit = isLiveRef.current
          ? (tl?.analyzedUntilMs ?? 0)
          : (videoDurationMs || tl?.durationMs || durationMs || 0)
        const targetMs = saved && Number.isFinite(saved.timeMs) && saved.timeMs > 0
          ? (upperLimit > 0 ? Math.min(saved.timeMs, upperLimit) : 0)
          : 0
        if (targetMs > 0) {
          try {
            video.currentTime = targetMs / 1000
          } catch {
            // 탐색 불가 시 0초 유지
          }
        }
        userPausedRef.current = Boolean(
          isLiveRef.current
            ? saved?.paused === true && saved?.timeMs > 0
            : saved?.paused !== false,
        )
        syncFrame(targetMs, { forceHud: true, forceRecord: false })

        const shouldAutoPlay = isLiveRef.current
          ? (!userPausedRef.current && (tl?.analyzedUntilMs ?? 0) - targetMs >= WOOK_EXIT_TIMELINE_CONFIG.LIVE_RESUME_BUFFER_MS)
          : (saved && saved.paused === false && !saved.ended && (upperLimit === 0 || targetMs < upperLimit))

        if (shouldAutoPlay) {
          void video.play().catch(() => {
            if (active && sessionIdRef.current) {
              onRecordPlaybackRef.current?.(sessionIdRef.current, { timeMs: targetMs, paused: true, ended: false })
            }
          })
        }
      } else {
        syncFrame(currentTimeMs(), { forceHud: true, forceRecord: false })
      }
    }

    const onPlay = () => {
      if (!active) return
      userPausedRef.current = false
      syncFrame(currentTimeMs(), { forceHud: true, forceRecord: true })
    }

    const onPause = () => {
      if (!active) return
      syncFrame(currentTimeMs(), { forceHud: true, forceRecord: true })
    }

    const onSeeking = () => {
      if (!active) return
      clearLiveOverlay(canvas)
      syncFrame(currentTimeMs(), { forceHud: true, forceRecord: false })
    }

    const onSeeked = () => {
      if (!active) return
      syncFrame(currentTimeMs(), { forceHud: true, forceRecord: true })
    }

    const onTimeUpdate = () => {
      if (!active) return
      syncFrame(currentTimeMs(), { forceHud: false, forceRecord: false })
    }

    const onEnded = () => {
      if (!active) return
      const endMs = Number.isFinite(video.duration) && video.duration > 0
        ? Math.round(video.duration * 1000)
        : currentTimeMs()
      syncFrame(endMs, { forceHud: true, forceRecord: true })
    }

    const onError = () => {
      if (!active) return
      clearLiveOverlay(canvas)
      setMediaMeta((prev) => ({
        ...prev,
        url: mediaUrl,
        error: describeVideoError(video),
      }))
    }

    video.addEventListener('loadedmetadata', onLoadedMetadata)
    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPause)
    video.addEventListener('seeking', onSeeking)
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('timeupdate', onTimeUpdate)
    video.addEventListener('ended', onEnded)
    video.addEventListener('error', onError)

    const supportsRVFC = typeof video.requestVideoFrameCallback === 'function'
    if (supportsRVFC) {
      const onVideoFrame = (_now, metadata) => {
        if (!active) return
        const mediaTimeMs = Number.isFinite(metadata?.mediaTime) && metadata.mediaTime >= 0
          ? metadata.mediaTime * 1000
          : currentTimeMs()
        syncFrame(mediaTimeMs, { forceHud: false, forceRecord: false })
        rvfcId = video.requestVideoFrameCallback(onVideoFrame)
      }
      rvfcId = video.requestVideoFrameCallback(onVideoFrame)
    } else if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const onRaf = () => {
        if (!active) return
        if (!video.paused && !video.ended) {
          syncFrame(currentTimeMs(), { forceHud: false, forceRecord: false })
        }
        rafId = window.requestAnimationFrame(onRaf)
      }
      rafId = window.requestAnimationFrame(onRaf)
    }

    let resizeObserver = null
    if (stage && typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        if (!active) return
        drawAtTime(currentTimeMs())
      })
      resizeObserver.observe(stage)
    }

    if (video.readyState >= 1) {
      onLoadedMetadata()
    }

    return () => {
      active = false
      // 페이지 이동 시 마지막 재생 위치만 저장하고 서버 cancel은 절대 호출하지 않습니다.
      if (sessionIdRef.current) {
        onRecordPlaybackRef.current?.(sessionIdRef.current, {
          timeMs: currentTimeMs(),
          paused: video.paused,
          ended: video.ended,
        })
      }
      if (rvfcId !== null && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(rvfcId)
      }
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId)
      }
      resizeObserver?.disconnect()
      video.removeEventListener('loadedmetadata', onLoadedMetadata)
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('seeking', onSeeking)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('timeupdate', onTimeUpdate)
      video.removeEventListener('ended', onEnded)
      video.removeEventListener('error', onError)
      video.pause()
      clearLiveOverlay(canvas)
    }
  }, [canRenderVideo, mediaUrl, durationMs, drawAtTime, syncFrame])

  const activeMeta = mediaMeta.url === mediaUrl
    ? mediaMeta
    : { url: mediaUrl, durationMs: 0, error: '' }
  const activeHud = hud.url === mediaUrl
    ? hud
    : { url: mediaUrl, playbackTimeMs: 0, isPlaying: false, ended: false, waitingForAnalysis: false, playbackRate: 1.0 }

  const effectiveDurationMs = activeMeta.durationMs || timeline?.durationMs || durationMs || analyzedUntilMs || 0
  const isUnfinalizedTimeline = Boolean(timeline && !timeline.finalized)
  const maxSeekableMs = isLiveAnalyzing || isUnfinalizedTimeline
    ? Math.max(0, analyzedUntilMs)
    : effectiveDurationMs
  const hasMediaError = Boolean(activeMeta.error)

  function seekTo(rawTargetMs) {
    const video = videoRef.current
    if (!video || !canRenderVideo || hasMediaError) return
    const upperMs = isLiveAnalyzing || isUnfinalizedTimeline ? maxSeekableMs : effectiveDurationMs
    const clampedMs = Math.max(0, upperMs > 0 ? Math.min(rawTargetMs, upperMs) : 0)

    clearLiveOverlay(canvasRef.current)
    try {
      video.currentTime = clampedMs / 1000
    } catch {
      return
    }
    drawAtTime(clampedMs)
    const endedNow = !isLiveAnalyzing && upperMs > 0 && clampedMs >= upperMs
    setHud((prev) => ({
      ...prev,
      url: mediaUrl,
      playbackTimeMs: clampedMs,
      isPlaying: !video.paused && !endedNow,
      ended: endedNow,
    }))
    if (sessionId) {
      onRecordPlayback?.(sessionId, {
        timeMs: clampedMs,
        paused: video.paused || endedNow,
        ended: endedNow,
      })
    }
  }

  function handleTogglePlayPause() {
    const video = videoRef.current
    if (!video || !canRenderVideo || hasMediaError) return

    if (video.ended || activeHud.ended) {
      userPausedRef.current = false
      clearLiveOverlay(canvasRef.current)
      video.currentTime = 0
      drawAtTime(0)
      void video.play().catch(() => {})
      if (sessionId) {
        onRecordPlayback?.(sessionId, { timeMs: 0, paused: false, ended: false })
      }
      return
    }

    if (video.paused) {
      userPausedRef.current = false
      if (isLiveAnalyzing) {
        const currentMs = Math.max(0, video.currentTime * 1000)
        if (analyzedUntilMs - currentMs <= WOOK_EXIT_TIMELINE_CONFIG.LIVE_PAUSE_MARGIN_MS) {
          waitingForAnalysisRef.current = true
          return
        }
      }
      void video.play().catch(() => {})
    } else {
      userPausedRef.current = true
      video.pause()
    }
  }

  function handleStep(deltaMs) {
    const video = videoRef.current
    if (!video || !canRenderVideo || hasMediaError) return
    const currentMs = Math.max(0, video.currentTime * 1000)
    seekTo(currentMs + deltaMs)
  }

  if (phase === 'validation_failed') {
    const mismatchList = Array.isArray(validationDetails?.mismatches) ? validationDetails.mismatches : []
    return (
      <div className="wex-player">
        <div className="wex-stage wex-stage--placeholder wex-stage--mismatch" role="alert">
          <div className="wex-placeholder">
            <span className="wex-pill wex-pill--bad">첫 화면 불일치</span>
            <p className="wex-mismatch-title">{WOOK_EXIT_INITIAL_MISMATCH_MESSAGE}</p>
            <p className="wex-placeholder__desc">
              {validationDetails?.summary
                || '선택한 구역의 현재 DB 점유 정보와 출차 영상 첫 프레임의 차량 배치가 일치하지 않아 분석을 중단했습니다. DB는 변경되지 않았습니다.'}
            </p>
            {mismatchList.length > 0 && (
              <ul className="wex-mismatch-stage-list" aria-label="주차면별 불일치 요약">
                {mismatchList.map((item, idx) => (
                  <li key={`${item.seatId ?? item.seatNo ?? idx}-${idx}`}>
                    <strong className="wex-mono">{item.seatNo ?? (item.seatId ? `seatId:${item.seatId}` : '주차면')}</strong>
                    <span>{item.reason || [item.dbStatus && `DB:${item.dbStatus}`, item.videoStatus && `영상:${item.videoStatus}`].filter(Boolean).join(' / ')}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    )
  }

  if (!canRenderVideo) {
    return (
      <div className="wex-player">
        <div className="wex-stage wex-stage--placeholder" role="status" aria-live="polite">
          <div className="wex-placeholder">
            <span className={`wex-pill wex-pill--${statusInfo?.tone ?? 'muted'}`}>
              {statusInfo?.label ?? '대기'}
            </span>
            <p className="wex-placeholder__desc">
              {statusInfo?.detail ?? '층·주차구역과 출차 영상을 선택한 뒤 분석 시작을 눌러 주세요.'}
            </p>
            {statusInfo?.progressText && (
              <div className="wex-placeholder__progress">
                <span className="wex-mono">{statusInfo.progressText}</span>
                {statusInfo.stagePercent !== null && (
                  <progress
                    className="wex-progress-bar"
                    value={statusInfo.stagePercent}
                    max={100}
                    aria-label="출차 분석 진행률"
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  const playButtonLabel = activeHud.ended
    ? '다시 재생'
    : activeHud.isPlaying
      ? '일시정지'
      : '재생'

  return (
    <div className="wex-player">
      <div className="wex-stage" ref={stageRef}>
        <video
          key={mediaUrl}
          ref={videoRef}
          className="wex-video"
          src={mediaUrl}
          playsInline
          preload="auto"
          aria-label="출차 분석 원본 영상"
        />
        <canvas ref={canvasRef} className="wex-canvas" aria-hidden="true" />
        {isLiveAnalyzing && (
          <div className="wex-live-badge" role="status">
            <span>
              {activeHud.waitingForAnalysis
                ? '분석 프레임 대기 중…'
                : `첫 화면 일치 · 추적 중 · ${activeHud.playbackRate}x`}
            </span>
            <span className="wex-mono">분석됨 {formatExitTimeMs(analyzedUntilMs)}</span>
          </div>
        )}
      </div>

      {hasMediaError && (
        <div className="wex-alert wex-alert--playback" role="alert">
          <strong>영상 재생 오류</strong>
          <p>{activeMeta.error}</p>
        </div>
      )}

      <div className="wex-controls" aria-label="출차 영상 재생 및 탐색">
        <div className="wex-controls__buttons">
          <button
            type="button"
            className="wex-btn wex-btn--play"
            disabled={hasMediaError}
            onClick={handleTogglePlayPause}
          >
            {playButtonLabel}
          </button>
          <button
            type="button"
            className="wex-btn wex-btn--seek"
            disabled={hasMediaError}
            onClick={() => handleStep(-WOOK_EXIT_TIMELINE_CONFIG.SEEK_STEP_MS)}
          >
            -5초
          </button>
          <button
            type="button"
            className="wex-btn wex-btn--seek"
            disabled={hasMediaError}
            onClick={() => handleStep(WOOK_EXIT_TIMELINE_CONFIG.SEEK_STEP_MS)}
          >
            +5초
          </button>
        </div>

        <div className="wex-seekbar">
          <input
            type="range"
            className="wex-range"
            min={0}
            max={Math.max(effectiveDurationMs, 1)}
            step={50}
            value={Math.min(Math.round(activeHud.playbackTimeMs), Math.max(maxSeekableMs, 0), Math.max(effectiveDurationMs, 1))}
            disabled={hasMediaError || maxSeekableMs <= 0}
            aria-label="출차 영상 탐색"
            onChange={(event) => seekTo(Number(event.target.value))}
          />
          <span className="wex-mono wex-time-readout">
            {formatExitTimeMs(activeHud.playbackTimeMs)} / {formatExitTimeMs(effectiveDurationMs)}
          </span>
        </div>
      </div>
    </div>
  )
}
