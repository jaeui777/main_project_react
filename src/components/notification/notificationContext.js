import { createContext, useContext } from 'react'

export const NotificationContext = createContext(null)

// 알림 목록·안 읽은 개수·읽음 처리 함수를 꺼내 쓰기
// const { notifications, unreadCount, markRead, markAllRead, sendTest } = useNotifications()
export function useNotifications() {
    return useContext(NotificationContext)
}