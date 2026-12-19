import { useEffect, useState } from 'react'
import { Link, Navigate, Outlet } from 'react-router-dom'
import { getLoginUser } from '../../api/adminApi.js'
import { errorMessage } from '../../api/client.js'

// 로그인했는지 서버에 물어본 뒤 화면을 보여 줌 (HttpOnly 쿠키는 JS로 읽을 수 없음)
function RequireAuth() {
    const [session, setSession] = useState('checking')
    const [error, setError] = useState('')

    useEffect(() => {
        let ignore = false // 화면이 사라진 뒤 도착한 응답은 무시

        getLoginUser()
            .then((user) => {
                if (ignore) return
                if (!Number.isSafeInteger(user?.id) || user.id <= 0) {
                    setError('관리자 로그인 정보를 확인할 수 없습니다. 서버 응답을 확인해 주세요.')
                    return
                }
                setSession(user.role === 'ROLE_ADMIN' ? 'admin' : 'login')
            })
            .catch((err) => {
                // 401은 client.js가 로그인 화면으로 보냄
                if (!ignore && err.response?.status !== 401) setError(errorMessage(err))
            })

        return () => {
            ignore = true
        }
    }, [])

    if (session === 'login') return <Navigate to="/login" replace />
    if (session === 'admin') return <Outlet />
    return (
        <main className="page-body">
            {error ? (
                <>
                    <p role="alert">{error}</p>
                    <Link className="btn" to="/login">로그인 화면으로</Link>
                </>
            ) : (
                <p role="status">로그인 정보를 확인하는 중입니다.</p>
            )}
        </main>
    )
}

export default RequireAuth