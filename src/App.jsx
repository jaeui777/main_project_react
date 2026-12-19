import ParkingAnalysisPage from './pages/ParkingAnalysisPage.jsx'
import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom'
import AdminLayout from './components/layout/AdminLayout.jsx'
import DashboardPage from './pages/DashboardPage.jsx'
import OccupancyPage from './pages/OccupancyPage.jsx'
import OccupancyFloorSelectPage from './pages/OccupancyFloorSelectPage.jsx'
import { hasOccupancySelection } from './utils/occupancyNavigation.js'
import CctvPage from './pages/CctvPage.jsx'
import ViolationPage from './pages/ViolationPage.jsx'
import ZonePage from './pages/ZonePage.jsx'
import ParkingManagePage from './pages/ParkingManagePage.jsx'
import ComingSoonPage from './pages/ComingSoonPage.jsx'
import WookPage from './pages/wook.jsx'
import LoginPage from './pages/LoginPage.jsx'
import RequireAuth from './components/layout/RequireAuth.jsx'
import MemberManagePage from './pages/MemberManagePage.jsx'
// import ApprovalPage from './pages/ApprovalPage.jsx'
import VehicleMatchPage from './pages/VehicleMatchPage.jsx'
import VehicleListPage from './pages/VehicleListPage.jsx'
import SendNotificationPage from './pages/SendNotificationPage.jsx'

// 관리자 웹 라우트. 사이드바 메뉴 목록은 components/layout/Sidebar.jsx 에 있음
function App() {
  return (
    <Routes>
      <Route path="login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<AdminLayout />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="notifications/send" element={<SendNotificationPage />} />
          <Route path="occupancy" element={<OccupancyEntry />} />
          <Route path="occupancy/floors/:floorId" element={<OccupancyPage />} />
          <Route path="cctv" element={<CctvPage />} />
          <Route path="admin/vehicle-match" element={<VehicleMatchPage />} />
          <Route path="violations" element={<ViolationPage />} />
          <Route path="zones" element={<ZonePage />} />
          <Route path="parking" element={<ParkingManagePage />} />
          <Route path="vehicles" element={<VehicleListPage />} />
          <Route path="reports" element={<ComingSoonPage title="통계 리포트" />} />
          <Route path="settings" element={<ComingSoonPage title="설정" />} />
          <Route path="wook" element={<WookPage />} />
          <Route path="members" element={<MemberManagePage />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
          <Route path="/testtest" element={<ParkingAnalysisPage />} />
        </Route>
      </Route>
    </Routes>
  )
}

// 기존 /occupancy?floor=B2&space=... 링크는 상세 화면으로 계속 연결합니다.
function OccupancyEntry() {
  const [params] = useSearchParams()
  return hasOccupancySelection(params) ? <OccupancyPage /> : <OccupancyFloorSelectPage />
}

export default App
