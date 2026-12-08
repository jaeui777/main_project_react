import { Navigate, Outlet } from 'react-router-dom'

// 토큰이 없으면 로그인 화면으로 보냄
function RequireAuth() {
    const token = localStorage.getItem('token')
    return token ? <Outlet /> : <Navigate to="/login" replace />
}

export default RequireAuth