import { useEffect, useState } from 'react'
import client, { errorMessage } from '../api/client.js'

// HttpOnly 쿠키는 읽을 수 없으므로 서버에 현재 관리자 세션을 확인합니다.
export default function useAdminSession() {
    const [user, setUser] = useState(null)
    const [checking, setChecking] = useState(true)
    const [error, setError] = useState('')
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
        const controller = new AbortController()

        async function check() {
            try {
                const { data } = await client.get('/auth/user', {
                    signal: controller.signal,
                    skipAuthRedirect: true,
                })
                if (controller.signal.aborted) return
                if (data?.role !== 'ROLE_ADMIN') {
                    setError('관리자 계정으로 로그인해 주세요.')
                    return
                }
                setUser(data)
            } catch (err) {
                if (controller.signal.aborted) return
                if (err.response?.status !== 401) setError(errorMessage(err))
            } finally {
                if (!controller.signal.aborted) setChecking(false)
            }
        }

        check()
        return () => controller.abort()
    }, [attempt])

    function retry() {
        setUser(null)
        setError('')
        setChecking(true)
        setAttempt((value) => value + 1)
    }

    return { user, checking, error, retry }
}
