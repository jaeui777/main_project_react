import { useCallback, useEffect, useRef, useState } from 'react'
import { WOOK_LIVE_TIMELINE_CONFIG } from './wookLiveAnalysisBuffer.js'
import { clearLiveOverlay, renderLiveOverlay } from './wookLiveOverlayRenderer.js'

function formatTimeMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '00:00.0'
  const totalSec = ms / 1000
  const minutes = Math.floor(totalSec / 60)
  const seconds = totalSec - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${seconds.toFixed(1).padStart(4, '0')}`
}

function describeVideoError(videoElement) {
  const code = videoElement?.error?.code
  switch (code) {
    case 1:
      return '영상 재생이 중단되었습니다.'
    case 2:
      return '네트워크 오류로 원본 주차 영상을 불러오지 못했습니다.'
    case 3:
      return '원본 주차 영상 디코딩 중 오류가 발생했습니다.'
    case 4:
      return '원본 주차 영상을 재생할 수 없습니다. 세션 보관 기간이 만료되었거나 로그인 세션이 해제되었을 수 있습니다.'
    default:
      return '원본 주차 영상을 불러오는 중 오류가 발생했습니다.'
  }
}

/**
 * COMPLETED 세션의 원본 주차 영상(Spring Range/206 미디어 API) 위에 투명 Canvas 오버레이를 동기화해 재생합니다.
 * - 분석 완료 전에는 재생을 활성화하지 않고 진행 상태만 표시합니다.
 * - 불변 timeline에서 mediaTime 기준 이진 탐색으로 임의 앞뒤 탐색·재재생을 지원합니다.
 * - 화면 언마운트 시에는 콜백·리스너·Canvas만 정리하고 서버 세션은 취소하지 않습니다.
 */
export default function WookLiveVideoPlayer({
  sessionId,
  mediaUrl,
  phase,
  durationMs = 0,
  statusInfo,
  timeline,
  getSavedPlayback,
  onRecordPlayback,
}) {
  const stageRef = useRef(null)
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const timelineRef = useRef(timeline)
  const sessionIdRef = useRef(sessionId)
  const getSavedPlaybackRef = useRef(getSavedPlayback)
  const onRecordPlaybackRef = useRef(onRecordPlayback)
  const lastHudSyncAtRef = useRef(0)
  const lastRecordAtRef = useRef(0)

  const [mediaMeta, setMediaMeta] = useState({
    url: null,
    durationMs: 0,
    error: '',
  })

  const [hud, setHud] = useState({
    url: null,
    playbackTimeMs: 0,
    isPlaying: false,
    ended: false,
  })

  useEffect(() => {
    timelineRef.current = timeline
  }, [timeline])

  useEffect(() => {
    sessionIdRef.current = sessionId
  }, [sessionId])

  useEffect(() => {
    getSavedPlaybackRef.current = getSavedPlayback
  }, [getSavedPlayback])

  useEffect(() => {
    onRecordPlaybackRef.current = onRecordPlayback
  }, [onRecordPlayback])

  const isReady = phase === 'ready' && Boolean(mediaUrl) && Boolean(timeline)

  const drawAtTime = useCallback((timeMs) => {
    const video = videoRef.current
    const canvas = canvasRef.current
    const tl = timelineRef.current
    if (!video || !canvas || !tl) return null
    const renderState = tl.queryAt(timeMs)
    renderLiveOverlay({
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

  const syncFrame = useCallback((timeMs, { forceHud = false, forceRecord = false } = {}) => {
    const video = videoRef.current
    if (!video || !timelineRef.current) return

    drawAtTime(timeMs)

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const isPlaying = !video.paused && !video.ended
    const ended = Boolean(video.ended)
    const sid = sessionIdRef.current

    if (sid && (forceRecord || now - lastRecordAtRef.current >= 500)) {
      lastRecordAtRef.current = now
      onRecordPlaybackRef.current?.(sid, {
        timeMs,
        paused: !isPlaying,
        ended,
      })
    }

    const intervalElapsed = now - lastHudSyncAtRef.current >= WOOK_LIVE_TIMELINE_CONFIG.UI_SYNC_INTERVAL_MS
    setHud((prev) => {
      const sameUrl = prev.url === mediaUrl
      const discreteChanged = !sameUrl || prev.isPlaying !== isPlaying || prev.ended !== ended
      if (!forceHud && !discreteChanged && !intervalElapsed) return prev
      lastHudSyncAtRef.current = now
      return {
        url: mediaUrl,
        playbackTimeMs: timeMs,
        isPlaying,
        ended,
      }
    })
  }, [drawAtTime, mediaUrl])

  useEffect(() => {
    const video = videoRef.current
    const stage = stageRef.current
    const canvas = canvasRef.current
    if (!isReady || !video || !mediaUrl) {
      clearLiveOverlay(canvas)
      return undefined
    }

    let active = true
    let rvfcId = null
    let rafId = null
    let restored = false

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
        const maxDuration = videoDurationMs || timelineRef.current?.durationMs || durationMs || 0
        const targetMs = saved && Number.isFinite(saved.timeMs) && saved.timeMs > 0
          ? (maxDuration > 0 ? Math.min(saved.timeMs, maxDuration) : saved.timeMs)
          : 0
        if (targetMs > 0) {
          try {
            video.currentTime = targetMs / 1000
          } catch {
            // 탐색 불가 시 0초 유지
          }
        }
        syncFrame(targetMs, { forceHud: true, forceRecord: false })
        if (saved && saved.paused === false && !saved.ended && (maxDuration === 0 || targetMs < maxDuration)) {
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

    // 메타데이터가 이미 준비된 상태라면 즉시 복원/렌더 수행
    if (video.readyState >= 1) {
      onLoadedMetadata()
    }

    return () => {
      active = false
      // 페이지를 떠날 때 마지막 재생 위치·일시정지 상태를 세션 기준으로 저장 (서버 cancel 호출 없음)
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
  }, [isReady, mediaUrl, durationMs, drawAtTime, syncFrame])

  const activeMeta = mediaMeta.url === mediaUrl
    ? mediaMeta
    : { url: mediaUrl, durationMs: 0, error: '' }
  const activeHud = hud.url === mediaUrl
    ? hud
    : { url: mediaUrl, playbackTimeMs: 0, isPlaying: false, ended: false }

  const effectiveDurationMs = activeMeta.durationMs || timeline?.durationMs || durationMs || 0
  const hasMediaError = Boolean(activeMeta.error)

  function seekTo(rawTargetMs) {
    const video = videoRef.current
    if (!video || !isReady || hasMediaError) return
    const maxMs = effectiveDurationMs || (Number.isFinite(video.duration) ? video.duration * 1000 : 0)
    const clampedMs = Math.max(0, maxMs > 0 ? Math.min(rawTargetMs, maxMs) : rawTargetMs)

    // 탐색 시 이전 시각 Canvas를 즉시 지우고 대상 시점으로 다시 그립니다.
    clearLiveOverlay(canvasRef.current)
    try {
      video.currentTime = clampedMs / 1000
    } catch {
      return
    }
    drawAtTime(clampedMs)
    const endedNow = maxMs > 0 && clampedMs >= maxMs
    setHud({
      url: mediaUrl,
      playbackTimeMs: clampedMs,
      isPlaying: !video.paused && !endedNow,
      ended: endedNow,
    })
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
    if (!video || !isReady || hasMediaError) return

    if (video.ended || activeHud.ended) {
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
      void video.play().catch(() => {})
    } else {
      video.pause()
    }
  }

  function handleStep(deltaMs) {
    const video = videoRef.current
    if (!video || !isReady || hasMediaError) return
    const currentMs = Math.max(0, video.currentTime * 1000)
    seekTo(currentMs + deltaMs)
  }

  if (!isReady) {
    return (
      <div className="wla-player">
        <div className="wla-stage wla-stage--placeholder" role="status" aria-live="polite">
          <div className="wla-placeholder">
            <span className={`wla-pill wla-pill--${statusInfo?.tone ?? 'muted'}`}>
              {statusInfo?.label ?? '대기'}
            </span>
            <p className="wla-placeholder__desc">
              {statusInfo?.detail ?? '분석이 완료되면 전체 영상과 실시간 오버레이를 끊김 없이 재생할 수 있습니다.'}
            </p>
            {statusInfo?.progressText && (
              <div className="wla-placeholder__progress">
                <span className="wla-mono">{statusInfo.progressText}</span>
                {statusInfo.stagePercent !== null && (
                  <progress
                    className="wla-progress-bar"
                    value={statusInfo.stagePercent}
                    max={100}
                    aria-label="분석 진행률"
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
    <div className="wla-player">
      <div className="wla-stage" ref={stageRef}>
        <video
          key={mediaUrl}
          ref={videoRef}
          className="wla-video"
          src={mediaUrl}
          playsInline
          preload="auto"
          aria-label="분석 완료된 원본 주차 영상"
        />
        <canvas ref={canvasRef} className="wla-canvas" aria-hidden="true" />
      </div>

      {hasMediaError && (
        <div className="wla-alert wla-alert--playback" role="alert">
          <strong>영상 재생 오류</strong>
          <p>{activeMeta.error}</p>
        </div>
      )}

      <div className="wla-controls" aria-label="영상 재생 및 구간 탐색">
        <div className="wla-controls__buttons">
          <button
            type="button"
            className="wla-btn wla-btn--play"
            disabled={hasMediaError}
            onClick={handleTogglePlayPause}
          >
            {playButtonLabel}
          </button>
          <button
            type="button"
            className="wla-btn wla-btn--seek"
            disabled={hasMediaError}
            onClick={() => handleStep(-WOOK_LIVE_TIMELINE_CONFIG.SEEK_STEP_MS)}
          >
            -5초
          </button>
          <button
            type="button"
            className="wla-btn wla-btn--seek"
            disabled={hasMediaError}
            onClick={() => handleStep(WOOK_LIVE_TIMELINE_CONFIG.SEEK_STEP_MS)}
          >
            +5초
          </button>
        </div>

        <div className="wla-seekbar">
          <input
            type="range"
            className="wla-range"
            min={0}
            max={Math.max(effectiveDurationMs, 1)}
            step={50}
            value={Math.min(Math.round(activeHud.playbackTimeMs), Math.max(effectiveDurationMs, 1))}
            disabled={hasMediaError || effectiveDurationMs <= 0}
            aria-label="전체 구간 탐색"
            onChange={(event) => seekTo(Number(event.target.value))}
          />
          <span className="wla-mono wla-time-readout">
            {formatTimeMs(activeHud.playbackTimeMs)} / {formatTimeMs(effectiveDurationMs)}
          </span>
        </div>
      </div>
    </div>
  )
}
