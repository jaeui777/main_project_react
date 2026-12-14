import { useEffect, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import Icon from '../common/Icon.jsx'
import useCurrentAdmin from '../../hooks/useCurrentAdmin.js'
import { EXCLUSIVE_MISUSE } from '../../data/parkingData.js'
import { OPEN_VIOLATION_COUNT } from '../../data/violationData.js'

const PENDING_APPROVAL_COUNT = 2 // TODO: 차량 등록 승인 API 연동
import { getPendingCount, REGISTER_CHANGED } from '../../api/registerApi.js'

// 사이드바 메뉴. 새 화면을 만들면 여기와 App.jsx 의 Route 를 같이 추가합니다.
const MENU = [
  { to: '/dashboard', label: '대시보드', icon: 'dashboard' },
  { to: '/occupancy', label: '실시간 점유 현황', icon: 'occupancy' },
  { to: '/cctv', label: 'CCTV 인식', icon: 'cctv' },
  { to: '/admin/vehicle-match', label: '번호판 매칭', icon: 'car' },
  { to: '/violations', label: '위반 주차', icon: 'violation', badge: OPEN_VIOLATION_COUNT, alert: true },
  { to: '/zones', label: '전용 구역 관리', icon: 'zone', badge: EXCLUSIVE_MISUSE.length },
  { to: '/approvals', label: '차량 등록 승인', icon: 'car', badge: PENDING_APPROVAL_COUNT },
  { to: '/wook', label: '주차장 · 구역 · 면', icon: 'parking' },
  { to: '/reports', label: '통계 리포트', icon: 'report' },
  { to: '/settings', label: '설정', icon: 'settings' },
  { to: '/members', label: '임시 회원 관리 페이지(임준희)', icon: 'car' },
]

function Sidebar() {
  const navigate = useNavigate()
  const { admin, branch, error } = useCurrentAdmin()
  const [pendingCount, setPendingCount] = useState(0)

  // 차량 등록 승인 대기 개수: 처음 한 번 + 승인 화면에서 처리할 때마다 다시 불러오기
  useEffect(() => {
    const load = () => getPendingCount().then(setPendingCount).catch(() => {})
    load()
    window.addEventListener(REGISTER_CHANGED, load)
    return () => window.removeEventListener(REGISTER_CHANGED, load)
  }, [])

  // 승인 메뉴에만 대기 개수 배지 붙이기
  const menu = MENU.map((item) => (item.to === '/approvals' ? { ...item, badge: pendingCount } : item))

  function handleLogout() {
    localStorage.removeItem('token')
    navigate('/login', { replace: true })
  }

  return (
    <aside className="sidebar">
      <div className="sidebar__logo">
        <span className="sidebar__logo-mark">P</span>
        PARKLINE
      </div>

      <div className="sidebar__branch">
        <span className="sidebar__branch-label">지점</span>
        <span className="sidebar__branch-name">
          {error ? '정보를 불러오지 못했습니다' : (branch?.name ?? '불러오는 중…')}
        </span>
      </div>

      <nav className="sidebar__nav">
        {menu.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) => `sidebar__link ${isActive ? 'is-active' : ''}`}
          >
            <Icon name={item.icon} />
            <span className="sidebar__link-label">{item.label}</span>
            {item.badge > 0 && (
              <span className={`sidebar__badge ${item.alert ? 'sidebar__badge--alert' : ''}`}>{item.badge}</span>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="sidebar__user">
        <span className="sidebar__avatar">{admin?.name?.[0] ?? '·'}</span>
        <div className="sidebar__user-info">
          <div className="sidebar__user-name">{admin?.name ?? '…'}</div>
          <div className="sidebar__user-role">{admin ? `${admin.loginId} · 관리자` : ''}</div>
        </div>
        <button type="button" className="sidebar__logout" onClick={handleLogout}>
          로그아웃
        </button>
      </div>
    </aside>
  )
}

export default Sidebar
