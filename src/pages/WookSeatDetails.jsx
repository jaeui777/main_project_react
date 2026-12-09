import { useRef, useState } from 'react'
import { errorMessage } from '../api/client.js'

const SEAT_TYPES = {
  NORMAL: '일반',
  VIP: 'VIP 전용',
  EV: '전기차 전용',
  DISABLED: '장애인 전용',
}

export default function WookSeatDetails({ seat, onSave, canEdit = true }) {
  const [draft, setDraft] = useState(null)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const submitLock = useRef(false)

  function startEditing() {
    setFeedback(null)
    setDraft({ seatType: seat.seatType, active: seat.active })
  }

  async function save(event) {
    event.preventDefault()
    if (!canEdit || submitLock.current) return

    submitLock.current = true
    setSaving(true)
    setFeedback(null)
    try {
      await onSave(draft)
      setDraft(null)
      setFeedback({ text: '주차면 설정을 저장했습니다.' })
    } catch (error) {
      const message = error?.isAxiosError ? errorMessage(error) : error?.message
      setFeedback({ text: message || '주차면 설정을 저장하지 못했습니다.', isError: true })
    } finally {
      submitLock.current = false
      setSaving(false)
    }
  }

  return (
    <div className="wook-seat-details">
      {draft ? (
        <form onSubmit={save}>
          <fieldset className="wook-parking-editor__fields" disabled={saving || !canEdit}>
            <legend className="wook-parking-editor__title">주차면 설정</legend>
            <label className="field">
              <span className="field__label">주차면 유형</span>
              <select
                className="select"
                value={draft.seatType}
                onChange={(event) => setDraft({ ...draft, seatType: event.target.value })}
              >
                {Object.entries(SEAT_TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field__label">사용 상태</span>
              <select
                className="select"
                value={String(draft.active)}
                onChange={(event) => setDraft({ ...draft, active: event.target.value === 'true' })}
              >
                <option value="true">사용 가능</option>
                <option value="false">사용 금지</option>
              </select>
            </label>
          </fieldset>
          <div className="wook-management-actions">
            <button
              type="button"
              className="btn btn--sm"
              disabled={saving}
              onClick={() => {
                setDraft(null)
                setFeedback(null)
              }}
            >
              취소
            </button>
            <button type="submit" className="btn btn--sm btn--dark" disabled={saving || !canEdit}>
              {saving ? '저장 중…' : '저장'}
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="wook-management-message">주차면 유형 <strong>{SEAT_TYPES[seat.seatType] ?? seat.seatType}</strong></p>
          <p className="wook-management-message">사용 상태 <strong>{seat.active ? '사용 가능' : '사용 금지'}</strong></p>
          <button type="button" className="btn btn--sm" disabled={!canEdit} onClick={startEditing}>주차면 수정</button>
        </>
      )}
      {feedback && (
        <p className="wook-management-message" role={feedback.isError ? 'alert' : 'status'}>{feedback.text}</p>
      )}
    </div>
  )
}
