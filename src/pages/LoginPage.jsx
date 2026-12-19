import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import client, { errorMessage } from '../api/client.js'
import useAdminSession from '../hooks/useAdminSession.js'
import './LoginPage.css'

// 관리자 로그인 화면
// 디자인: Figma 고객 앱 "로그인" 화면을 관리자 웹에 맞게 적용 (회원가입·멤버십 로그인은 고객 앱 전용이라 제외)
function LoginPage() {
    const navigate = useNavigate()
    const [loginId, setLoginId] = useState('')
    const [password, setPassword] = useState('')
    const [error, setError] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const { user, checking, error: sessionError, retry } = useAdminSession()

    // 이미 로그인한 상태로 /login 에 오면 대시보드로 보냄
    if (user) {
        return <Navigate to="/dashboard" replace />
    }

    async function handleSubmit(event) {
        event.preventDefault()
        if (!loginId.trim() || !password) {
            setError('아이디와 비밀번호를 입력해 주세요.')
            return
        }
        setError('')
        setSubmitting(true)
        try {
            // 서버가 Set-Cookie로 HttpOnly 쿠키를 발급합니다.
            await client.post('/login_admin', { loginId: loginId.trim(), password })
            // 쿠키 저장·전송까지 성공했는지 확인하고 이동합니다.
            const { data } = await client.get('/auth/user', { skipAuthRedirect: true })
            if (data?.role !== 'ROLE_ADMIN') {
                setError('관리자 계정으로 로그인해 주세요.')
                setSubmitting(false)
                return
            }
            navigate('/dashboard', { replace: true })
        } catch (err) {
            setError(errorMessage(err))
            setSubmitting(false)
        }
    }

    return (
        <main className="login">
            <form className="login__panel" onSubmit={handleSubmit} noValidate>
                <div className="login__logo">
                    <span className="login__logo-mark">C</span>
                    <span className="login__logo-text">HAGOK : 차곡</span>
                </div>
                <p className="login__desc">
                    층별 빈자리, 등급 전용 구역, 위반 주차까지
                    <br />
                    관리자 웹에서 한 번에.
                </p>

                <label className="login__field">
                    <span className="login__label">아이디</span>
                    <input
                        className="login__input"
                        value={loginId}
                        onChange={(e) => setLoginId(e.target.value)}
                        autoComplete="username"
                        autoFocus
                    />
                </label>

                <label className="login__field">
                    <span className="login__label">비밀번호</span>
                    <input
                        className="login__input"
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete="current-password"
                    />
                </label>

                {(error || sessionError) && (
                    <p className="login__error" role="alert">
                        {error || sessionError}
                    </p>
                )}
                {sessionError && <button type="button" onClick={retry}>연결 다시 확인</button>}

                <button className="login__submit" type="submit" disabled={submitting || checking}>
                    {checking ? '로그인 상태 확인 중…' : submitting ? '로그인 중…' : '로그인'}
                </button>

                <h1 className="login__headline">
                    자리부터 출차까지
                    <br />
                    한 화면에서 관리하세요.
                </h1>
            </form>
        </main>
    )
}

export default LoginPage
