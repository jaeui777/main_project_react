import ParkingAnalysisPage from './pages/ParkingAnalysisPage.jsx'
import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom'
import AdminLayout from './components/layout/AdminLayout.jsx'
import DashboardPage from './pages/DashboardPage.jsx'
import SettingsPage from './pages/SettingsPage.jsx'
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
import VehicleMatchPage from './pages/VehicleMatchPage.jsx'
import VehicleListPage from './pages/VehicleListPage.jsx'
import SendNotificationPage from './pages/SendNotificationPage.jsx'
import PaymentListPage from './pages/PaymentListPage.jsx'
import ChatbotPage from './pages/ChatbotPage.jsx'
import WeeklyPrintPage from './pages/WeeklyPrintPage.jsx'
import WookAnalysisPageV2 from './pages/WookAnalysisPageV2.jsx'
import WookLiveAnalysisPage from './pages/WookLiveAnalysisPage.jsx'
import WookParkingHistoryPage from './pages/WookParkingHistoryPage.jsx'
import WookParkingOnlyPage from './pages/WookParkingOnlyPage.jsx'
import WookExitPage from './pages/WookExitPage.jsx'
import NagagiPage from './pages/NagagiPage.jsx'

// 관리자 웹 라우트. 메뉴 목록은 components/layout/Sidebar.jsx에 있습니다.
function App() {
  return (
    <Routes>
      <Route path="login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        {/* PDF로 저장하는 화면이라 사이드바 없이 띄움 */}
        <Route path="reports/weekly" element={<WeeklyPrintPage />} />
        <Route element={<AdminLayout />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="notifications/send" element={<SendNotificationPage />} />
          <Route path="occupancy" element={<OccupancyEntry />} />
          <Route path="occupancy/floors/:floorId" element={<OccupancyPage />} />
          <Route path="cctv" element={<CctvPage />} />
          <Route path="admin/vehicle-match" element={<VehicleMatchPage />} />
          <Route path="admin/wook-parking-only" element={<WookParkingOnlyPage />} />
          <Route path="admin/wook-analysis/v2" element={<WookAnalysisPageV2 />} />
          <Route path="admin/wook-parking-history" element={<WookParkingHistoryPage />} />
          <Route path="admin/wook-live-analysis" element={<WookLiveAnalysisPage />} />
          <Route path="admin/wook-exit" element={<WookExitPage />} />
          <Route path="admin/nagagi" element={<NagagiPage />} />
          <Route path="violations" element={<ViolationPage />} />
          <Route path="zones" element={<ZonePage />} />
          <Route path="parking" element={<ParkingManagePage />} />
          <Route path="vehicles" element={<VehicleListPage />} />
          <Route path="payments" element={<PaymentListPage />} />
          <Route path="reports" element={<ComingSoonPage title="통계관리" />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="chatbot" element={<ChatbotPage />} />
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
