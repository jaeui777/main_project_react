import { Outlet } from 'react-router-dom'
import Sidebar from './Sidebar.jsx'
import ToastProvider from '../common/ToastProvider.jsx'
import './AdminLayout.css'
import NotificationProvider from '../notification/NotificationProvider.jsx'

// 왼쪽 사이드바 + 오른쪽 화면(Outlet) 구조. 모든 관리자 화면이 이 안에 그려집니다.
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
