import { useEffect, useState } from 'react'
import { Outlet } from 'react-router-dom'
import { getLoginUser } from '../../api/adminApi.js'
import { errorMessage } from '../../api/client.js'

// 로그인했는지 서버에 물어본 뒤 화면을 보여 줌 (HttpOnly 쿠키는 JS로 읽을 수 없음)
function RequireAuth() {
    const [checked, setChecked] = useState(false)   // 서버가 로그인했는지 식별하는 상태
    const [error, setError] = useState('')

    useEffect(() => {
        let ignore = false // 화면이 사라진 뒤 도착한 응답은 무시

        getLoginUser()
            .then(() => {
                if (!ignore) setChecked(true)
            })
            .catch((err) => {
                // 401은 client.js가 로그인 화면으로 보냄
                if (!ignore && err.response?.status !== 401) setError(errorMessage(err))
            })

        return () => {
            ignore = true
        }
    }, [])

    if (error) return <p role="alert">{error}</p>
    return checked ? <Outlet /> : null
}

export default RequireAuth