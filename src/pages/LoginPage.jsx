import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import client, { errorMessage } from '../api/client.js'

// 관리자 로그인 화면
function LoginPage() {
    const navigate = useNavigate()
    const [loginId, setLoginId] = useState('')
    const [password, setPassword] = useState('')
    const [error, setError] = useState('')

    async function handleSubmit(event) {
        event.preventDefault()
        setError('')
        try {
            // 응답: { token, role: "ROLE_ADMIN", id: adminId }
            const { data } = await client.post('/login_admin', { loginId, password })
            localStorage.setItem('token', data.token)
            localStorage.setItem('adminId', data.id)
            navigate('/dashboard', { replace: true })
        } catch (err) {
            setError(errorMessage(err))
        }
    }

    return (
        <form onSubmit={handleSubmit} style={{ maxWidth: 320, margin: '120px auto', display: 'grid', gap: 12 }}>
            <h1>차곡(Chagok) 관리자 로그인</h1>
            <input placeholder="아이디" value={loginId} onChange={(e) => setLoginId(e.target.value)} />
            <input type="password" placeholder="비밀번호" value={password} onChange={(e) => setPassword(e.target.value)} />
            {error && <p style={{ color: 'crimson' }}>{error}</p>}
            <button type="submit">로그인</button>
        </form>
    )
}

export default LoginPage