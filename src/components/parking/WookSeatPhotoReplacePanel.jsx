import { useEffect, useMemo, useRef, useState } from 'react'
import {
  analyzeZonePhoto,
  createParkingRequestId,
  describeWookParkingError,
  replaceZoneLayout,
  WookParkingApiError,
} from '../../api/wookParkingManagementApi.js'
import {
  buildInitialSeatMappings,
  evaluateLayoutReplaceCommit,
  validatePhotoAnalysisResult,
} from '../../hooks/useWookParkingManagement.js'
import { buildSeatMapGeometry } from '../../utils/seatGeometry.js'
import WookSeatGeometry from './WookSeatGeometry.jsx'
import WookPhotoSaveActions from './WookPhotoSaveActions.jsx'
import WookSeatConfidence from './WookSeatConfidence.jsx'
import { formatPhotoConfidence } from '../../utils/photoAnalysisPresentation.js'
import './WookParkingManagement.css'

export default function WookSeatPhotoReplacePanel({
  floorId,
  zone,
  layout,
  disabled = false,
  onBeginMutation,
  onEndMutation,
  onReplaced,
  onRefreshLayout,
}) {
  const [analyzing, setAnalyzing] = useState(false)
  const [analyzeError, setAnalyzeError] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [analysis, setAnalysis] = useState(null)
  const [mappings, setMappings] = useState({})
  const [reviewConfirmed, setReviewConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveMessage, setSaveMessage] = useState('')

  const fileInputRef = useRef(null)
  const analyzeSeqRef = useRef(0)
  const analyzeAbortRef = useRef(null)
  const previewUrlRef = useRef('')
  const targetRef = useRef({ floorId, zoneId: zone?.zoneId })
  const saveLockRef = useRef(false)
  const replaceRequestIdRef = useRef('')

  useEffect(() => {
    targetRef.current = { floorId, zoneId: zone?.zoneId }
  }, [floorId, zone?.zoneId])

  useEffect(() => {
    return () => {
      analyzeAbortRef.current?.abort()
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current)
        previewUrlRef.current = ''
      }
    }
  }, [])

  function clearPreview() {
    analyzeAbortRef.current?.abort()
    analyzeSeqRef.current += 1
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = ''
    }
    setPreviewUrl('')
    setAnalysis(null)
    setMappings({})
    setReviewConfirmed(false)
    setAnalyzeError('')
    setSaveError('')
    replaceRequestIdRef.current = ''
  }

  async function handleFileSelect(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !zone?.zoneId) return

    const lockedFloorId = floorId
    const lockedZoneId = zone.zoneId
    const lockedRevision = layout?.revision ?? 0
    const existingSeatsSnapshot = layout?.seats ?? []
    const requestId = createParkingRequestId()

    analyzeAbortRef.current?.abort()
    const controller = new AbortController()
    analyzeAbortRef.current = controller
    const reqId = ++analyzeSeqRef.current

    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
    }
    const nextUrl = URL.createObjectURL(file)
    previewUrlRef.current = nextUrl

    setPreviewUrl(nextUrl)
    setAnalyzing(true)
    setAnalyzeError('')
    setSaveError('')
    setSaveMessage('')
    setAnalysis(null)
    setMappings({})
    setReviewConfirmed(false)

    try {
      const data = await analyzeZonePhoto(
        lockedZoneId,
        { file, requestId, expectedRevision: lockedRevision },
        { signal: controller.signal },
      )
      if (
        controller.signal.aborted
        || reqId !== analyzeSeqRef.current
        || String(targetRef.current.zoneId) !== String(lockedZoneId)
        || String(targetRef.current.floorId) !== String(lockedFloorId)
      ) {
        return
      }

      const check = validatePhotoAnalysisResult(data, {
        expectedZoneId: lockedZoneId,
        expectedRevision: lockedRevision,
      })
      if (!check.valid) {
        setAnalyzeError(check.reason)
        return
      }

      setAnalysis(data)
      setMappings(buildInitialSeatMappings(data, existingSeatsSnapshot))
      setReviewConfirmed(false)
      replaceRequestIdRef.current = createParkingRequestId()
    } catch (error) {
      if (
        controller.signal.aborted
        || reqId !== analyzeSeqRef.current
        || String(targetRef.current.zoneId) !== String(lockedZoneId)
      ) {
        return
      }
      setAnalyzeError(describeWookParkingError(error))
    } finally {
      if (!controller.signal.aborted && reqId === analyzeSeqRef.current) {
        setAnalyzing(false)
      }
    }
  }

  const existingSeats = useMemo(() => layout?.seats ?? [], [layout])
  const previewGeometry = useMemo(() => buildSeatMapGeometry({
    width: analysis?.imageSize?.width,
    height: analysis?.imageSize?.height,
    seats: analysis?.seats,
  }), [analysis])
  const commitCheck = useMemo(
    () => evaluateLayoutReplaceCommit({
      analysis,
      mappings,
      existingSeats,
      currentRevision: layout?.revision,
      reviewConfirmed,
      saving,
    }),
    [analysis, mappings, existingSeats, layout?.revision, reviewConfirmed, saving],
  )

  async function handleCommitReplace() {
    if (!commitCheck.allowed || disabled || analyzing || saveLockRef.current || !analysis) return
    const lockedZoneId = zone.zoneId
    const expectedRevision = layout?.revision ?? analysis.baseRevision
    const mappingList = (analysis.seats ?? []).map((seat) => ({
      detectedId: String(seat.detectedId),
      existingSeatId: mappings[String(seat.detectedId)] ?? null,
    }))

    saveLockRef.current = true
    setSaving(true)
    setSaveError('')
    setSaveMessage('')
    onBeginMutation?.()

    try {
      const result = await replaceZoneLayout(lockedZoneId, {
        requestId: replaceRequestIdRef.current || createParkingRequestId(),
        analysisId: analysis.analysisId,
        expectedRevision,
        mappings: mappingList,
      })
      clearPreview()
      setSaveMessage(
        `배치 교체 완료 (추가 ${result.addedCount ?? 0} · 유지 ${result.retainedCount ?? 0} · 제외 ${result.retiredCount ?? 0})`,
      )
      await onReplaced?.(lockedZoneId, result)
    } catch (error) {
      setSaveError(describeWookParkingError(error))
      if (error instanceof WookParkingApiError && error.status === 409) {
        await onRefreshLayout?.(lockedZoneId)
      }
    } finally {
      onEndMutation?.()
      saveLockRef.current = false
      setSaving(false)
    }
  }

  const added = analysis?.diff?.added ?? []
  const retained = analysis?.diff?.retained ?? []
  const removed = analysis?.diff?.removed ?? []
  const conflicts = analysis?.conflicts ?? []

  return (
    <div className="wpm-replace">
      <WookPhotoSaveActions
        analysis={analysis}
        analyzing={analyzing}
        saving={saving}
        disabled={disabled}
        commitCheck={commitCheck}
        savedSeatCount={existingSeats.length}
        saveMessage={saveMessage}
        onChoosePhoto={() => fileInputRef.current?.click()}
        onSave={() => void handleCommitReplace()}
        onClosePreview={clearPreview}
      />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="wpm-hidden-file"
          disabled={disabled || analyzing || saving}
          onChange={handleFileSelect}
        />
      {analyzeError && <p className="wpm-alert" role="alert">{analyzeError}</p>}
      {!analysis && !analyzing && <WookSeatConfidence seats={existingSeats} />}

      {(analyzing || analysis) && (
        <div className="wpm-preview-box">
          <div className="wpm-preview-box__head">
            <strong>주차면 검출 미리보기 (저장 전)</strong>
            {analysis && (
              <span className="wpm-hint wpm-mono">
                검출 {analysis.seats.length}면
              </span>
            )}
          </div>

          <p className="wpm-hint">
            사진에 표시된 주차면의 위치와 번호를 확인한 뒤 위쪽의 ‘분석 결과 저장’을 눌러 주세요.
            저장 전에는 위쪽의 현재 배치가 바뀌지 않으며, 기존 주차 기록도 유지됩니다.
          </p>

          {previewUrl && previewGeometry ? (
            <WookSeatGeometry
              geometry={previewGeometry}
              imageUrl={previewUrl}
              label={`ZONE ${zone.zoneName} 주차면 검출 미리보기 · ${analysis.seats.length}면`}
              getSeatStatus={(seat) => mappings[String(seat.detectedId)] != null ? 'retained' : 'detected'}
              getSeatTitle={(seat) => `${seat.seatNo ?? seat.detectedId} · 검출 신뢰도 ${formatPhotoConfidence(seat.confidence)}`}
            />
          ) : previewUrl && (
            <img src={previewUrl} alt={`${zone.zoneName} 구역 새 사진 미리보기`} className="wpm-preview-img" />
          )}

          {analyzing && <p className="wpm-hint" role="status">새 사진을 분석하고 있습니다…</p>}

          {analysis && (
            <>
              <WookSeatConfidence seats={analysis.seats} pending />
              <div className="wpm-diff-grid">
                <div>
                  <span className="wpm-diff-label is-add">추가될 면 ({added.length})</span>
                  <p className="wpm-diff-items">
                    {added.length ? added.map((item) => item.seatNo ?? item.detectedId).join(', ') : '없음'}
                  </p>
                </div>
                <div>
                  <span className="wpm-diff-label is-keep">유지될 면 ({retained.length})</span>
                  <p className="wpm-diff-items">
                    {retained.length ? retained.map((item) => item.seatNo ?? item.existingSeatId).join(', ') : '없음'}
                  </p>
                </div>
                <div>
                  <span className="wpm-diff-label is-remove">제외될 면 ({removed.length})</span>
                  <p className="wpm-diff-items">
                    {removed.length ? removed.map((item) => item.seatNo ?? item.existingSeatId).join(', ') : '없음'}
                  </p>
                </div>
              </div>

              {conflicts.length > 0 && (
                <div className="wpm-conflict-box" role="alert">
                  <strong>주차 충돌 ({conflicts.length}건) — 교체 저장 차단</strong>
                  <p>
                    제외될 주차면에 현재 주차 중이거나 미출차 기록이 있습니다. 사진 교체는 차량을 자동 출차시키지 않으므로,
                    먼저 해당 주차면에서 <strong>주차 강제 취소(출차 처리)</strong>를 진행한 뒤 다시 분석해 주세요.
                  </p>
                  <ul>
                    {conflicts.map((conflict, idx) => (
                      <li key={conflict.recordId ?? conflict.seatId ?? idx}>
                        seatId: {conflict.seatId ?? '-'} · recordId: {conflict.recordId ?? '-'} · 차량 {conflict.plateNumber ?? '-'}
                        {conflict.reason ? ` (${conflict.reason})` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {(analysis.mappingRequiresReview || existingSeats.length > 0) && (
                <details className="wpm-mapping-details" open={Boolean(analysis.mappingRequiresReview)}>
                  <summary>
                    기존 주차면 매핑 검토 {analysis.mappingRequiresReview ? '(저장 전 확정 필수)' : '(선택 확인)'}
                  </summary>
                  <div className="wpm-mapping-list">
                    {analysis.seats.map((detected) => {
                      const key = String(detected.detectedId)
                      const currentVal = mappings[key] == null ? '' : String(mappings[key])
                      return (
                        <label key={key} className="wpm-mapping-row">
                          <span className="wpm-mono">{detected.seatNo ?? key} ({key})</span>
                          <select
                            value={currentVal}
                            disabled={saving}
                            onChange={(event) => {
                              const nextVal = event.target.value ? Number(event.target.value) : null
                              setMappings((prev) => ({ ...prev, [key]: nextVal }))
                              setReviewConfirmed(false)
                              setSaveError('')
                              replaceRequestIdRef.current = createParkingRequestId()
                            }}
                          >
                            <option value="">신규 주차면으로 추가</option>
                            {existingSeats.map((seat) => (
                              <option key={seat.seatId} value={String(seat.seatId)}>
                                {seat.seatNo} (seatId: {seat.seatId})
                              </option>
                            ))}
                          </select>
                        </label>
                      )
                    })}
                  </div>
                  {analysis.mappingRequiresReview && (
                    <label className="wpm-confirm-check">
                      <input
                        type="checkbox"
                        checked={reviewConfirmed}
                        disabled={saving}
                        onChange={(event) => setReviewConfirmed(event.target.checked)}
                      />
                      <span>기존 주차면과 신규 검출 면의 매핑을 검토 완료했습니다.</span>
                    </label>
                  )}
                </details>
              )}

              {!commitCheck.allowed && commitCheck.reason && (
                <p className="wpm-hint">{commitCheck.reason}</p>
              )}
              {saveError && <p className="wpm-alert" role="alert">{saveError}</p>}

            </>
          )}
        </div>
      )}
    </div>
  )
}
