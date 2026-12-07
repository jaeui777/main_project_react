import axios from 'axios'

// 모든 API 요청이 공통으로 쓰는 axios 인스턴스
const client = axios.create({
    baseURL: import.meta.env.VITE_API_URL,
})

// 요청마다 저장된 토큰을 Authorization 헤더에 붙임
client.interceptors.request.use((config) => {
    const token = localStorage.getItem('token')
    if (token) config.headers.Authorization = `Bearer ${token}`
    return config
})

// 401(토큰 없음·만료·삭제된 관리자)이면 토큰 지우고 로그인 화면으로
client.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.response?.status === 401 && !error.config.url.startsWith('/login')) {
            localStorage.removeItem('token')
            localStorage.removeItem('adminId')
            window.location.href = '/login'
        }
        return Promise.reject(error)
    },
)

// 서버 에러 응답(ApiErrorResponse)에서 사용자에게 보여 줄 메시지 꺼내기
export function errorMessage(error) {
    return error.response?.data?.message ?? '서버에 연결할 수 없습니다.'
}

export default client