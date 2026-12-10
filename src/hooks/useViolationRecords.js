import { useCallback, useEffect, useState } from 'react'
import { getViolationRecords } from '../api/violationApi.js'
import { errorMessage } from '../api/client.js'

// 위반 주차 페이지의 왼쪽 목록에서만 사용합니다. 오른쪽 프로토타입과 별개입니다.
export default function useViolationRecords() {
  const [state, setState] = useState({ items: [], loading: true, error: '', lastFetchedAt: null })
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion((value) => value + 1), [])

  useEffect(() => {
    let disposed = false
    let timer
    let controller

    async function load() {
      controller = new AbortController()
      try {
        const items = await getViolationRecords(controller.signal)
        if (!disposed) setState({ items, loading: false, error: '', lastFetchedAt: Date.now() })
      } catch (error) {
        if (!disposed && !controller.signal.aborted) {
          setState((previous) => ({ ...previous, loading: false, error: errorMessage(error) }))
        }
      } finally {
        // 이전 요청이 끝난 뒤 예약하여 느린 응답도 순서가 뒤바뀌지 않도록 합니다.
        if (!disposed) timer = setTimeout(load, 5000)
      }
    }

    load()
    return () => {
      disposed = true
      clearTimeout(timer)
      controller?.abort()
    }
  }, [version])

  return { ...state, refresh }
}
