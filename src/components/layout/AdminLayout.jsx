import { Outlet } from 'react-router-dom'
import Sidebar from './Sidebar.jsx'
import ToastProvider from '../common/ToastProvider.jsx'
import NotificationProvider from '../notification/NotificationProvider.jsx'
import './AdminLayout.css'

// 탐색 사이드바 옆에 현재 관리자 화면을 표시합니다.
function AdminLayout() {
  return (
    <ToastProvider>
      {/* 실시간 알림 (SSE 연결, 오른쪽 아래 토스트, 종 아이콘 목록) */}
      <NotificationProvider>
        <div className="admin">
          <Sidebar />
          <main className="admin__main">
            <Outlet />
          </main>
        </div>
      </NotificationProvider>
    </ToastProvider>
  )
}

export default AdminLayout
