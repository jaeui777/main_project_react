import { useEffect, useState } from 'react'
import { getParkingSeats, getParkingZones } from '../api/wookParkingApi.js'
import { errorMessage } from '../api/client.js'
import { summarizeFloorOccupancy } from '../utils/floorOccupancy.js'
import { startParkingDbSync } from '../utils/parkingDbSync.js'

const REFRESH_INTERVAL = 10_000

// 전체 층 선택 화면에만 사용합니다. 진입·변경 이벤트·포커스·주기 조회를 직렬화해 최신 DB를 반영합니다.
export default function useFloorOccupancy(floors) {
  const [snapshot, setSnapshot] = useState(null)

  useEffect(() => {
    if (!floors?.length) return undefined
    const controller = new AbortController()
    const { signal } = controller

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
      }
    }

    const stop = startParkingDbSync(refresh, { intervalMs: REFRESH_INTERVAL })
    return () => {
      stop()
      controller.abort()
    }
  }, [floors])

  // 지점·층 목록이 변경된 경우 이전 목록의 수치를 새 목록에 표시하지 않습니다.
  return snapshot && snapshot.floors === floors ? snapshot.counts : {}
}
