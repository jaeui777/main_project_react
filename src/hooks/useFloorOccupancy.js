import { useEffect, useState } from 'react'
import { getParkingSeats, getParkingZones, PARKING_OCCUPANCY_CHANGED } from '../api/wookParkingApi.js'
import { errorMessage } from '../api/client.js'
import { summarizeFloorOccupancy } from '../utils/floorOccupancy.js'

const REFRESH_INTERVAL = 10_000

// 전체 층 선택 화면에만 사용합니다. 이전 조회가 끝난 뒤 다음 조회를 예약합니다.
export default function useFloorOccupancy(floors) {
  const [snapshot, setSnapshot] = useState(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const handleOccupancyChanged = () => setAttempt((previous) => previous + 1)
    window.addEventListener(PARKING_OCCUPANCY_CHANGED, handleOccupancyChanged)
    return () => window.removeEventListener(PARKING_OCCUPANCY_CHANGED, handleOccupancyChanged)
  }, [])

  useEffect(() => {
    if (!floors?.length) return
    const controller = new AbortController()
    const { signal } = controller
    let timer

    async function refresh() {
      const entries = await Promise.all(floors.map(async (floor) => {
        try {
          const zones = await getParkingZones(floor.floorId, signal)
          const withSeats = await Promise.all(zones.map(async (zone) => ({
            ...zone, seats: await getParkingSeats(zone.zoneId, signal),
          })))
          return [floor.floorId, summarizeFloorOccupancy(floor, withSeats)]
        } catch (error) {
          return [floor.floorId, { error: errorMessage(error) }]
        }
      }))
      if (!signal.aborted) {
        setSnapshot({ floors, counts: Object.fromEntries(entries) })
        timer = window.setTimeout(refresh, REFRESH_INTERVAL)
      }
    }

    refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [floors, attempt])

  // 지점·층 목록이 변경된 경우 이전 목록의 수치를 새 목록에 표시하지 않습니다.
  return snapshot && snapshot.floors === floors ? snapshot.counts : {}
}
