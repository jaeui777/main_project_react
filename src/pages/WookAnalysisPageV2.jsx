import { memo, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import useParkingDbSync from '../hooks/useParkingDbSync.js'
import { Link } from 'react-router-dom'
import { errorMessage } from '../api/client.js'
import { getParkingZones } from '../api/wookParkingApi.js'
import { savedSeatId } from '../data/wookSeatNumbers.js'
import useCurrentAdmin from '../hooks/useCurrentAdmin.js'
import useOccupancyFloors from '../hooks/useOccupancyFloors.js'
import { wookAnalysisStore } from '../stores/wookAnalysisStoreV2.js'
import { floorOccupancyPath } from '../utils/occupancyNavigation.js'
import {
  analysisRows,
  buildPreSaveAnalysisLogs,
  composeZoneSeats,
  confidenceDisplayItems,
  evaluateSaveEligibility,
  FINAL_LABEL,
  finalAnalysisElapsedMs,
  formatVideoTimeSec,
  label,
  MATCH_LABEL,
  memberText,
  normalizeSeatId,
  normalizeZoneId,
  parkingCell,
  plateCell,
  resolveLayoutGeometry,
  SAVE_LABEL,
  saveSummary,
  V2_DEFAULT_PLATE_FRAME_STEP,
  V2_DEFAULT_PLATE_LOST_FRAMES,
  V2_DEFAULT_PLATE_MAX_OCR_RUNS,
  V2_DEFAULT_VEHICLE_RETENTION_SEC,
  V2_MAX_PLATE_FRAME_STEP,
  V2_MAX_PLATE_LOST_FRAMES,
  V2_MAX_PLATE_MAX_OCR_RUNS,
  V2_MAX_VEHICLE_RETENTION_SEC,
  V2_MIN_PLATE_FRAME_STEP,
  V2_MIN_PLATE_LOST_FRAMES,
  V2_MIN_PLATE_MAX_OCR_RUNS,
  V2_MIN_VEHICLE_RETENTION_SEC,
  validateV2AnalysisOptions,
  vehicleIdCell,
} from './wookAnalysisStateV2.js'
import './WookAnalysisPageV2.css'

const LABEL_ORDER = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

const MEASURED_BEST_OPTIONS = {
  parkingEngine: 'geometry',
  vehicleRetentionSec: '2.0',
  plateFrameStep: '4',
  plateLostFrames: '24',
  plateMaxOcrRuns: '60',
}

const SEAT_TYPES = {
  NORMAL: { label: '일반', color: 'free' },
  EV: { label: '전기차 전용', tag: 'EV', color: 'ev' },
  DISABLED: { label: '장애인 전용', tag: '장애인', color: 'disabled' },
  VIP: { label: 'VIP 전용', tag: 'VIP', color: 'vip' },
}

const SEAT_STATES = {
  EMPTY: '빈자리',
  OCCUPIED: '주차 중',
  UNKNOWN: '점유 미확인',
  INACTIVE: '사용 금지',
}

const SOURCE_STATE = {
  waiting: ['대기', 'muted'],
  started: ['시작', 'info'],
  running: ['진행 중', 'run'],
  done: ['완료', 'ok'],
  error: ['오류', 'bad'],
  stopped: ['종료', 'muted'],
  cancelled: ['중지', 'muted'],
  incomplete: ['종료 상태 미확인', 'warn'],
}

const fmtSize = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`)
const fmtElapsed = (ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)}초 (${Math.round(ms)}ms)` : null)

function Pill({ tone = 'muted', children }) {
  return <span className={`wa2-pill wa2-pill--${tone}`}>{children}</span>
}

/* ───────── 입력 ───────── */

function VideoInput({ id, title, value, disabled, onPick }) {
  return (
    <div className="wa2-file">
      <label htmlFor={id} className="wa2-file__label">{title}</label>
      <input id={id} type="file" accept="video/*" disabled={disabled}
        onChange={(event) => onPick(event.target.files?.[0] ?? null)} />
      {value.file ? (
        <>
          <p className="wa2-file__meta"><strong>{value.file.name}</strong> · {fmtSize(value.file.size)}</p>
          {value.url && <video className="wa2-file__preview" src={value.url} controls muted preload="metadata" />}
        </>
      ) : <p className="wa2-file__meta">선택된 파일 없음</p>}
    </div>
  )
}

/* ───────── 처리 흐름 (유지) ───────── */

function Stage({ step, title, tone, state }) {
  return (
    <li className={`wa2-stage wa2-stage--${tone}`}>
      <span className="wa2-stage__step">{step}</span>
      <div>
        <strong>{title}</strong>
        <p className="wa2-stage__state">{state}</p>
      </div>
    </li>
  )
}

function SourceLane({ name, source }) {
  const [text, tone] = SOURCE_STATE[source.state] ?? SOURCE_STATE.waiting
  return (
    <div className={`wa2-lane wa2-lane--${tone}`}>
      <strong>{name}</strong>
      <Pill tone={tone}>{text}</Pill>
      {source.error && <span className="wa2-lane__err">{source.error}</span>}
    </div>
  )
}

function Pipeline({ run }) {
  const uploadPct = run.upload.total ? Math.floor((run.upload.loaded / run.upload.total) * 100) : null
  const failedAt = run.failure?.stage
  const matchedCount = Object.values(run.vehicles).filter((row) => row.match?.match_status === 'MATCHED').length
  const saveStats = saveSummary(run)
  const [finalText, finalTone] = run.finalStatus ? label(FINAL_LABEL, run.finalStatus) : ['', 'muted']

  let dbTone = 'muted'
  let dbState = '차량별 수동 저장'
  if (saveStats.failed > 0) {
    dbTone = 'bad'
    dbState = `운영 기록 ${saveStats.saved} · 분석 이력 ${saveStats.logOnly} · 실패 ${saveStats.failed}`
  } else if (saveStats.saved > 0 || saveStats.logOnly > 0) {
    dbTone = 'ok'
    dbState = `운영 기록 ${saveStats.saved} · 분석 이력 ${saveStats.logOnly}`
  } else if (['COMPLETED', 'PARTIAL'].includes(run.finalStatus)) {
    dbTone = 'info'
    dbState = '수동 저장 대기'
  }

  return (
    <ol className="wa2-pipeline">
      <Stage step="1" title="React 업로드"
        tone={failedAt === 'upload' ? 'bad' : run.upload.done ? 'ok' : run.status === 'uploading' ? 'run' : 'muted'}
        state={failedAt === 'upload' ? '업로드 실패' : run.upload.done ? '전송 완료' : run.status === 'uploading' ? `전송 중 ${uploadPct ?? '?'}%` : '대기'} />
      <Stage step="2" title="Spring 접수"
        tone={run.sessionId ? 'ok' : 'muted'}
        state={run.sessionId ? `접수 완료 (${run.sessionId.slice(0, 8)})` : '대기'} />
      <li className="wa2-stage wa2-stage--lanes">
        <span className="wa2-stage__step">3</span>
        <div>
          <strong>영상 병렬 분석</strong>
          <SourceLane name="번호판" source={run.sources.plate} />
          <SourceLane name="주차" source={run.sources.parking} />
        </div>
      </li>
      <Stage step="4" title="Spring 매칭"
        tone={matchedCount > 0 ? 'ok' : run.status === 'streaming' ? 'run' : 'muted'}
        state={matchedCount > 0 ? `매칭 완료 ${matchedCount}대` : '대기'} />
      <Stage step="5" title="수동 저장" tone={dbTone} state={dbState} />
      <Stage step="6" title="React 반영"
        tone={run.finalStatus ? finalTone : run.status === 'reconnecting' ? 'warn' : run.status === 'failed' ? 'bad' : run.status === 'streaming' ? 'run' : 'muted'}
        state={run.finalStatus
          ? finalText
          : run.status === 'reconnecting'
            ? `재연결 중 (${run.connection.attempt}회)`
            : run.status === 'failed'
              ? '연결 끊김'
              : run.status === 'streaming'
                ? '실시간 수신 중'
                : '대기'} />
    </ol>
  )
}

/* ───────── 선택한 구역의 현재 주차면 (실시간 점유현황 동일 데이터 + PARKED 합성) ───────── */

function SeatBoard({ seats, zone, title }) {
  const sortedSeats = [...seats].sort((a, b) => LABEL_ORDER.compare(a.seatNo, b.seatNo))
  const nearRow = []
  const farRow = []
  for (const seat of sortedSeats) {
    const num = Number(savedSeatId(seat.seatNo, zone.zoneName))
    if (num >= 11 && num <= 20) farRow.push(seat)
    else nearRow.push(seat)
  }
  const rows = [nearRow, farRow].filter((row) => row.length > 0)

  return (
    <div className="wa2-seat-view">
      {title && <h3>{title}</h3>}
      <div className="wa2-seat-board" aria-label={`${zone.zoneName} 구역 ${title ?? '주차면'}`}>
        {rows.map((row, idx) => (
          <div key={idx}>
            {idx > 0 && <div className="wa2-seat-aisle" aria-hidden="true" />}
            <div className="wa2-seat-row">
              {row.map((seat) => {
                const type = SEAT_TYPES[seat.seatType] ?? SEAT_TYPES.NORMAL
                const stateText = SEAT_STATES[seat.serverStatus] ?? SEAT_STATES.UNKNOWN
                const color = seat.serverStatus === 'OCCUPIED' || seat.serverStatus === 'INACTIVE'
                  ? seat.serverStatus.toLowerCase()
                  : type.color
                const isUnsavedParked = seat.analysisParked && seat.serverStatus !== 'OCCUPIED'
                return (
                  <div key={seat.normalizedSeatId} data-seat-id={seat.normalizedSeatId}
                    className={`wa2-seat-cell is-${color}${seat.serverStatus === 'UNKNOWN' ? ' is-unknown' : ''}${seat.analysisParked ? ' is-analysis-parked' : ''}${isUnsavedParked ? ' is-unsaved-parked' : ''}`}
                    title={`${seat.seatNo} · ${type.label} · 서버 ${stateText}${seat.analysisParked ? ` · 분석 ${seat.analysisLabel}` : ''}`}>
                    <span className="wa2-seat-cell__no">{seat.seatNo}</span>
                    {type.tag && <span className="wa2-seat-cell__tag">{type.tag}</span>}
                    {seat.analysisParked ? (
                      <span className="wa2-seat-cell__badge">{seat.analysisLabel ?? '매칭 대기'}</span>
                    ) : seat.serverStatus === 'OCCUPIED' ? (
                      <span className="wa2-seat-cell__state">주차 중</span>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ZoneSeatsPanel({ floor, zone, zoneSeats, run, onRetry }) {
  const composed = useMemo(
    () => composeZoneSeats(zoneSeats.seats, {
      floorActive: floor?.active !== false,
      zoneActive: zone?.active !== false,
      selectedZoneId: zone?.zoneId ?? null,
      run,
    }),
    [zoneSeats.seats, floor?.active, zone?.active, zone?.zoneId, run],
  )
  const before = useMemo(() => composeZoneSeats(run.beforeSeats), [run.beforeSeats])
  const sameZoneLayout = useMemo(() => {
    if (!zone || !run.layout) return null
    const layoutZoneId = normalizeZoneId(run.layout.zone_id ?? run.layout.layout?.zone_id ?? run.zoneId)
    if (layoutZoneId && layoutZoneId !== normalizeZoneId(zone.zoneId)) return null
    return resolveLayoutGeometry(run.layout)
  }, [zone, run.layout, run.zoneId])
  const seatById = useMemo(
    () => new Map(composed.map((seat) => [seat.normalizedSeatId, seat])),
    [composed],
  )

  if (!zone) return <p className="wa2-empty">층과 주차구역을 선택하면 해당 구역의 현재 주차면만 표시합니다.</p>

  const occupiedCount = composed.filter((seat) => seat.serverStatus === 'OCCUPIED').length
  const emptyCount = composed.filter((seat) => seat.serverStatus === 'EMPTY').length
  const analysisParkedCount = composed.filter((seat) => seat.analysisParked).length
  const otherZoneRun = Boolean(run.sessionId && normalizeZoneId(run.zoneId) && normalizeZoneId(run.zoneId) !== normalizeZoneId(zone.zoneId))
  const sourcesEnded = Object.values(run.sources).every((source) => ['done', 'error', 'incomplete'].includes(source.state))
  const comparisonReady = !otherZoneRun && Array.isArray(run.beforeSeats)
    && normalizeZoneId(run.beforeZoneId) === normalizeZoneId(zone.zoneId)
    && (Boolean(run.finalStatus) || sourcesEnded)

  return (
    <div className="wa2-zone">
      <div className="wa2-zone__head">
        <div>
          <strong className="wa2-zone__title">{floor?.floorName} · ZONE {zone.zoneName}{zone.active === false && ' · 사용 금지'}</strong>
          {zoneSeats.status === 'loaded' && (
            <p className="wa2-hint">총 {composed.length}면 · 서버 점유 {occupiedCount} · 빈자리 {emptyCount}
              {analysisParkedCount > 0 ? ` · 분석 주차됨 ${analysisParkedCount}` : ''}</p>
          )}
        </div>
        <div className="wa2-legend">
          <span><i className="wa2-swatch is-free" />빈자리</span>
          <span><i className="wa2-swatch is-occupied" />주차 중(서버)</span>
          <span><i className="wa2-swatch is-parked" />주차됨(분석)</span>
          <span><i className="wa2-swatch is-inactive" />사용 금지</span>
        </div>
      </div>
      {otherZoneRun && <p className="wa2-notice">현재 분석 결과는 다른 구역(zoneId {run.zoneId}) 대상이므로 이 구역 주차면에는 반영하지 않습니다.</p>}
      {zoneSeats.status === 'loading' && composed.length === 0 && <p className="wa2-empty" role="status">선택한 구역의 주차면을 불러오는 중…</p>}
      {zoneSeats.status === 'error' && (
        <div className="wa2-alert" role="alert">주차면 조회 실패: {zoneSeats.error}{' '}
          <button type="button" className="wa2-link" onClick={onRetry}>다시 조회</button>
        </div>
      )}
      {zoneSeats.status === 'loaded' && composed.length === 0 && <p className="wa2-empty">이 구역에 등록된 주차면이 없습니다.</p>}
      {comparisonReady && run.finalStatus && run.finalStatus !== 'COMPLETED' && (
        <p className="wa2-notice">{label(FINAL_LABEL, run.finalStatus)[0]} · 확보된 결과를 분석 후 주차면에 표시합니다.</p>
      )}
      {composed.length > 0 && (
        <div className={comparisonReady ? 'wa2-seat-comparison' : undefined}>
          {comparisonReady && <SeatBoard seats={before} zone={zone} title="분석 전" />}
          <SeatBoard seats={composed} zone={zone} title={comparisonReady ? '분석 후' : null} />
        </div>
      )}
      {!otherZoneRun && run.finalStatus && !Array.isArray(run.beforeSeats) && (
        <p className="wa2-hint">이 세션의 분석 전 스냅샷이 없어 전후 비교를 복원할 수 없습니다.</p>
      )}
      {sameZoneLayout && (
        <details className="wa2-details wa2-layout-details">
          <summary>카메라 배치도 보기 ({sameZoneLayout.width}×{sameZoneLayout.height}, seat_id 연결)</summary>
          <svg className="wa2-map" viewBox={`0 0 ${sameZoneLayout.width} ${sameZoneLayout.height}`}
            role="img" aria-label={`${zone.zoneName} 구역 레이아웃 배치도`}>
            {sameZoneLayout.seats.map((polySeat) => {
              const matched = seatById.get(normalizeSeatId(polySeat.seat_id))
              const tone = matched?.analysisParked ? 'parked' : matched?.serverStatus === 'OCCUPIED' ? 'occupied' : 'free'
              return (
                <g key={polySeat.seat_id} className={`wa2-map__seat is-${tone}`}>
                  <title>{`${matched?.seatNo ?? polySeat.seat_no ?? polySeat.seat_id} · ${matched?.analysisParked ? matched.analysisLabel : SEAT_STATES[matched?.serverStatus] ?? ''}`}</title>
                  <polygon points={polySeat.polygon.map((point) => point.join(',')).join(' ')} />
                  <text x={polySeat.cx} y={polySeat.cy}>
                    {matched?.seatNo ?? polySeat.seat_no ?? polySeat.seat_id}
                    {matched?.analysisParked ? ` ${matched.analysisLabel}` : ''}
                  </text>
                </g>
              )
            })}
          </svg>
        </details>
      )}
    </div>
  )
}

/* ───────── 핵심 차량 결과 (번호판 / 차량 ID / 주차 여부 + 저장 + 자세히 보기) ───────── */

function SaveControl({ row, eligibility, onSave }) {
  const status = row.record?.save_status
  const logOnly = eligibility.logOnly || status === 'LOG_ONLY'
  return (
    <div className="wa2-save-cell">
      {eligibility.saved ? (
        <Pill tone={logOnly ? 'warn' : 'ok'}>{logOnly ? '분석 이력 저장 완료' : '운영 기록 저장 완료'}</Pill>
      ) : (
        <button type="button" className="wa2-btn wa2-btn--save" disabled={!eligibility.allowed}
          title={eligibility.reason || (logOnly ? 'OCR 실패 분석 이력을 서버에 저장합니다' : '이 차량의 주차기록과 점유를 저장합니다')}
          onClick={() => onSave(row.analysis_vehicle_id, eligibility.expectedVersion)}>
          {row.saving ? '저장 중…' : logOnly ? '분석 이력 저장' : '저장'}
        </button>
      )}
      {!eligibility.allowed && !eligibility.saved && <span className="wa2-save-hint">{eligibility.reason}</span>}
      {row.saveError && <span className="wa2-save-err" role="alert">{row.saveError}</span>}
    </div>
  )
}

function seatText(parking) {
  return parking?.seat_nos?.length
    ? `${parking.seat_nos.join(', ')} (seat_id: ${parking.seat_ids?.join(', ') ?? '-'})`
    : parking?.seat_ids?.length ? `seat_id: ${parking.seat_ids.join(', ')}` : '미확정'
}

const VehicleResultRow = memo(function VehicleResultRow({ row, eligibility, onSave }) {
  const [plateText, plateTone] = plateCell(row)
  const [vehicleText, vehicleTone] = vehicleIdCell(row)
  const [parkingText, parkingTone] = parkingCell(row)
  const [matchText, matchTone] = row.match ? label(MATCH_LABEL, row.match.match_status) : ['매칭 대기', 'wait']
  const saveStatusText = row.record?.save_status ? label(SAVE_LABEL, row.record.save_status)[0] : '미저장'
  const member = memberText(row.member)
  const plate = row.plateResult ?? row.match
  const ocrStatus = plate?.ocr_status
  const plateState = ocrStatus === 'OCR_ERROR' ? '인식실패' : ocrStatus === 'OK' ? '처리 완료' : ocrStatus ?? '결과 대기'
  const parkingState = row.parking?.processing_status ?? row.processing_status
    ?? (row.parking ? '주차 결과 수신' : row.analysis_vehicle_id ? '주차 상태 대기' : '차량 결과 대기')
  const videoTimeText = formatVideoTimeSec(row.parking?.video_time_sec ?? row.plateResult?.video_time_sec ?? null)
  const inlineConfidence = confidenceDisplayItems(row.confidence)
  const detailConfidence = confidenceDisplayItems(row.confidence, { includeMissing: true })

  return (
    <tr className="wa2-vrow" data-result-kind={row.kind ?? 'vehicle'}>
      <td>
        <span className={`wa2-plate wa2-plate--${plateTone}`}>{plateText}</span>
        <p className="wa2-result-meta">탐지 ID: <span className="wa2-mono">{plate?.detection_id ?? plate?.plate_detection_id ?? '-'}</span></p>
        <p className="wa2-result-meta">탐지 순서: {plate?.entry_order ?? '-'} · {plateState}</p>
      </td>
      <td>
        <span className={`wa2-vid wa2-vid--${vehicleTone}`}>{vehicleText}</span>
        <p className="wa2-result-meta">analysis_vehicle_id</p>
        <p className="wa2-result-meta">영상 내 시각: <span className="wa2-mono">{videoTimeText}</span></p>
      </td>
      <td>
        <Pill tone={parkingTone}>{parkingText}</Pill>
        <p className="wa2-result-meta">{seatText(row.parking)}</p>
        <p className="wa2-result-meta">{parkingState}</p>
      </td>
      <td>
        <Pill tone={matchTone}>{matchText}</Pill>
        {inlineConfidence.length > 0 && (
          <ul className="wa2-confidence" aria-label="차량 분석 신뢰도">
            {inlineConfidence.map((item) => (
              <li key={item.key}>
                <span>{item.label}</span>
                <span className="wa2-mono">{item.value}</span>
              </li>
            ))}
          </ul>
        )}
      </td>
      <td><SaveControl row={row} eligibility={eligibility} onSave={onSave} /></td>
      <td>
        <details className="wa2-details">
          <summary>자세히 보기</summary>
          <dl className="wa2-meta-dl">
            <div><dt>차량 등장 순서</dt><dd>{row.entry_order ?? '-'}</dd></div>
            <div><dt>최초 추적 ID</dt><dd className="wa2-mono">{row.initial_track_id ?? '-'}</dd></div>
            <div><dt>차량 버전</dt><dd className="wa2-mono">{row.latestVersion ?? '-'}</dd></div>
            <div><dt>저장 상태</dt><dd>{saveStatusText}{row.record?.record_id != null ? ` (record_id ${row.record.record_id})` : ''}</dd></div>
            {row.record?.reason && <div><dt>저장 사유</dt><dd>{row.record.reason}</dd></div>}
            {member && <div><dt>등록 회원</dt><dd>{member}</dd></div>}
            {detailConfidence.map((item) => (
              <div key={item.key}>
                <dt>{item.label}</dt>
                <dd className={item.present ? 'wa2-mono' : undefined}>{item.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      </td>
    </tr>
  )
})

function saveOptions(run, zoneSeats, floorActive, zoneActive, selectedZoneId) {
  const sameZoneSeats = zoneSeats.status === 'loaded' && normalizeZoneId(zoneSeats.zoneId) === normalizeZoneId(run.zoneId)
    ? zoneSeats.seats : null
  const isDifferentZone = Boolean(run.sessionId && selectedZoneId && normalizeZoneId(run.zoneId) !== normalizeZoneId(selectedZoneId))
  return {
    zoneSeats: sameZoneSeats,
    floorActive: !isDifferentZone && floorActive,
    zoneActive: !isDifferentZone && zoneActive,
  }
}

export function VehicleResults({ run, zoneSeats, floorActive, zoneActive, selectedZoneId, onSave }) {
  const rows = analysisRows(run)
  const options = saveOptions(run, zoneSeats, floorActive, zoneActive, selectedZoneId)
  return (
    <>
      <div className="wa2-result-sources">
        <SourceLane name="번호판 분석" source={run.sources.plate} />
        <SourceLane name="주차 분석" source={run.sources.parking} />
      </div>
      {!options.floorActive && run.sessionId && <p className="wa2-hint">분석 대상 구역의 활성 주차면을 선택하면 차량별 저장 조건을 확인할 수 있습니다.</p>}
      {!rows.length ? <p className="wa2-empty">분석 결과가 아직 없습니다. 영상을 선택하고 분석 시작을 누르세요.</p> : (
        <div className="wa2-tablewrap">
          <table className="wa2-table">
            <thead><tr><th>번호판 분석</th><th>분석 차량 ID</th><th>주차 분석</th><th>Spring 매칭</th><th>저장</th><th>상세</th></tr></thead>
            <tbody>{rows.map((row) => (
              <VehicleResultRow key={row.key} row={row} eligibility={evaluateSaveEligibility(row, run, options)} onSave={onSave} />
            ))}</tbody>
          </table>
        </div>
      )}
    </>
  )
}

export function PreSaveAnalysisLogsPanel({ run }) {
  const logs = buildPreSaveAnalysisLogs(run)

  if (!logs.length) {
    return (
      <p className="wa2-empty">
        분석이 완료되거나 결과가 수신되면 저장 전 분석 로그가 여기에 즉시 표시됩니다. (DB 자동 저장 없음)
      </p>
    )
  }

  return (
    <div className="wa2-prelogs">
      <p className="wa2-hint">
        저장 전 분석 결과 요약입니다. OCR 실패·매칭 대기·주차면 미확정 항목도 숨기지 않으며,
        사용자가 저장 버튼을 누르기 전까지 DB에 저장되지 않습니다.
      </p>
      <div className="wa2-tablewrap">
        <table className="wa2-table wa2-table--records">
          <thead>
            <tr>
              <th>번호판</th>
              <th>인식 상태</th>
              <th>분석 차량 ID</th>
              <th>주차면</th>
              <th>주차 판정</th>
              <th>매칭 상태</th>
              <th>영상 내 시각</th>
              <th>저장 상태</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((item) => (
              <tr key={item.key} data-presave-log-key={item.key}>
                <td><strong className="wa2-mono">{item.plateText}</strong></td>
                <td><Pill tone={item.ocrStatusTone}>{item.ocrStatusText}</Pill></td>
                <td className="wa2-mono">{item.analysisVehicleId}</td>
                <td>{item.seatText}</td>
                <td><Pill tone={item.parkingTone}>{item.parkingText}</Pill></td>
                <td><Pill tone={item.matchTone}>{item.matchText}</Pill></td>
                <td className="wa2-mono">{item.videoTimeText}</td>
                <td><Pill tone={item.saveStateTone}>{item.saveStateText}</Pill></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function ParkingRecordsPanel({ run, records, zoneSeats, floorActive, zoneActive, selectedZoneId, onSave, onReload }) {
  const currentRows = analysisRows(run).filter((row) => row.kind === 'vehicle')
  const dbItems = records.sessionId === run.sessionId ? records.items : []
  const recordById = new Map(dbItems.map((record) => [String(record.analysis_vehicle_id), record]))
  const currentIds = new Set(currentRows.map((row) => String(row.analysis_vehicle_id)))
  const entries = [
    ...currentRows.map((row) => ({ row, record: recordById.get(String(row.analysis_vehicle_id)) })),
    ...dbItems.filter((record) => !currentIds.has(String(record.analysis_vehicle_id))).map((record) => ({ row: null, record })),
  ]
  const options = saveOptions(run, zoneSeats, floorActive, zoneActive, selectedZoneId)

  return (
    <div className="wa2-records">
      <div className="wa2-records__bar">
        <p className="wa2-hint">
          실제 DB에 저장된 주차 기록과 차량별 수동 저장 상태입니다. (분석 차량 ID는 DB vehicle_id와 별개이며, 저장 버튼을 눌러야 DB에 반영됩니다.)
        </p>
        <button type="button" className="wa2-link" disabled={!run.sessionId || records.status === 'loading'} onClick={onReload}>
          {records.status === 'loading' ? 'DB 기록 조회 중…' : 'DB 기록 재조회'}
        </button>
      </div>
      {records.error && <p className="wa2-alert" role="alert">주차 기록 조회 실패: {records.error}</p>}
      {!entries.length ? <p className="wa2-empty">차량 분석 결과가 도착하면 저장 전 이력이 표시됩니다.</p> : (
        <div className="wa2-tablewrap">
          <table className="wa2-table wa2-table--records">
            <thead><tr><th>주차면</th><th>차량 번호</th><th>차량 번호판</th><th>저장 상태</th><th>저장</th></tr></thead>
            <tbody>{entries.map(({ row, record }) => {
              const id = row?.analysis_vehicle_id ?? record.analysis_vehicle_id
              const recordCurrent = record && (!row || record.latest_version == null || record.latest_version >= row.latestVersion)
              const status = recordCurrent ? record.save_status ?? row?.record?.save_status : row?.record?.save_status
              const confirmed = recordCurrent && ['SAVED', 'UPDATED', 'LOG_ONLY'].includes(record?.save_status)
              const plate = row ? plateCell(row)[0]
                : record.ocr_status === 'OCR_ERROR' ? '인식실패' : record.plate_number ?? '매칭 대기'
              return (
                <tr key={id}>
                  <td>{seatText(row?.parking ?? record)}</td>
                  <td className="wa2-mono">{id}<small className="wa2-result-meta">analysis_vehicle_id</small></td>
                  <td>{plate}</td>
                  <td>
                    {status ? <Pill tone={label(SAVE_LABEL, status)[1]}>{label(SAVE_LABEL, status)[0]}</Pill> : '저장 전'}
                    {confirmed && <p className="wa2-result-meta">{record.save_status === 'LOG_ONLY' ? '분석 이력 DB 확인' : '운영 주차기록 DB 확인'}</p>}
                    {record?.record_id != null && <p className="wa2-result-meta">record_id: {record.record_id}</p>}
                    {record?.save_reason && <p className="wa2-result-meta">{record.save_reason}</p>}
                    {record?.save_error && <p className="wa2-save-err">{record.save_error}</p>}
                  </td>
                  <td>{row ? <SaveControl row={row} eligibility={evaluateSaveEligibility(row, run, options)} onSave={onSave} /> : <span className="wa2-hint">서버 기록</span>}</td>
                </tr>
              )
            })}</tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/* ───────── 간결한 실시간 이벤트 ───────── */

function CompactEvents({ run }) {
  const [rawOpen, setRawOpen] = useState(false)
  const fatalCount = run.errors.filter((e) => e.fatal).length
  const connText = run.connection.state === 'reconnecting'
    ? `재연결 중 (${run.connection.attempt}회)`
    : run.connection.state === 'failed'
      ? '연결 끊김'
      : run.connection.state === 'closed'
        ? '수신 종료'
        : run.status === 'streaming'
          ? '연결됨'
          : '대기'

  return (
    <div className="wa2-compact-events">
      <div className="wa2-compact-events__bar">
        <Pill tone={run.connection.state === 'failed' ? 'bad' : run.connection.state === 'reconnecting' ? 'warn' : run.status === 'streaming' ? 'run' : 'muted'}>
          {connText}
        </Pill>
        {fatalCount > 0 && <Pill tone="bad">오류 {fatalCount}건</Pill>}
      </div>
      {run.summaryEvents.length > 0 ? (
        <ol className="wa2-events">
          {run.summaryEvents.map((item, idx) => (
            <li key={item.seq} className={`wa2-event wa2-event--${item.tone}${idx === 0 ? ' is-latest' : ''}`}>
              <span>{item.text}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="wa2-hint">번호판 인식, 차량 추적, 주차 여부 변화가 여기에 짧게 표시됩니다.</p>
      )}
      {run.detailEvents.length > 0 && (
        <details className="wa2-details" onToggle={(e) => setRawOpen(e.currentTarget.open)}>
          <summary>자세히 보기 · 원본 이벤트 JSON ({run.detailEvents.length}건)</summary>
          {rawOpen && (
            <pre>{JSON.stringify(run.detailEvents.slice(0, 40).map((e) => e.raw), null, 2)}</pre>
          )}
        </details>
      )}
    </div>
  )
}

/* ───────── 페이지 ───────── */

export default function WookAnalysisPageV2() {
  const snapshot = useSyncExternalStore(
    wookAnalysisStore.subscribe,
    wookAnalysisStore.getSnapshot,
    wookAnalysisStore.getSnapshot,
  )
  const { admin } = useCurrentAdmin()
  const { branch, floors, error: floorError, reload: reloadFloors } = useOccupancyFloors()
  const [zoneListState, setZoneListState] = useState({ floorId: '', items: null, error: '' })

  const adminId = admin?.adminId ?? admin?.id ?? admin?.loginId ?? null
  const branchId = admin?.branchId ?? branch?.branchId ?? null
  const { selection, files, zoneSeats, run, sync, inputError, busy, cancel, records } = snapshot
  const locked = busy || cancel.pending

  // 진입·복귀 시 현재 관리자+지점의 최신 분석 상태를 서버와 동기화합니다.
  useEffect(() => {
    if (adminId == null || branchId == null) return
    void wookAnalysisStore.syncWithServer({ adminId, branchId })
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

  // 복원된 세션의 zoneId가 있는데 아직 선택된 구역이 없으면 해당 층·구역을 자동으로 찾습니다.
  useEffect(() => {
    const targetZoneId = normalizeZoneId(run.zoneId)
    if (!targetZoneId || selection.zoneId || !floors?.length) return undefined
    const controller = new AbortController()
    void (async () => {
      for (const f of floors) {
        try {
          const list = await getParkingZones(f.floorId, controller.signal)
          if (controller.signal.aborted || !Array.isArray(list)) return
          const matched = list.find((z) => normalizeZoneId(z.zoneId) === targetZoneId)
          if (matched) {
            setZoneListState({ floorId: String(f.floorId), items: list, error: '' })
            wookAnalysisStore.setSelection({ floorId: String(f.floorId), zoneId: String(matched.zoneId) })
            return
          }
        } catch {
          if (controller.signal.aborted) return
        }
      }
    })()
    return () => controller.abort()
  }, [run.zoneId, selection.zoneId, floors])

  // 구역 선택 직후 해당 zoneId의 주차면을 조회합니다.
  useParkingDbSync(useCallback(() => wookAnalysisStore.loadZoneSeats(selection.zoneId, { force: true }), [selection.zoneId]))

  const zones = zoneListState.floorId === selection.floorId ? zoneListState.items : null
  const floor = floors?.find((item) => String(item.floorId) === String(selection.floorId)) ?? null
  const zone = zones?.find((item) => String(item.zoneId) === String(selection.zoneId)) ?? null

  const elapsedMs = finalAnalysisElapsedMs(run)
  const elapsedText = fmtElapsed(elapsedMs)
  const finalBadge = run.finalStatus ? label(FINAL_LABEL, run.finalStatus) : null
  const canClearResults = !locked && Boolean(run.sessionId || run.failure || run.finalStatus)
  const optionsValidation = useMemo(
    () => validateV2AnalysisOptions({
      vehicleRetentionSec: selection.vehicleRetentionSec,
      plateFrameStep: selection.plateFrameStep,
      plateLostFrames: selection.plateLostFrames,
      plateMaxOcrRuns: selection.plateMaxOcrRuns,
    }),
    [selection.vehicleRetentionSec, selection.plateFrameStep, selection.plateLostFrames, selection.plateMaxOcrRuns],
  )
  const appliedOptions = run.analysisOptions

  function handleStart() {
    void wookAnalysisStore.startAnalysis({
      adminId,
      branchId,
      zoneId: selection.zoneId,
      parkingEngine: selection.parkingEngine,
      vehicleRetentionSec: selection.vehicleRetentionSec,
      plateFrameStep: selection.plateFrameStep,
      plateLostFrames: selection.plateLostFrames,
      plateMaxOcrRuns: selection.plateMaxOcrRuns,
    })
  }

  return (
    <div className="wa2">
      <header className="wa2-top">
        <div>
          <p className="wa2-eyebrow">ANALYSIS V2 · PLATE + PARKING</p>
          <h1>번호판 매칭 + 주차하기</h1>
        </div>
        <div className="wa2-top__status">
          {locked && <Pill tone={cancel.error ? 'bad' : 'run'}>{cancel.pending ? '서버 중지 확인 중' : cancel.error ? '서버 중지 미확인' : run.status === 'uploading' ? '영상 업로드 중' : '분석 진행 중'}</Pill>}
          {finalBadge && <Pill tone={finalBadge[1]}>{finalBadge[0]}</Pill>}
          {floor && (
            <Link to={floorOccupancyPath(floor.floorId)} className="wa2-btn wa2-btn--ghost">
              실시간 점유현황 보기
            </Link>
          )}
        </div>
      </header>

      {run.notice && <p className="wa2-notice" role="status">{run.notice}</p>}
      {sync.notice && <p className="wa2-notice" role="status">{sync.notice}</p>}
      {cancel.notice && <p className="wa2-notice" role="status">{cancel.notice}</p>}
      {cancel.error && <p className="wa2-alert" role="alert">{cancel.error}</p>}

      <div className="wa2-layout">
        <aside className="wa2-panel wa2-input">
          <h2>분석 입력</h2>
          <p className="wa2-branch">지점: <strong>{branch?.name ?? (floorError ? '확인 실패' : '확인 중…')}</strong></p>
          {floorError && (
            <p className="wa2-alert" role="alert">
              층 목록 조회 실패: {floorError}{' '}
              <button type="button" className="wa2-link" onClick={reloadFloors}>다시 시도</button>
            </p>
          )}

          <label className="wa2-field">
            <span>층</span>
            <select
              value={selection.floorId}
              disabled={locked || !floors}
              onChange={(event) => wookAnalysisStore.setSelection({ floorId: event.target.value, zoneId: '' })}
            >
              <option value="">{floors ? (floors.length ? '층 선택' : '등록된 층 없음') : '불러오는 중…'}</option>
              {floors?.map((item) => (
                <option key={item.floorId} value={String(item.floorId)} disabled={item.active === false}>
                  {item.floorName}{item.active === false ? ' (사용 중지)' : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="wa2-field">
            <span>주차구역</span>
            <select
              value={selection.zoneId}
              disabled={locked || !selection.floorId || !zones}
              onChange={(event) => wookAnalysisStore.setSelection({ zoneId: event.target.value })}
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
            <p className="wa2-alert" role="alert">구역 조회 실패: {zoneListState.error}</p>
          )}

          <VideoInput
            id="wa2-plate"
            title="번호판 영상"
            value={files.plate}
            disabled={locked}
            onPick={(file) => wookAnalysisStore.setVideoFile('plate', file)}
          />
          <VideoInput
            id="wa2-parking"
            title="주차 영상"
            value={files.parking}
            disabled={locked}
            onPick={(file) => wookAnalysisStore.setVideoFile('parking', file)}
          />

          <fieldset className="wa2-field wa2-engine" disabled={locked}>
            <legend>주차 판별 방식</legend>
            {['geometry', 'slot'].map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="wa2-engine"
                  value={value}
                  checked={selection.parkingEngine === value}
                  onChange={() => wookAnalysisStore.setSelection({ parkingEngine: value })}
                />{' '}
                {value}
              </label>
            ))}
          </fieldset>

          <button
            type="button"
            className="wa2-btn wa2-btn--ghost wa2-btn--preset"
            disabled={locked}
            title="실측 설정: geometry · 차량 유지 2초 · 프레임 간격 4 · 유실 허용 24 · 최대 OCR 60회"
            onClick={() => wookAnalysisStore.setSelection(MEASURED_BEST_OPTIONS)}
          >
            최적의 값 입력하기
          </button>

          <label className="wa2-field">
            <span>차량 객체 유지 시간 (초)</span>
            <input
              type="text"
              inputMode="decimal"
              value={selection.vehicleRetentionSec}
              disabled={locked}
              placeholder={`미입력 시 ${V2_DEFAULT_VEHICLE_RETENTION_SEC}초 (${V2_MIN_VEHICLE_RETENTION_SEC}~${V2_MAX_VEHICLE_RETENTION_SEC})`}
              aria-describedby="wa2-retention-help"
              onChange={(event) => wookAnalysisStore.setSelection({ vehicleRetentionSec: event.target.value })}
            />
            <span id="wa2-retention-help" className="wa2-hint">
              차량이 잠깐 가려지거나 검출되지 않을 때 기존 차량 ID를 유지하고 재연결하는 시간입니다.
              미입력 시 {V2_DEFAULT_VEHICLE_RETENTION_SEC}초를 사용합니다. ({V2_MIN_VEHICLE_RETENTION_SEC}~{V2_MAX_VEHICLE_RETENTION_SEC}초 · 번호판 OCR 대기 시간이나 주차 정차 판정 시간이 아닙니다.)
            </span>
          </label>
          {optionsValidation.fieldErrors.vehicleRetentionSec && (
            <p className="wa2-alert" role="alert">{optionsValidation.fieldErrors.vehicleRetentionSec}</p>
          )}

          <fieldset className="wa2-option-group" disabled={locked}>
            <legend>번호판 분석 프레임 설정</legend>

            <label className="wa2-field">
              <span>번호판 분석 프레임 간격</span>
              <input
                type="text"
                inputMode="numeric"
                value={selection.plateFrameStep}
                placeholder={`미입력 시 ${V2_DEFAULT_PLATE_FRAME_STEP} (정수 ${V2_MIN_PLATE_FRAME_STEP}~${V2_MAX_PLATE_FRAME_STEP})`}
                aria-describedby="wa2-frame-step-help"
                onChange={(event) => wookAnalysisStore.setSelection({ plateFrameStep: event.target.value })}
              />
              <span id="wa2-frame-step-help" className="wa2-hint">
                원본 영상의 몇 프레임마다 번호판 분석을 수행할지 설정합니다 (기본 {V2_DEFAULT_PLATE_FRAME_STEP}).
                프레임 간격을 크게 하면 같은 차량도 처리 프레임 사이에서 많이 이동할 수 있습니다.
              </span>
            </label>
            {optionsValidation.fieldErrors.plateFrameStep && (
              <p className="wa2-alert" role="alert">{optionsValidation.fieldErrors.plateFrameStep}</p>
            )}

            <label className="wa2-field">
              <span>번호판 추적 유실 허용 프레임</span>
              <input
                type="text"
                inputMode="numeric"
                value={selection.plateLostFrames}
                placeholder={`미입력 시 ${V2_DEFAULT_PLATE_LOST_FRAMES} (정수 ${V2_MIN_PLATE_LOST_FRAMES}~${V2_MAX_PLATE_LOST_FRAMES})`}
                aria-describedby="wa2-lost-frames-help"
                onChange={(event) => wookAnalysisStore.setSelection({ plateLostFrames: event.target.value })}
              />
              <span id="wa2-lost-frames-help" className="wa2-hint">
                기존 번호판과 연결되지 않는 상태가 원본 영상 기준 몇 프레임 지속되어야 해당 차량 처리를 종료할지 설정합니다 (기본 {V2_DEFAULT_PLATE_LOST_FRAMES} · 차량 객체 유지 시간(초)과 별개).
              </span>
            </label>
            {optionsValidation.fieldErrors.plateLostFrames && (
              <p className="wa2-alert" role="alert">{optionsValidation.fieldErrors.plateLostFrames}</p>
            )}

            <label className="wa2-field">
              <span>차량당 최대 OCR 시도 횟수</span>
              <input
                type="text"
                inputMode="numeric"
                value={selection.plateMaxOcrRuns}
                placeholder={`미입력 시 ${V2_DEFAULT_PLATE_MAX_OCR_RUNS} (정수 ${V2_MIN_PLATE_MAX_OCR_RUNS}~${V2_MAX_PLATE_MAX_OCR_RUNS})`}
                aria-describedby="wa2-max-ocr-help"
                onChange={(event) => wookAnalysisStore.setSelection({ plateMaxOcrRuns: event.target.value })}
              />
              <span id="wa2-max-ocr-help" className="wa2-hint">
                같은 차량의 번호판 글자를 최대 몇 회 읽을지 설정합니다 (기본 {V2_DEFAULT_PLATE_MAX_OCR_RUNS} · 번호판 분석 프레임 간격과 별개).
              </span>
            </label>
            {optionsValidation.fieldErrors.plateMaxOcrRuns && (
              <p className="wa2-alert" role="alert">{optionsValidation.fieldErrors.plateMaxOcrRuns}</p>
            )}
          </fieldset>

          {inputError && <p className="wa2-alert" role="alert">{inputError}</p>}

          <button type="button" className="wa2-btn wa2-btn--primary" disabled={locked} onClick={handleStart}>
            {cancel.pending ? '중지 요청 중…' : cancel.error ? '중지 재시도 필요' : busy ? (run.status === 'uploading' ? '업로드 중…' : '분석 진행 중…') : '분석 시작'}
          </button>
          {(busy || cancel.pending || cancel.error) && (
            <button type="button" className="wa2-btn wa2-btn--stop" disabled={cancel.pending}
              onClick={() => void wookAnalysisStore.cancelAnalysis()}>
              {cancel.pending ? '중지 요청 중…' : cancel.error ? '중지 재시도' : '분석중지'}
            </button>
          )}
          {canClearResults && (
            <button type="button" className="wa2-btn wa2-btn--ghost"
              onClick={() => wookAnalysisStore.clearResults()}>
              결과 초기화
            </button>
          )}
          <p className="wa2-hint">
            기본 병렬 분석(수동 저장 모드, persist=false)으로 실행되며, 다른 메뉴로 이동해도 분석과 결과가 유지됩니다.
          </p>
        </aside>

        <section className="wa2-main">
          {run.failure && (
            <div className="wa2-alert wa2-alert--big" role="alert">
              <strong>{run.failure.stage === 'upload' ? '업로드/접수 실패' : '분석 수신 오류'}</strong>
              <p>{run.failure.message}</p>
            </div>
          )}

          <div className="wa2-panel">
            <div className="wa2-panel__head">
              <h2>처리 흐름</h2>
              {run.finalStatus && elapsedText && (
                <p className="wa2-elapsed">최종 분석 소요시간: <strong>{elapsedText}</strong></p>
              )}
            </div>
            <Pipeline run={run} />
            {appliedOptions && (
              <div className="wa2-applied-options" aria-label="적용된 분석 옵션">
                {appliedOptions.vehicleRetentionSec != null && (
                  <Pill tone="muted">차량 유지: {appliedOptions.vehicleRetentionSec}초</Pill>
                )}
                {appliedOptions.plateFrameStep != null && (
                  <Pill tone="muted">번호판 프레임 간격: {appliedOptions.plateFrameStep}</Pill>
                )}
                {appliedOptions.plateLostFrames != null && (
                  <Pill tone="muted">유실 허용 프레임: {appliedOptions.plateLostFrames}</Pill>
                )}
                {appliedOptions.plateMaxOcrRuns != null && (
                  <Pill tone="muted">최대 OCR: {appliedOptions.plateMaxOcrRuns}회</Pill>
                )}
              </div>
            )}
          </div>

          <div className="wa2-panel">
            <h2>선택 구역 주차면</h2>
            <ZoneSeatsPanel
              floor={floor}
              zone={zone}
              zoneSeats={zoneSeats}
              run={run}
              onRetry={() => void wookAnalysisStore.loadZoneSeats(selection.zoneId, { force: true })}
            />
          </div>

          <div className="wa2-panel wa2-panel--hero">
            <h2>차량 분석 결과 <small>번호판 분석 · 주차 분석 · Spring 매칭</small></h2>
            <VehicleResults
              run={run}
              zoneSeats={zoneSeats}
              floorActive={floor?.active !== false}
              zoneActive={zone?.active !== false}
              selectedZoneId={selection.zoneId}
              onSave={(vehicleId, expectedVersion) => void wookAnalysisStore.saveVehicle(vehicleId, expectedVersion)}
            />
          </div>

          <div className="wa2-panel">
            <h2>저장 전 분석 로그 <small>DB 미저장 결과 포함 · OCR 실패/미확정 전체 표시</small></h2>
            <PreSaveAnalysisLogsPanel run={run} />
          </div>

          <div className="wa2-bottom-split">
            <div className="wa2-panel">
              <h2>실시간 이벤트 <small>핵심 요약</small></h2>
              <CompactEvents run={run} />
            </div>

            <div className="wa2-panel">
              <h2>실제 DB 저장 주차 기록 <small>수동 저장 반영</small></h2>
              <ParkingRecordsPanel
                run={run}
                records={records}
                zoneSeats={zoneSeats}
                floorActive={floor?.active !== false}
                zoneActive={zone?.active !== false}
                selectedZoneId={selection.zoneId}
                onSave={(vehicleId, expectedVersion) => void wookAnalysisStore.saveVehicle(vehicleId, expectedVersion)}
                onReload={() => void wookAnalysisStore.loadRecords()}
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
