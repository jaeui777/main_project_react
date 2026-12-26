import { matchPath } from 'react-router-dom'
import { floorOccupancyPath } from './occupancyNavigation.js'

/**
 * Builds the admin sidebar tree, including registered floor pages under 층별 주차 현황.
 * 사이드바에서 빠진 /parking, /reports, /testtest 라우트는 App.jsx에 그대로 남아 있습니다.
 */
export function buildSidebarNavigation(floors = []) {
  const floorChildren = floors.map((floor) => ({
    to: floorOccupancyPath(floor.floorId),
    label: floor.floorName,
  }))

  return [
    { to: '/dashboard', label: '대시보드', icon: 'dashboard' },
    {
      to: '/occupancy',
      label: '주차 현황',
      icon: 'parkingSquare',
      children: [
        {
          to: '/occupancy',
          label: '층별 주차 현황',
          end: true,
          activePrefixes: ['/occupancy/floors'],
          children: floorChildren,
        },
        { to: '/zones', label: '전용 주차구역 현황' },
        { to: '/wook', label: '주차면 배치 관리' },
      ],
    },
    {
      to: '/cctv',
      label: '차량 관제',
      icon: 'cctvCamera',
      children: [
        { to: '/cctv', label: 'CCTV 인식' },
        { to: '/violations', label: '위반주차' },
        { to: '/admin/vehicle-match', label: '번호판 매칭' },
      ],
    },
    {
      to: '/members',
      label: '회원 서비스',
      icon: 'users',
      children: [
        { to: '/members', label: '회원조회' },
        { to: '/vehicles', label: '등록 차량 조회' },
        { to: '/settings', label: '쿠폰 이벤트 관리' },
        { to: '/notifications/send', label: '공지사항 발송' },
      ],
    },
    { to: '/payments', label: '결제 내역', icon: 'creditCard' },
    {
      to: '/admin/wook-analysis/v2',
      label: '분석하기',
      icon: 'report',
      children: [
        { to: '/admin/wook-analysis/v2', label: '입차, 주차하기' },
        { to: '/admin/wook-live-analysis', label: '실시간 입차 분석' },
        { to: '/admin/wook-exit', label: '실시간 출차 분석' },
        { to: '/admin/nagagi', label: '출차 번호판 인식' },
        { to: '/admin/wook-parking-history', label: '주차 현황 확인' },
      ],
    },
    { to: '/chatbot', label: '챗봇', icon: 'chatbot' },
  ]
}

/** Returns true when a navigation item or any of its descendants matches the current pathname. */
export function isSidebarItemActive(item, pathname) {
  if (matchPath({ path: item.to, end: Boolean(item.end) }, pathname)) return true
  if (item.activePrefixes?.some((prefix) => matchPath({ path: prefix, end: false }, pathname))) return true
  return Boolean(item.children?.some((child) => isSidebarItemActive(child, pathname)))
}
