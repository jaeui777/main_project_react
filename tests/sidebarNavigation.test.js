import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSidebarNavigation, isSidebarItemActive } from '../src/utils/sidebarNavigation.js'

const allPaths = (items) => items.flatMap((item) => [item.to, ...allPaths(item.children ?? [])])

test('사이드바 최상위 메뉴는 7개이며 지정된 순서와 하위 메뉴를 가진다', () => {
  const nav = buildSidebarNavigation([
    { floorId: 10, floorName: 'B1' },
    { floorId: 20, floorName: 'B2' },
    { floorId: 30, floorName: 'B3' },
  ])

  assert.deepEqual(nav.map((item) => item.label), ['대시보드', '주차 현황', '차량 관제', '회원 서비스', '결제 내역', '분석하기', '챗봇'])
  assert.deepEqual(nav.map((item) => item.icon), ['dashboard', 'parkingSquare', 'cctvCamera', 'users', 'creditCard', 'report', 'chatbot'])

  const parkingStatus = nav[1]
  assert.deepEqual(parkingStatus.children.map((child) => child.label), ['층별 주차 현황', '전용 주차구역 현황', '주차면 배치 관리'])
  assert.deepEqual(parkingStatus.children.map((child) => child.to), ['/occupancy', '/zones', '/wook'])
  assert.equal(parkingStatus.children[2].children, undefined)
  assert.deepEqual(
    parkingStatus.children[0].children,
    [
      { to: '/occupancy/floors/10', label: 'B1' },
      { to: '/occupancy/floors/20', label: 'B2' },
      { to: '/occupancy/floors/30', label: 'B3' },
    ],
  )

  const control = nav[2]
  assert.deepEqual(control.children.map((child) => child.label), ['CCTV 인식', '위반주차', '번호판 매칭'])
  assert.deepEqual(control.children.map((child) => child.to), ['/cctv', '/violations', '/admin/vehicle-match'])

  const members = nav[3]
  assert.deepEqual(members.children.map((child) => child.label), ['회원조회', '등록 차량 조회', '쿠폰 이벤트 관리', '공지사항 발송'])
  assert.deepEqual(members.children.map((child) => child.to), ['/members', '/vehicles', '/settings', '/notifications/send'])

  assert.deepEqual(nav[4], { to: '/payments', label: '결제 내역', icon: 'creditCard' })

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
  assert.deepEqual(nav[6], { to: '/chatbot', label: '챗봇', icon: 'chatbot' })
})

test('사이드바에서 제거된 메뉴는 노출되지 않고, 이동한 메뉴는 중복되지 않는다', () => {
  const paths = allPaths(buildSidebarNavigation([{ floorId: 10, floorName: 'B1' }]))
  for (const removed of ['/parking', '/reports', '/testtest']) {
    assert.equal(paths.includes(removed), false, `${removed} 노출됨`)
  }
  const leaves = ['/zones', '/wook','/violations', '/members', '/vehicles', '/settings', '/notifications/send', '/payments']
  for (const path of leaves) {
    // 그룹 대표 경로(to)와 첫 하위 메뉴가 같은 경우를 제외하면 한 번만 등장해야 한다
    const count = paths.filter((p) => p === path).length
    assert.ok(count <= 2 && (count === 1 || path === '/members'), `${path} ${count}회 등장`)
  }
})

test('새 주차층이 전달되면 층별 주차 현황 하위 메뉴에 해당 층 경로가 추가된다', () => {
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

test('층별 주차 현황과 선택층 경로에서 상위 그룹과 하위 층 메뉴 활성 상태가 올바르게 판별된다', () => {
  const nav = buildSidebarNavigation([
    { floorId: 10, floorName: 'B1' },
    { floorId: 20, floorName: 'B2' },
  ])
  const parkingStatus = nav[1]
  const floorOverview = parkingStatus.children[0]
  const floorB2 = floorOverview.children[1]
  const zonesItem = parkingStatus.children[1]

  assert.equal(isSidebarItemActive(parkingStatus, '/occupancy'), true)
  assert.equal(isSidebarItemActive(floorOverview, '/occupancy'), true)
  assert.equal(isSidebarItemActive(floorB2, '/occupancy'), false)

  assert.equal(isSidebarItemActive(parkingStatus, '/occupancy/floors/20'), true)
  assert.equal(isSidebarItemActive(floorOverview, '/occupancy/floors/20'), true)
  assert.equal(isSidebarItemActive(floorB2, '/occupancy/floors/20'), true)
  assert.equal(isSidebarItemActive(zonesItem, '/occupancy/floors/20'), false)

  assert.equal(isSidebarItemActive(parkingStatus, '/zones'), true)
  assert.equal(isSidebarItemActive(floorOverview, '/zones'), false)
  assert.equal(isSidebarItemActive(zonesItem, '/zones'), true)

  const layoutItem = parkingStatus.children[2]
  assert.equal(isSidebarItemActive(parkingStatus, '/wook'), true)
  assert.equal(isSidebarItemActive(floorOverview, '/wook'), false)
  assert.equal(isSidebarItemActive(zonesItem, '/wook'), false)
  assert.equal(isSidebarItemActive(layoutItem, '/wook'), true)
  assert.equal(isSidebarItemActive(layoutItem, '/occupancy/floors/20'), false)
})

test('이동한 메뉴의 경로에서는 새 상위 카테고리만 활성화된다', () => {
  const nav = buildSidebarNavigation([{ floorId: 10, floorName: 'B1' }])
  const activeTop = (pathname) => nav.filter((item) => isSidebarItemActive(item, pathname)).map((item) => item.label)

  assert.deepEqual(activeTop('/zones'), ['주차 현황'])
  assert.deepEqual(activeTop('/wook'), ['주차 현황'])
  assert.deepEqual(activeTop('/cctv'), ['차량 관제'])
  assert.deepEqual(activeTop('/violations'), ['차량 관제'])
  assert.deepEqual(activeTop('/admin/vehicle-match'), ['차량 관제'])
  assert.deepEqual(activeTop('/members'), ['회원 서비스'])
  assert.deepEqual(activeTop('/vehicles'), ['회원 서비스'])
  assert.deepEqual(activeTop('/settings'), ['회원 서비스'])
  assert.deepEqual(activeTop('/notifications/send'), ['회원 서비스'])
  assert.deepEqual(activeTop('/payments'), ['결제 내역'])
  assert.deepEqual(activeTop('/admin/wook-analysis/v2'), ['분석하기'])
  assert.deepEqual(activeTop('/chatbot'), ['챗봇'])
  assert.deepEqual(activeTop('/dashboard'), ['대시보드'])
})
