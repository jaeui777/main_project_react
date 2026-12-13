import { useCallback, useEffect, useState } from 'react'
import { getAdmin, getBranch, getLoginUser } from '../api/adminApi.js'
import { errorMessage } from '../api/client.js'
import { getParkingFloors } from '../api/wookParkingApi.js'
import { sortOccupancyFloors } from '../utils/occupancyNavigation.js'

// 선택 화면과 기존 상세 화면이 동일한 관리자 지점의 층 목록을 사용합니다.
export default function useOccupancyFloors() {
  const [request, setRequest] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => {
    setRequest(null)
    setAttempt((previous) => previous + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller

    async function load() {
      try {
        const user = await getLoginUser()
        if (signal.aborted) return
        const admin = await getAdmin(user.id)
        if (signal.aborted) return
        const [branch, floors] = await Promise.all([
          getBranch(admin.branchId),
          getParkingFloors(signal, admin.branchId),
        ])
        if (!Array.isArray(floors)) throw new Error('층 목록 응답을 확인할 수 없습니다.')
        if (!signal.aborted) setRequest({ branch, floors: sortOccupancyFloors(floors) })
      } catch (error) {
        if (!signal.aborted) setRequest({ error: errorMessage(error) })
      }
    }

    load()
    return () => controller.abort()
  }, [attempt])

  return { branch: request?.branch, floors: request?.floors, error: request?.error, reload }
}
