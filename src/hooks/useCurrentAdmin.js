import { useEffect, useState } from 'react'
import { getAdmin, getBranch, getLoginUser } from '../api/adminApi.js'
import { errorMessage } from '../api/client.js'

// 로그인한 관리자와 그 관리자의 지점 정보를 불러옴
function useCurrentAdmin() {
  const [admin, setAdmin] = useState(null)
  const [branch, setBranch] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let ignore = false // 화면이 사라진 뒤 도착한 응답은 무시

    async function load() {
      try {
        // 토큰으로 로그인한 관리자 id 확인 → 관리자 정보 → 지점 정보
        const loginUser = await getLoginUser()
        if (ignore) return
        const me = await getAdmin(loginUser.id)
        if (ignore) return
        setAdmin(me)

        const myBranch = await getBranch(me.branchId)
        if (!ignore) setBranch(myBranch)
      } catch (err) {
        // 401은 client.js 가 /login 으로 보내므로 여기서는 나머지 오류만 표시
        if (!ignore) setError(errorMessage(err))
      }
    }

    load()
    return () => {
      ignore = true
    }
  }, [])

  return { admin, branch, error }
}

export default useCurrentAdmin
