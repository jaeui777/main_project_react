import { Navigate, Outlet } from 'react-router-dom'
import useAdminSession from '../../hooks/useAdminSession.js'

// 서버가 쿠키를 검증한 뒤 관리자 화면을 엽니다.
function RequireAuth() {
    const { user, checking, error, retry } = useAdminSession()
    if (checking) return <p role="status">로그인 상태 확인 중…</p>
    if (error) {
        return (
            <main>
                <p role="alert">{error}</p>
                <button type="button" onClick={retry}>다시 시도</button>
                <a href="/login">로그인 화면으로</a>
            </main>
        )
    }
    return user ? <Outlet /> : <Navigate to="/login" replace />
}

export default RequireAuth
