import { useEffect, useState } from 'react'
import { NotificationContext } from './notificationContext.js'
import {
    getNotifications,
    openNotificationStream,
    PARKING_CHANGED,
    PUSH_INSTALLATIONS_CHANGED,
    readAllNotifications,
    readNotification,
    sendTestNotification,
} from '../../api/notificationApi.js'
import './Notification.css'

const TOAST_MS = 4000 // 오른쪽 아래 알림 토스트 표시 시간
const RETRY_MS = 5000 // 연결이 끊기면 다시 연결하기까지 기다리는 시간

// 관리자 화면 전체에서 알림을 관리 (AdminLayout에 한 번만 둠)
// - SSE 연결을 하나 열어 두고, 알림이 오면 목록에 추가 + 오른쪽 아래 토스트 4초
// - 종 아이콘(NotificationBell)은 useNotifications()로 목록을 꺼내 씀
function NotificationProvider({ children }) {
    const [notifications, setNotifications] = useState([])
    const [unreadCount, setUnreadCount] = useState(0)
    const [toasts, setToasts] = useState([])

    useEffect(() => {
        const controller = new AbortController()
        let retryTimer = null

        // 목록 새로 불러오기 (연결될 때마다: 끊겨 있던 동안 온 알림도 반영)
        async function loadList() {
            try {
                const data = await getNotifications()
                setNotifications(data.notifications)
                setUnreadCount(data.unreadCount)
            } catch {
                // 401은 client.js가 로그인 화면으로 보냄. 그 외 오류는 다음 연결 때 다시 시도
            }
        }

        function showToast(notification) {
            const id = notification.notificationId
            setToasts((list) => [...list, { id, text: `${notification.typeLabel} 관련 알림이 도착했습니다.` }])
            setTimeout(() => setToasts((list) => list.filter((toast) => toast.id !== id)), TOAST_MS)
        }

        function handleEvent(name, data) {
            if (name === 'connect') {
                loadList()
                // 연결이 끊긴 동안 등록·해제된 기기도 현재 목록으로 맞춥니다.
                window.dispatchEvent(new Event(PUSH_INSTALLATIONS_CHANGED))
            } else if (name === 'notification') {
                const notification = JSON.parse(data)
                setNotifications((list) => [notification, ...list].slice(0, 50))
                setUnreadCount((count) => count + 1)
                showToast(notification)
            } else if (name === PUSH_INSTALLATIONS_CHANGED) {
                window.dispatchEvent(new Event(PUSH_INSTALLATIONS_CHANGED))
            } else if(name == "parking"){
                // 입출차가 저장됨 -> 열려 있는 화면(대시보드 등)에 "다시 불러오세요" 알리기
                window.dispatchEvent(new Event(PARKING_CHANGED))
            }
        }

        async function connect() {
            try {
                await openNotificationStream(handleEvent, controller.signal)
                // 서버가 연결을 정상 종료(30분 시간 초과) → 바로 다시 연결
                if (!controller.signal.aborted) retryTimer = setTimeout(connect, 1000)
            } catch (error) {
                if (controller.signal.aborted) return // 화면을 떠나서 끊은 것
                if (error.status === 401 || error.status === 403) return // 로그인 문제 → 다시 연결하지 않음
                retryTimer = setTimeout(connect, RETRY_MS) // 서버 꺼짐·네트워크 오류 → 잠시 뒤 다시
            }
        }

        connect()
        return () => {
            controller.abort()
            clearTimeout(retryTimer)
        }
    }, [])

    // 알림 하나 읽음
    async function markRead(notificationId) {
        const target = notifications.find((n) => n.notificationId === notificationId)
        if (!target || target.read) return
        await readNotification(notificationId)
        setNotifications((list) => list.map((n) => (n.notificationId === notificationId ? { ...n, read: true } : n)))
        setUnreadCount((count) => Math.max(0, count - 1))
    }

    // 모두 읽음
    async function markAllRead() {
        await readAllNotifications()
        setNotifications((list) => list.map((n) => ({ ...n, read: true })))
        setUnreadCount(0)
    }

    const value = { notifications, unreadCount, markRead, markAllRead, sendTest: sendTestNotification }

    return (
        <NotificationContext.Provider value={value}>
            {children}
            <div className="noti-toast-stack" role="status" aria-live="polite">
                {toasts.map((toast) => (
                    <div key={toast.id} className="noti-toast">
                        <span className="noti-toast__dot" />
                        {toast.text}
                    </div>
                ))}
            </div>
        </NotificationContext.Provider>
    )
}

export default NotificationProvider
