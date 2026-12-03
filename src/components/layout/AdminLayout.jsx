import { Outlet } from 'react-router-dom'
import Sidebar from './Sidebar.jsx'
import ToastProvider from '../common/ToastProvider.jsx'
import './AdminLayout.css'

// 왼쪽 사이드바 + 오른쪽 화면(Outlet) 구조. 모든 관리자 화면이 이 안에 그려집니다.
function AdminLayout() {
  return (
    <ToastProvider>
      <div className="admin">
        <Sidebar />
        <main className="admin__main">
          <Outlet />
        </main>
      </div>
    </ToastProvider>
  )
}

export default AdminLayout
