import axios from 'axios'

// 모든 API 요청이 공통으로 쓰는 axios 인스턴스
const client = axios.create({
    baseURL: import.meta.env.VITE_API_URL,
    withCredentials: true,
})

// 이전 웹에서 저장한 JWT 또는 "undefined" 값을 정리합니다.
// HttpOnly 인증 쿠키는 브라우저가 보관하고 전송합니다.
localStorage.removeItem('token')

export function redirectToLogin() {
    if (window.location.pathname !== '/login') window.location.replace('/login')
}

// 세션 확인과 로그인 실패는 호출한 화면이 처리합니다.
client.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.response?.status === 401 && !error.config?.skipAuthRedirect &&
            !error.config?.url?.startsWith('/login')) {
            redirectToLogin()
        }
        return Promise.reject(error)
    },
)

// 서버 에러 응답(ApiErrorResponse)에서 사용자에게 보여 줄 메시지 꺼내기
export function errorMessage(error) {
    return error.response?.data?.message ?? '서버에 연결할 수 없습니다.'
}

export default client
