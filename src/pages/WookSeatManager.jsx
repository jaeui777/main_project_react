import { useRef, useState } from 'react'
import { errorMessage } from '../api/client.js'
import { getSavedParkingSeats, saveRecognizedParkingSeats } from '../api/wookParkingApi.js'
import { numericSeatId } from '../data/wookSeatNumbers.js'

const SEAT_NO_MAX_LENGTH = 10

function recognizedSeatNumbers(result, zoneName) {
  const numbers = new Set()
  const bays = [...(result?.left ?? []), ...(result?.right ?? [])]

  for (const bay of bays) {
    const id = numericSeatId(String(bay.id))
    if (id === null || id === '0' || id.length > SEAT_NO_MAX_LENGTH) continue

    const paddedId = id.padStart(2, '0')
    const prefixedNumber = `${zoneName}-${paddedId}`
    numbers.add(prefixedNumber.length <= SEAT_NO_MAX_LENGTH ? prefixedNumber : paddedId)
  }

  return [...numbers]
}

export default function WookSeatManager({
  floorName, zoneName, result, saveDisabled, selectionDisabled, onSelectSeat, onSeatsSaved,
}) {
  const [isOpen, setIsOpen] = useState(false)
  const [savedSeats, setSavedSeats] = useState(null)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState(null)
  const operationInProgress = useRef(false)

  const recognized = recognizedSeatNumbers(result, zoneName)

  async function runOperation(action, perform) {
    if (operationInProgress.current) return

    operationInProgress.current = true
    setBusy(action)
    setMessage(null)
    try {
      await perform()
    } catch (error) {
      setMessage({ text: `${action}에 실패했습니다. ${errorMessage(error)}`, error: true })
    } finally {
      operationInProgress.current = false
      setBusy('')
    }
  }

  async function toggleSeats() {
    if (operationInProgress.current) return

    setIsOpen(!isOpen)
    if (isOpen) return

    await runOperation('조회', async () => {
      setSavedSeats(null)
      setSavedSeats(await getSavedParkingSeats(floorName, zoneName))
    })
  }

  async function saveRecognizedSeats() {
    await runOperation('저장', async () => {
      const { floor, zone, seats, savedCount } = await saveRecognizedParkingSeats(floorName, zoneName, recognized)
      setSavedSeats(seats)
      onSeatsSaved(floor, zone, seats)
      setMessage({ text: savedCount ? `주차면 ${savedCount}개를 저장했습니다.` : '인식된 주차면이 모두 등록되어 있습니다.' })
    })
  }

  return (
    <div className="wook-seat-management">
      <div className="wook-management-actions">
        <button
          type="button"
          className="btn btn--sm btn--dark"
          onClick={saveRecognizedSeats}
          disabled={saveDisabled || Boolean(busy) || recognized.length === 0}
        >
          {busy === '저장' ? '저장 중…' : '주차면 저장'}
        </button>
        <button type="button" className="btn btn--sm" onClick={toggleSeats} aria-expanded={isOpen} disabled={Boolean(busy)}>
          저장된 주차면
        </button>
      </div>
      {result && recognized.length === 0 && <p className="wook-management-message">인식된 주차면이 없습니다.</p>}
      {isOpen && (
        <>
          {busy === '조회' && <p className="wook-management-message" role="status">주차면을 불러오는 중…</p>}
          {savedSeats?.length > 0 && (
            <ul className="wook-saved-seat-list" aria-label="저장된 주차면">
              {savedSeats.map((seat) => (
                <li key={seat.seatId}>
                  <button type="button" className="btn btn--sm" disabled={selectionDisabled} onClick={() => onSelectSeat(seat)}>
                    {seat.seatNo}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {savedSeats?.length === 0 && busy !== '조회' && <p className="wook-management-message">저장된 주차면이 없습니다.</p>}
        </>
      )}
      {message && <p className="wook-management-message" role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </div>
  )
}
