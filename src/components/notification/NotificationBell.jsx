import { useEffect, useRef, useState } from 'react'
import Icon from '../common/Icon.jsx'
import { useToast } from '../common/toastContext.js'
import { errorMessage } from '../../api/client.js'
import { useNotifications } from './notificationContext.js'

// '2026-12-09T17:39:54.02' → '12-09 17:39'
function formatTime(value) {
    return value ? value.slice(5, 16).replace('T', ' ') : ''
}

// 헤더의 종 아이콘 + 알림 목록 패널
function NotificationBell() {
    const notification = useNotifications()
    const showToast = useToast()
    const [open, setOpen] = useState(false)
    const boxRef = useRef(null)

    // 패널이 열려 있을 때 바깥을 클릭하거나 Esc를 누르면 닫기
    useEffect(() => {
        if (!open) return
        function handlePointerDown(event) {
            if (!boxRef.current?.contains(event.target)) setOpen(false)
        }
        function handleKeyDown(event) {
            if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', handlePointerDown)
        document.addEventListener('keydown', handleKeyDown)
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown)
            document.removeEventListener('keydown', handleKeyDown)
        }
    }, [open])

    if (!notification) return null // NotificationProvider 밖(로그인 화면 등)에서는 표시하지 않음
    const { notifications, unreadCount, connected, markRead, markAllRead, sendTest } = notification
    const statusText = connected ? '실시간 연결됨' : '실시간 연결 끊김'

    // 버튼 동작 실행, 실패하면 아래 가운데 토스트로 오류 표시
    async function run(action) {
        try {
            await action()
        } catch (error) {
            showToast(errorMessage(error))
        }
    }

    return (
        <div className="noti-bell" ref={boxRef}>
            <button
                type="button"
                className="noti-bell__button"
                aria-label={`알림 (안 읽음 ${unreadCount}개, ${statusText})`}
                title={statusText}
                aria-expanded={open}
                onClick={() => setOpen((value) => !value)}
            >
                <Icon name="bell" size={18} />
                {unreadCount > 0 && <span className="noti-bell__badge">{unreadCount > 99 ? '99+' : unreadCount}</span>}
                <span className={`noti-bell__status ${connected ? 'is-on' : ''}`} />
            </button>

            {open && (
                <div className="noti-panel" role="dialog" aria-label="알림 목록">
                    <div className="noti-panel__head">
                        <strong>알림</strong>
                        <button type="button" onClick={() => run(markAllRead)} disabled={unreadCount === 0}>
                            모두 읽음
                        </button>
                    </div>

                    {notifications.length === 0 ? (
                        <p className="noti-panel__empty">알림이 없습니다.</p>
                    ) : (
                        <ul className="noti-panel__list">
                            {notifications.map((item) => (
                                <li key={item.notificationId}>
                                    <button
                                        type="button"
                                        className={`noti-item ${item.read ? '' : 'is-unread'}`}
                                        onClick={() => run(() => markRead(item.notificationId))}
                                    >
                                        <span className="noti-item__type">{item.typeLabel}</span>
                                        <span className="noti-item__time">{formatTime(item.createdAt)}</span>
                                        <span className="noti-item__message">{item.message}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}

                    <div className="noti-panel__foot">
                        <button type="button" onClick={() => run(sendTest)}>
                            테스트 알림 보내기
                        </button>
                    </div>
                </div>
            )}
        </div>
    )
}

export default NotificationBell