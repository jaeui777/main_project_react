import { matchPath } from 'react-router-dom'
import { floorOccupancyPath } from './occupancyNavigation.js'

/** Builds the admin sidebar tree, including registered floor pages under 점유현황. */
export function buildSidebarNavigation(floors = []) {
  const floorChildren = floors.map((floor) => ({
    to: floorOccupancyPath(floor.floorId),
    label: floor.floorName,
  }))

  return [
    { to: '/dashboard', label: '대시보드', icon: 'dashboard' },
    {
      to: '/occupancy',
      label: '실시간 점유현황',
      icon: 'occupancy',
      children: [
        {
          to: '/occupancy',
          label: '점유현황',
          end: true,
          activePrefixes: ['/occupancy/floors'],
          children: floorChildren,
        },
        { to: '/wook', label: '주차장·구역·면' },
      ],
    },
    {
      to: '/cctv',
      label: 'CCTV 인식',
      icon: 'cctv',
      children: [
        { to: '/cctv', label: 'CCTV 인식' },
        { to: '/admin/vehicle-match', label: '번호판 매칭' },
      ],
    },
    {
      to: '/violations',
      label: '주차장 관리',
      icon: 'parking',
      children: [
        { to: '/violations', label: '위반주차' },
        { to: '/zones', label: '전용구역현황' },
        { to: '/members', label: '회원조회' },
        { to: '/vehicles', label: '등록차량목록' },
        { to: '/payments', label: '결제내역' },
      ],
    },
    {
      to: '/parking',
      label: '설정',
      icon: 'settings',
      children: [
        { to: '/parking', label: '주차장·구역·주차면 관리' },
        { to: '/settings', label: '이벤트 관리' },
        { to: '/reports', label: '통계관리' },
        { to: '/testtest', label: '차량 추적 및 주차 분석' },
      ],
    },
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
    { to: '/notifications/send', label: '공지사항 보내기', icon: 'bell' },
  ]
}

/** Returns true when a navigation item or any of its descendants matches the current pathname. */
export function isSidebarItemActive(item, pathname) {
  if (matchPath({ path: item.to, end: Boolean(item.end) }, pathname)) return true
  if (item.activePrefixes?.some((prefix) => matchPath({ path: prefix, end: false }, pathname))) return true
  return Boolean(item.children?.some((child) => isSidebarItemActive(child, pathname)))
}
