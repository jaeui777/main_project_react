import { useEffect, useRef, useState } from 'react'
import {
  createParkingRequestId,
  describeWookParkingError,
  forceExitSeat,
  WookParkingApiError,
} from '../../api/wookParkingManagementApi.js'
import { formatSeoulDateTime } from '../../hooks/useWookParkingManagement.js'
import './WookParkingManagement.css'

export default function WookForceExitDialog({
  floorName,
  zoneName,
  seat,
  onClose,
  onSuccess,
  onConflictRefresh,
  onBeginMutation,
  onEndMutation,
}) {
  const openRecord = seat?.openRecordSummary ?? null
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [staleConflict, setStaleConflict] = useState(false)

  const submitLockRef = useRef(false)
  const requestIdRef = useRef(createParkingRequestId())
  const lockedRecordIdRef = useRef(openRecord?.recordId ?? null)

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [saving, onClose])

  async function handleSubmit(event) {
    event.preventDefault()
    if (submitLockRef.current || staleConflict) return
    if (!seat?.seatId || !openRecord?.recordId) {
      setError('확인된 미출차 기록이 없습니다. 화면을 다시 조회해 주세요.')
      return
    }
    const trimmedReason = reason.trim()
    if (!trimmedReason) {
      setError('주차 강제 취소 사유를 반드시 입력해 주세요.')
      return
    }
    if (lockedRecordIdRef.current !== openRecord.recordId) {
      setError('주차 기록이 변경되었습니다. 창을 닫고 최신 차량 정보를 다시 확인해 주세요.')
      setStaleConflict(true)
      return
    }

    submitLockRef.current = true
    setSaving(true)
    setError('')
    onBeginMutation?.()

    try {
      const result = await forceExitSeat(seat.seatId, {
        requestId: requestIdRef.current,
        recordId: openRecord.recordId,
        reason: trimmedReason,
      })
      await onSuccess(result)
    } catch (failure) {
      setError(describeWookParkingError(failure))
      if (failure instanceof WookParkingApiError && failure.status === 409) {
        // 예전 차량 확인 요청으로 새로 주차한 차량을 자동 취소하지 않도록 재확인 요구
        setStaleConflict(true)
        await onConflictRefresh?.(seat.zoneId)
      }
    } finally {
      onEndMutation?.()
      submitLockRef.current = false
      setSaving(false)
    }
  }

  return (
    <div className="wpm-backdrop" role="presentation" onClick={() => !saving && onClose()}>
      <div
        className="wpm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wpm-force-exit-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="wpm-dialog__head">
          <h2 id="wpm-force-exit-title">주차 강제 취소 (출차 처리)</h2>
          <button type="button" className="wpm-close" disabled={saving} aria-label="닫기" onClick={onClose}>
            ×
          </button>
        </div>

        <p className="wpm-hint">
          주차면 사용 금지(비활성)와는 별개 기능이며, 현재 미출차 주차 기록을 관리자 강제 출차 처리합니다.
          출차 시각과 처리 관리자는 서버에서 확정합니다.
        </p>

        {openRecord ? (
          <dl className="wpm-detail-dl">
            <div><dt>차량번호</dt><dd><strong className="wpm-mono">{openRecord.plateNumber ?? '-'}</strong></dd></div>
            <div><dt>위치</dt><dd>{floorName} · ZONE {zoneName} · {seat.seatNo}</dd></div>
            <div><dt>기록 / 면 ID</dt><dd className="wpm-mono">recordId {openRecord.recordId} / seatId {seat.seatId}</dd></div>
            <div><dt>기존 입차 시각</dt><dd className="wpm-mono">{formatSeoulDateTime(openRecord.entryTime)}</dd></div>
          </dl>
        ) : (
          <p className="wpm-alert" role="alert">확인할 수 있는 미출차 기록이 없습니다.</p>
        )}

        <form className="wpm-form" onSubmit={handleSubmit}>
          <label className="wpm-field">
            <span>강제 취소 사유 (필수)</span>
            <textarea
              rows={3}
              value={reason}
              maxLength={200}
              disabled={saving || staleConflict || !openRecord}
              placeholder="예: 실제 차량이 이미 출차되었으나 미출차로 남아 있어 관리자 확인 후 정리"
              required
              autoFocus
              onChange={(event) => {
                setReason(event.target.value)
                setError('')
              }}
            />
          </label>

          {error && <p className="wpm-alert" role="alert">{error}</p>}
          {staleConflict && (
            <p className="wpm-hint">
              최신 주차 상태를 다시 조회했습니다. 창을 닫고 현재 차량 정보를 확인한 뒤 필요하면 다시 진행해 주세요.
            </p>
          )}

          <div className="wpm-dialog__actions">
            <button type="button" className="btn btn--sm" disabled={saving} onClick={onClose}>
              {staleConflict ? '닫고 최신 상태 확인' : '취소'}
            </button>
            <button
              type="submit"
              className="btn btn--sm wpm-btn-danger"
              disabled={saving || staleConflict || !openRecord || !reason.trim()}
            >
              {saving ? '출차 처리 중…' : '강제 출차 확정'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
