import { useState } from 'react'
import { NavLink } from 'react-router-dom'
import Icon from '../common/Icon.jsx'
import { EXCLUSIVE_MISUSE } from '../../data/parkingData.js'
import { OPEN_VIOLATION_COUNT } from '../../data/violationData.js'
import { WookSidebarLink } from '../../pages/wook.jsx'

const PENDING_APPROVAL_COUNT = 2 // TODO: 차량 등록 승인 API 연동

// 사이드바 메뉴. 새 화면을 만들면 여기와 App.jsx 의 Route 를 같이 추가합니다.
const MENU = [
  { to: '/dashboard', label: '대시보드', icon: 'dashboard' },
  { to: '/occupancy', label: '실시간 점유 현황', icon: 'occupancy' },
  { to: '/cctv', label: 'CCTV 인식', icon: 'cctv' },
  { to: '/violations', label: '위반 주차', icon: 'violation', badge: OPEN_VIOLATION_COUNT, alert: true },
  { to: '/zones', label: '전용 구역 관리', icon: 'zone', badge: EXCLUSIVE_MISUSE.length },
  { to: '/approvals', label: '차량 등록 승인', icon: 'car', badge: PENDING_APPROVAL_COUNT },
  { to: '/parking', label: '주차장 · 구역 · 면', icon: 'parking' },
  { to: '/reports', label: '통계 리포트', icon: 'report' },
  { to: '/settings', label: '설정', icon: 'settings' },
]

const BRANCH_OPTIONS = ['본점 · 공영 주차장', '강남점 · 공영 주차장', '종로점 · 공영 주차장', '부산점 · 공영 주차장']

function Sidebar() {
  const [branch, setBranch] = useState(BRANCH_OPTIONS[0])

  return (
    <aside className="sidebar">
      <div className="sidebar__logo">
        <span className="sidebar__logo-mark">P</span>
        PARKLINE
      </div>

      <label className="sidebar__branch">
        <span className="sidebar__branch-label">지점</span>
        <select value={branch} onChange={(event) => setBranch(event.target.value)}>
          {BRANCH_OPTIONS.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
        <Icon name="chevronDown" size={14} className="sidebar__branch-icon" />
      </label>

      <nav className="sidebar__nav">
        {MENU.map((item) => (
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
        <WookSidebarLink />
      </nav>

      <div className="sidebar__user">
        <span className="sidebar__avatar">박</span>
        <div>
          <div className="sidebar__user-name">박서준</div>
          <div className="sidebar__user-role">주차운영팀 · 관리자</div>
        </div>
      </div>
    </aside>
  )
}

export default Sidebar
