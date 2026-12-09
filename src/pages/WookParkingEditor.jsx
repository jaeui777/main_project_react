import { useRef, useState } from 'react'
import { errorMessage } from '../api/client.js'
import './WookParkingEditor.css'

const BASEMENT_LEVELS = [1, 2, 3, 4, 5]
const DESCRIPTION_LIMIT = 100

export default function WookParkingEditor({ kind, item, floorOrder = 1, onSave, onCancel }) {
  const isFloor = kind === 'floor'
  const isEditing = Boolean(item)
  const title = isFloor ? '층' : '구역'
  const [order, setOrder] = useState(floorOrder)
  const [name, setName] = useState('')
  const [floorType, setFloorType] = useState(item?.floorType ?? 'NORMAL')
  const [active, setActive] = useState(item?.active ?? true)
  const [description, setDescription] = useState(item?.description ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const submitLock = useRef(false)

  async function handleSubmit(event) {
    event.preventDefault()
    if (submitLock.current) return

    let values
    if (isEditing) {
      values = isFloor ? { floorType, active, description } : { active, description }
    } else if (isFloor) {
      values = { floorOrder: order }
    } else {
      const trimmedName = name.trim()
      if (!trimmedName) {
        setError('구역 이름을 입력해주세요.')
        return
      }
      values = { zoneName: trimmedName }
    }

    submitLock.current = true
    setSaving(true)
    setError('')
    try {
      await onSave(values)
    } catch (failure) {
      const message = failure?.isAxiosError ? errorMessage(failure) : failure?.message
      setError(message || '저장하지 못했습니다. 다시 시도해주세요.')
    } finally {
      submitLock.current = false
      setSaving(false)
    }
  }

  return (
    <form className="wook-parking-editor" onSubmit={handleSubmit}>
      <fieldset className="wook-parking-editor__fields" disabled={saving}>
        <legend className="wook-parking-editor__title">
          {isEditing ? `${isFloor ? item.floorName : `${item.zoneName} 구역`} 수정` : `${title} 등록`}
        </legend>

        {!isEditing && (isFloor ? (
          <label className="field">
            <span className="field__label">층</span>
            <select className="select" value={order} onChange={(event) => setOrder(Number(event.target.value))}>
              {BASEMENT_LEVELS.map((level) => <option key={level} value={level}>B{level}</option>)}
            </select>
          </label>
        ) : (
          <label className="field">
            <span className="field__label">구역 이름</span>
            <input className="input" value={name} onChange={(event) => setName(event.target.value)} maxLength={10} required autoFocus />
          </label>
        ))}

        {isEditing && (
          <>
            {isFloor && (
              <label className="field">
                <span className="field__label">층 유형</span>
                <select className="select" value={floorType} onChange={(event) => setFloorType(event.target.value)}>
                  <option value="NORMAL">일반</option>
                  <option value="VIP_ONLY">VIP 전용</option>
                </select>
              </label>
            )}
            <label className="field">
              <span className="field__label">사용 상태</span>
              <select className="select" value={String(active)} onChange={(event) => setActive(event.target.value === 'true')}>
                <option value="true">활성</option>
                <option value="false">비활성</option>
              </select>
            </label>
            <label className="field wook-parking-editor__description">
              <span className="field__label">설명 (최대 {DESCRIPTION_LIMIT}자)</span>
              <textarea
                className="input"
                rows={2}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={DESCRIPTION_LIMIT}
              />
            </label>
          </>
        )}
      </fieldset>

      {error && <p className="wook-parking-editor__error" role="alert">{error}</p>}
      <div className="wook-parking-editor__actions">
        <button type="button" className="btn btn--sm" disabled={saving} onClick={onCancel}>취소</button>
        <button type="submit" className="btn btn--sm btn--dark" disabled={saving}>
          <span aria-live="polite">{saving ? '저장 중…' : isEditing ? '저장' : '등록'}</span>
        </button>
      </div>
    </form>
  )
}
