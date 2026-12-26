import { useEffect, useRef, useState } from 'react'
import {
  createManagedFloor,
  createParkingRequestId,
  describeWookParkingError,
} from '../../api/wookParkingManagementApi.js'
import {
  suggestNextBasementFloor,
  validateNewFloorInput,
} from '../../hooks/useWookParkingManagement.js'
import './WookParkingManagement.css'

export default function WookParkingFloorCreateDialog({
  existingFloors = [],
  onCreated,
  onClose,
  onBeginMutation,
  onEndMutation,
}) {
  const initial = suggestNextBasementFloor(existingFloors)
  const [floorName, setFloorName] = useState(initial.floorName)
  const [floorOrder, setFloorOrder] = useState(String(initial.floorOrder))
  const [orderTouched, setOrderTouched] = useState(false)
  const [floorType, setFloorType] = useState(initial.floorType)
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const submitLockRef = useRef(false)
  const requestIdRef = useRef(createParkingRequestId())

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [saving, onClose])

  function handleNameChange(value) {
    setFloorName(value)
    setError('')
    requestIdRef.current = createParkingRequestId()
    if (!orderTouched) {
      const match = /^B\s*(\d+)$/i.exec(value.trim())
      if (match) setFloorOrder(String(-Number(match[1])))
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (submitLockRef.current) return

    const validationError = validateNewFloorInput(
      { floorName, floorOrder, floorType, description },
      existingFloors,
    )
    if (validationError) {
      setError(validationError)
      return
    }

    submitLockRef.current = true
    setSaving(true)
    setError('')
    onBeginMutation?.()

    try {
      const created = await createManagedFloor({
        requestId: requestIdRef.current,
        floorName: floorName.trim(),
        floorOrder: Number(floorOrder),
        floorType,
        description: description.trim(),
      })
      await onCreated(created)
    } catch (failure) {
      setError(describeWookParkingError(failure))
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
        aria-labelledby="wpm-floor-create-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="wpm-dialog__head">
          <h2 id="wpm-floor-create-title">층 추가</h2>
          <button type="button" className="wpm-close" disabled={saving} aria-label="닫기" onClick={onClose}>
            ×
          </button>
        </div>

        <p className="wpm-hint">
          서버의 실제 층 목록을 기준으로 새 층을 등록합니다. 새 층에는 구역·주차면이 자동 생성되지 않습니다.
        </p>

        <form className="wpm-form" onSubmit={handleSubmit}>
          <label className="wpm-field">
            <span>층 이름</span>
            <input
              type="text"
              value={floorName}
              maxLength={20}
              disabled={saving}
              placeholder="예: B6"
              required
              autoFocus
              onChange={(event) => handleNameChange(event.target.value)}
            />
          </label>

          <label className="wpm-field">
            <span>정렬 순서 (지하층은 음수, 예: B6 = -6)</span>
            <input
              type="number"
              step={1}
              value={floorOrder}
              disabled={saving}
              required
              onChange={(event) => {
                setOrderTouched(true)
                setFloorOrder(event.target.value)
                setError('')
                requestIdRef.current = createParkingRequestId()
              }}
            />
          </label>

          <label className="wpm-field">
            <span>층 유형</span>
            <select
              value={floorType}
              disabled={saving}
              onChange={(event) => {
                setFloorType(event.target.value)
                setError('')
                requestIdRef.current = createParkingRequestId()
              }}
            >
              <option value="NORMAL">일반 (NORMAL)</option>
              <option value="VIP_ONLY">VIP 전용 (VIP_ONLY)</option>
            </select>
          </label>

          <label className="wpm-field">
            <span>설명 (선택, 최대 100자)</span>
            <textarea
              rows={2}
              value={description}
              maxLength={100}
              disabled={saving}
              placeholder="층 설명을 입력하세요"
              onChange={(event) => {
                setDescription(event.target.value)
                setError('')
                requestIdRef.current = createParkingRequestId()
              }}
            />
          </label>

          {error && <p className="wpm-alert" role="alert">{error}</p>}

          <div className="wpm-dialog__actions">
            <button type="button" className="btn btn--sm" disabled={saving} onClick={onClose}>
              취소
            </button>
            <button type="submit" className="btn btn--sm btn--dark" disabled={saving}>
              {saving ? '등록 중…' : '층 등록'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
