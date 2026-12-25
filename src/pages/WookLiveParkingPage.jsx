import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '../api/client.js'
import { getParkingZones } from '../api/wookParkingApi.js'
import {
  createWookLiveParkingController,
  deriveLiveParkingDisplay,
  initialLiveParkingState,
} from '../api/wookLiveParkingApi.js'
import useOccupancyFloors from '../hooks/useOccupancyFloors.js'
import WookLiveParkingVideoPlayer from './WookLiveParkingVideoPlayer.jsx'
import './WookLiveParkingPage.css'

const formatFileSize = (bytes) => (
  bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
)

export default function WookLiveParkingPage() {
  const { branch, floors, error: floorError, reload: reloadFloors } = useOccupancyFloors()

  const [floorId, setFloorId] = useState('')
  const [zoneId, setZoneId] = useState('')
  const [zoneListState, setZoneListState] = useState({ floorId: '', items: null, error: '' })

  const [plateFile, setPlateFile] = useState(null)
  const [parkingFile, setParkingFile] = useState(null)
  const [inputError, setInputError] = useState('')
  const [job, setJob] = useState(initialLiveParkingState)

  const controllerRef = useRef(null)

  function ensureController() {
    if (!controllerRef.current) {
      controllerRef.current = createWookLiveParkingController({
        onStateChange(nextState) {
          setJob(nextState)
        },
      })
    }
    return controllerRef.current
  }

  // 페이지 이탈·언마운트 시 진행 중 분석 취소 및 타이머·요청 정리
  useEffect(() => {
    const handlePageHide = () => {
      controllerRef.current?.dispose()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handlePageHide)
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handlePageHide)
      }
      controllerRef.current?.dispose()
      controllerRef.current = null
    }
  }, [])

  // 선택한 층의 구역 목록 조회 (기존 API 사용)
  useEffect(() => {
    if (!floorId) return undefined
    const controller = new AbortController()
    getParkingZones(floorId, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setZoneListState({ floorId, items: Array.isArray(items) ? items : [], error: '' })
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setZoneListState({ floorId, items: [], error: errorMessage(error) })
        }
      })
    return () => controller.abort()
  }, [floorId])

  const zones = zoneListState.floorId === floorId ? zoneListState.items : null
  const isInProgress = job.phase === 'uploading' || job.phase === 'polling'
  const locked = isInProgress || job.stopping
  const display = deriveLiveParkingDisplay(job)

  function handleSelectFloor(nextFloorId) {
    setFloorId(nextFloorId)
    setZoneId('')
    setInputError('')
  }

  function handleStart() {
    if (!floorId || !zoneId) {
      setInputError('층과 주차구역을 선택해 주세요.')
      return
    }
    if (!plateFile || !parkingFile) {
      setInputError('번호판 영상과 주차 영상을 모두 선택해 주세요.')
      return
    }
    setInputError('')
    const controller = ensureController()
    void controller.start({
      plateVideo: plateFile,
      parkingVideo: parkingFile,
      zoneId,
    })
  }

  function handleStop() {
    if (!controllerRef.current || !isInProgress || job.stopping) return
    void controllerRef.current.stop()
  }

  const canStart = !locked && Boolean(floorId && zoneId && plateFile && parkingFile)

  return (
    <div className="wlp">
      <header className="wlp-top">
        <div>
          <p className="wlp-eyebrow">LIVE PARKING · RENDERED VIDEO</p>
          <h1>실시간 주차분석</h1>
        </div>
        <div className="wlp-top__status">
          <span className={`wlp-pill wlp-pill--${display.tone}`} role="status">
            {display.label}
          </span>
          {display.stageName && (
            <span className="wlp-stage-chip">{display.stageName}</span>
          )}
        </div>
      </header>

      <div className="wlp-layout">
        <aside className="wlp-panel wlp-sidebar">
          <h2>분석 설정</h2>
          <p className="wlp-branch">
            담당 지점: <strong>{branch?.name ?? (floorError ? '확인 실패' : '확인 중…')}</strong>
          </p>

          {floorError && (
            <p className="wlp-alert" role="alert">
              층 목록 조회 실패: {floorError}{' '}
              <button type="button" className="wlp-link" onClick={reloadFloors}>다시 시도</button>
            </p>
          )}

          <label className="wlp-field">
            <span>층</span>
            <select
              value={floorId}
              disabled={locked || !floors}
              onChange={(event) => handleSelectFloor(event.target.value)}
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

          <label className="wlp-field">
            <span>주차구역</span>
            <select
              value={zoneId}
              disabled={locked || !floorId || !zones}
              onChange={(event) => {
                setZoneId(event.target.value)
                setInputError('')
              }}
            >
              <option value="">
                {!floorId ? '층을 먼저 선택' : !zones ? '불러오는 중…' : zones.length ? '구역 선택' : '등록된 구역 없음'}
              </option>
              {zones?.map((item) => (
                <option key={item.zoneId} value={String(item.zoneId)} disabled={item.active === false}>
                  {item.zoneName}{item.active === false ? ' (사용 중지)' : ''}
                </option>
              ))}
            </select>
          </label>

          {zoneListState.error && zoneListState.floorId === floorId && (
            <p className="wlp-alert" role="alert">구역 조회 실패: {zoneListState.error}</p>
          )}

          <div className="wlp-file">
            <label htmlFor="wlp-plate-video" className="wlp-file__label">번호판 영상</label>
            <input
              id="wlp-plate-video"
              type="file"
              accept="video/*"
              disabled={locked}
              onChange={(event) => {
                setPlateFile(event.target.files?.[0] ?? null)
                setInputError('')
              }}
            />
            {plateFile ? (
              <p className="wlp-file__meta">
                <strong>{plateFile.name}</strong> · {formatFileSize(plateFile.size)}
              </p>
            ) : (
              <p className="wlp-file__meta">선택된 파일 없음</p>
            )}
          </div>

          <div className="wlp-file">
            <label htmlFor="wlp-parking-video" className="wlp-file__label">주차 영상</label>
            <input
              id="wlp-parking-video"
              type="file"
              accept="video/*"
              disabled={locked}
              onChange={(event) => {
                setParkingFile(event.target.files?.[0] ?? null)
                setInputError('')
              }}
            />
            {parkingFile ? (
              <p className="wlp-file__meta">
                <strong>{parkingFile.name}</strong> · {formatFileSize(parkingFile.size)}
              </p>
            ) : (
              <p className="wlp-file__meta">선택된 파일 없음</p>
            )}
          </div>

          {inputError && <p className="wlp-alert" role="alert">{inputError}</p>}

          <div className="wlp-actions">
            <button
              type="button"
              className="wlp-btn wlp-btn--primary"
              disabled={!canStart}
              onClick={handleStart}
            >
              {job.phase === 'uploading'
                ? '업로드 중…'
                : isInProgress
                  ? display.label
                  : '분석 시작'}
            </button>
            <button
              type="button"
              className="wlp-btn wlp-btn--stop"
              disabled={!isInProgress || job.stopping}
              onClick={handleStop}
            >
              {job.stopping ? '중지 요청 중…' : '분석 중지'}
            </button>
          </div>

          <div className="wlp-status-card" aria-label="처리 단계 및 진행 정보">
            <div className="wlp-status-card__row">
              <span>처리 상태</span>
              <span className={`wlp-pill wlp-pill--${display.tone}`}>{display.label}</span>
            </div>
            {display.stageName && (
              <div className="wlp-status-card__row">
                <span>현재 단계</span>
                <strong>{display.stageName}</strong>
              </div>
            )}
            <p className="wlp-status-card__desc">{display.detail}</p>
            {display.progressText && (
              <div className="wlp-progress-box">
                <span className="wlp-mono">{display.progressText}</span>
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
            {job.sessionId && (
              <div className="wlp-status-card__row">
                <span>세션 ID</span>
                <span className="wlp-mono wlp-session-id">{job.sessionId}</span>
              </div>
            )}
          </div>

          <p className="wlp-hint">
            분석과 결과 영상 생성이 완료(READY)되면 완성된 MP4를 재생합니다. 주차 기록 저장이나 DB 점유 상태 변경은 수행하지 않습니다.
          </p>
        </aside>

        <section className="wlp-panel wlp-video-panel">
          <div className="wlp-video-panel__head">
            <h2>완성된 분석 영상</h2>
            {job.status === 'READY' && (
              <span className="wlp-hint">재생 · 일시정지 · 탐색 · 전체화면 지원</span>
            )}
          </div>

          {job.status === 'FAILED' && job.error && (
            <div className="wlp-alert wlp-alert--banner" role="alert">
              <strong>분석 오류{job.error.code ? ` (${job.error.code})` : ''}</strong>
              <p>{job.error.message}</p>
            </div>
          )}

          <WookLiveParkingVideoPlayer
            status={job.status}
            videoUrl={job.videoUrl}
            display={display}
          />
        </section>
      </div>
    </div>
  )
}
