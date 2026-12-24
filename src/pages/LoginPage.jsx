import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import client, { errorMessage } from '../api/client.js'
import ChagokLogo from '../components/common/ChagokLogo.jsx'
import './LoginPage.css'

function LoginPage() {
    const navigate = useNavigate()
    const [loginId, setLoginId] = useState('')
    const [password, setPassword] = useState('')
    const [error, setError] = useState('')
    const [submitting, setSubmitting] = useState(false)

    async function handleSubmit(event) {
        event.preventDefault()
        if (!loginId.trim() || !password) {
            setError('아이디와 비밀번호를 입력해 주세요.')
            return
        }
        setError('')
        setSubmitting(true)
        try {
            // 토큰은 서버가 HttpOnly 쿠키로 내려주므로 따로 저장하지 않음
            await client.post('/login_admin', { loginId: loginId.trim(), password })
            navigate('/dashboard', { replace: true })
        } catch (err) {
            setError(errorMessage(err))
            setSubmitting(false)
        }
    }

    return (
        <main className="login">
            <form className="login__panel" aria-labelledby="login-title" onSubmit={handleSubmit} noValidate>
                <header className="login__header">
                    <div className="login__logo"><ChagokLogo markSize={36} /></div>
                    <h1 id="login-title">관리자 로그인</h1>
                </header>

                <label className="login__field">
                    <span className="login__label">아이디</span>
                    <input
                        className="login__input"
                        value={loginId}
                        onChange={(e) => setLoginId(e.target.value)}
                        autoComplete="username"
                        placeholder="아이디를 입력해 주세요"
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
                        placeholder="비밀번호를 입력해 주세요"
                    />
                </label>

                {error && (
                    <p className="login__error" role="alert">
                        {error}
                    </p>
                )}

                <button className="login__submit" type="submit" disabled={submitting}>
                    {submitting ? '로그인 중…' : '로그인'}
                </button>
                {(import.meta.env.DEV || import.meta.env.VITE_SHOW_TEST_LOGIN === 'true') && (
                    <button
                        className="login__test-account"
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                            setLoginId('admin01')
                            setPassword(import.meta.env.VITE_TEST_ADMIN_PASSWORD || '1234')
                            setError('')
                        }}
                    >
                        테스트 계정 입력 (admin01)
                    </button>
                )}
            </form>
        </main>
    )
}

export default LoginPage
