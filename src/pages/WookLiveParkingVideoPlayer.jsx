import { useState } from 'react'

function describeMediaError(videoElement) {
  const code = videoElement?.error?.code
  switch (code) {
    case 1:
      return '영상 재생이 중단되었습니다.'
    case 2:
      return '네트워크 오류로 완성된 분석 영상을 불러오지 못했습니다.'
    case 3:
      return '분석 영상 디코딩 중 오류가 발생했습니다.'
    case 4:
      return '브라우저에서 분석 영상 형식 또는 주소를 재생할 수 없습니다.'
    default:
      return '완성된 분석 영상을 재생할 수 없습니다. 로그인 세션과 서버 영상 응답을 확인해 주세요.'
  }
}

/**
 * 서버가 완성한 분석 MP4(READY 시점의 video_url)만 재생하는 플레이어.
 * - Canvas 오버레이나 프런트 좌표 재계산 없이 서버가 렌더링한 MP4를 그대로 표시합니다.
 * - READY 전에는 원본 업로드 영상을 분석 결과처럼 표시하지 않습니다.
 * - 영상 재생 오류는 일반 분석 오류와 분리해 표시합니다.
 */
export default function WookLiveParkingVideoPlayer({ status, videoUrl, display }) {
  const [playbackErrorState, setPlaybackErrorState] = useState({ url: null, message: '' })

  const isReady = status === 'READY' && Boolean(videoUrl)
  const playbackError = isReady && playbackErrorState.url === videoUrl ? playbackErrorState.message : ''

  if (!isReady) {
    return (
      <div className="wlp-stage wlp-stage--placeholder" role="status" aria-live="polite">
        <div className="wlp-placeholder">
          <span className={`wlp-pill wlp-pill--${display.tone}`}>{display.label}</span>
          {display.stageName && <p className="wlp-placeholder__stage">{display.stageName}</p>}
          <p className="wlp-placeholder__desc">{display.detail}</p>
          {display.progressText && (
            <div className="wlp-placeholder__progress">
              <p className="wlp-mono">{display.progressText}</p>
              {display.stagePercent !== null && (
                <progress
                  className="wlp-progress"
                  value={display.processedFrames}
                  max={display.totalFrames}
                  aria-label={`${display.stageName ?? '현재 단계'} 진행률`}
                />
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="wlp-player">
      <div className="wlp-stage">
        <video
          key={videoUrl}
          className="wlp-video"
          src={videoUrl}
          controls
          controlsList="nodownload"
          preload="metadata"
          playsInline
          aria-label="완성된 실시간 주차분석 결과 영상"
          onLoadedMetadata={() => setPlaybackErrorState({ url: videoUrl, message: '' })}
          onError={(event) => {
            setPlaybackErrorState({
              url: videoUrl,
              message: describeMediaError(event.currentTarget),
            })
          }}
        />
      </div>

      {playbackError && (
        <div className="wlp-alert wlp-alert--playback" role="alert">
          <strong>영상 재생 오류</strong>
          <p>{playbackError}</p>
        </div>
      )}
    </div>
  )
}
