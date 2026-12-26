import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSidebarNavigation, isSidebarItemActive } from '../src/utils/sidebarNavigation.js'

test('사이드바 메뉴 트리에 실시간 점유현황과 CCTV 인식 하위 메뉴 및 통계관리가 포함된다', () => {
  const nav = buildSidebarNavigation([
    { floorId: 10, floorName: 'B1' },
    { floorId: 20, floorName: 'B2' },
    { floorId: 30, floorName: 'B3' },
  ])

  assert.deepEqual(nav.map((item) => item.label), ['대시보드', '실시간 점유현황', 'CCTV 인식', '주차장 관리', '설정', '분석하기', '챗봇', '공지사항 보내기'])

  const occupancy = nav[1]
  assert.deepEqual(occupancy.children.map((child) => child.label), ['점유현황', '주차장·구역·면'])
  assert.deepEqual(
    occupancy.children[0].children,
    [
      { to: '/occupancy/floors/10', label: 'B1' },
      { to: '/occupancy/floors/20', label: 'B2' },
      { to: '/occupancy/floors/30', label: 'B3' },
    ],
  )

  const cctv = nav[2]
  assert.deepEqual(cctv.children.map((child) => child.label), ['CCTV 인식', '번호판 매칭'])

  const parkingManage = nav[3]
  assert.deepEqual(
    parkingManage.children.map((child) => child.label),
    ['위반주차', '전용구역현황', '회원조회', '등록차량목록', '결제내역'],
  )

  const settings = nav[4]
  assert.deepEqual(
    settings.children.map((child) => child.label),
    ['주차장·구역·주차면 관리', '이벤트 관리', '통계관리', '차량 추적 및 주차 분석'],
  )

  const analysis = nav[5]
  assert.deepEqual(analysis, {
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
  })
  assert.equal(isSidebarItemActive(analysis, '/admin/wook-parking-only'), false)
  assert.equal(isSidebarItemActive(analysis, '/admin/wook-analysis/v2'), true)
  assert.equal(isSidebarItemActive(analysis.children[0], '/admin/wook-analysis/v2'), true)
  assert.equal(isSidebarItemActive(analysis.children[1], '/admin/wook-analysis/v2'), false)
  assert.equal(isSidebarItemActive(analysis.children[2], '/admin/wook-analysis/v2'), false)
  assert.equal(isSidebarItemActive(analysis.children[3], '/admin/wook-analysis/v2'), false)
  assert.equal(isSidebarItemActive(analysis, '/admin/wook-live-analysis'), true)
  assert.equal(isSidebarItemActive(analysis.children[0], '/admin/wook-live-analysis'), false)
  assert.equal(isSidebarItemActive(analysis.children[1], '/admin/wook-live-analysis'), true)
  assert.equal(isSidebarItemActive(analysis.children[2], '/admin/wook-live-analysis'), false)
  assert.equal(isSidebarItemActive(analysis.children[3], '/admin/wook-live-analysis'), false)
  assert.equal(isSidebarItemActive(analysis, '/admin/wook-exit'), true)
  assert.equal(isSidebarItemActive(analysis.children[0], '/admin/wook-exit'), false)
  assert.equal(isSidebarItemActive(analysis.children[1], '/admin/wook-exit'), false)
  assert.equal(isSidebarItemActive(analysis.children[2], '/admin/wook-exit'), true)
  assert.equal(isSidebarItemActive(analysis.children[3], '/admin/wook-exit'), false)
  assert.equal(isSidebarItemActive(analysis, '/admin/wook-parking-history'), true)
  assert.equal(isSidebarItemActive(analysis.children[0], '/admin/wook-parking-history'), false)
  assert.equal(isSidebarItemActive(analysis.children[1], '/admin/wook-parking-history'), false)
  assert.equal(isSidebarItemActive(analysis.children[2], '/admin/wook-parking-history'), false)
  assert.equal(isSidebarItemActive(analysis.children[3], '/admin/wook-parking-history'), false)
  assert.equal(isSidebarItemActive(analysis.children[4], '/admin/wook-parking-history'), true)
  assert.equal(isSidebarItemActive(analysis, '/admin/nagagi'), true)
  analysis.children.forEach((child) => {
    assert.equal(isSidebarItemActive(child, '/admin/nagagi'), child.to === '/admin/nagagi')
  })
  assert.equal(isSidebarItemActive(analysis, '/admin/wook-live-parking'), false)
  assert.equal(isSidebarItemActive(settings, '/admin/wook-analysis/v2'), false)
  assert.equal(isSidebarItemActive(settings, '/admin/wook-parking-only'), false)
  assert.equal(isSidebarItemActive(settings, '/admin/wook-parking-history'), false)
  assert.equal(isSidebarItemActive(settings, '/admin/wook-live-analysis'), false)
  assert.equal(isSidebarItemActive(settings, '/admin/wook-exit'), false)
  assert.equal(isSidebarItemActive(settings, '/admin/nagagi'), false)
})

test('새 주차층이 전달되면 점유현황 하위 메뉴에 해당 층 경로가 추가된다', () => {
  const nav = buildSidebarNavigation([
    { floorId: 10, floorName: 'B1' },
    { floorId: 20, floorName: 'B2' },
    { floorId: 30, floorName: 'B3' },
    { floorId: 40, floorName: 'B4' },
  ])

  const floorsMenu = nav[1].children[0].children
  assert.equal(floorsMenu.length, 4)
  assert.deepEqual(floorsMenu[3], { to: '/occupancy/floors/40', label: 'B4' })
})

test('점유현황과 선택층 경로에서 상위 그룹과 하위 층 메뉴 활성 상태가 올바르게 판별된다', () => {
  const nav = buildSidebarNavigation([
    { floorId: 10, floorName: 'B1' },
    { floorId: 20, floorName: 'B2' },
  ])
  const occupancyGroup = nav[1]
  const occupancyOverview = occupancyGroup.children[0]
  const floorB2 = occupancyOverview.children[1]
  const wookItem = occupancyGroup.children[1]

  assert.equal(isSidebarItemActive(occupancyGroup, '/occupancy'), true)
  assert.equal(isSidebarItemActive(occupancyOverview, '/occupancy'), true)
  assert.equal(isSidebarItemActive(floorB2, '/occupancy'), false)

  assert.equal(isSidebarItemActive(occupancyGroup, '/occupancy/floors/20'), true)
  assert.equal(isSidebarItemActive(occupancyOverview, '/occupancy/floors/20'), true)
  assert.equal(isSidebarItemActive(floorB2, '/occupancy/floors/20'), true)
  assert.equal(isSidebarItemActive(wookItem, '/occupancy/floors/20'), false)

  assert.equal(isSidebarItemActive(occupancyGroup, '/wook'), true)
  assert.equal(isSidebarItemActive(occupancyOverview, '/wook'), false)
  assert.equal(isSidebarItemActive(wookItem, '/wook'), true)
})
