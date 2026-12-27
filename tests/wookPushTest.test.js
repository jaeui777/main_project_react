import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getPushTestMemberContext,
  PushTestApiError,
  searchPushTestMembers,
  sendPushTestMessage,
} from '../src/api/wookPushTestApi.js'
import {
  describeMemberVehicle,
  evaluatePushTestSend,
  filterMemberInstallations,
  selectMemberInstallation,
} from '../src/components/notification/pushTestState.js'

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

/* ───────── 1. API 계약 검증 ───────── */

test('회원 검색·회원 컨텍스트·메시지 발송 API가 /api/admin/wook-push-test 계약대로 호출된다', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body, credentials: init.credentials })
    if (url.includes('/members?keyword=')) {
      return jsonResponse([
        { memberId: 20, loginId: 'member20', name: '김차곡', installationCount: 2 },
      ])
    }
    if (url.includes('/members/20/context')) {
      return jsonResponse({
        member: { memberId: 20, loginId: 'member20', name: '김차곡' },
        firebaseEnabled: true,
        installations: [
          { installationId: 'uuid-1', memberId: 20, platform: 'WEB', updatedAt: '2026-12-24T14:00:00' },
        ],
        vehicles: [
          {
            vehicle: { vehicleId: 101, plateNumber: '12가3456' },
            record: { recordId: 500, status: 'PARKED', entryTime: '2026-12-24T13:10:00' },
            location: { branchName: '강남점', floorName: 'B1', zoneName: 'A', seatNo: 'A-01' },
          },
        ],
      })
    }
    if (url.endsWith('/send')) {
      return new Response(null, { status: 204 })
    }
    throw new Error(`unexpected url: ${url}`)
  }

  const members = await searchPushTestMembers('김차곡', { fetchImpl })
  assert.equal(members.length, 1)
  assert.equal(members[0].memberId, 20)
  assert.match(calls[0].url, /\/api\/admin\/wook-push-test\/members\?keyword=/)

  const context = await getPushTestMemberContext(20, { fetchImpl })
  assert.equal(context.firebaseEnabled, true)
  assert.equal(context.installations.length, 1)
  assert.equal(context.vehicles.length, 1)
  assert.match(calls[1].url, /\/api\/admin\/wook-push-test\/members\/20\/context$/)

  const accepted = await sendPushTestMessage(
    { memberId: '20', installationId: 'uuid-1', title: '입차 안내', body: 'B1 A-01에 주차되었습니다.' },
    { fetchImpl },
  )
  assert.equal(accepted, true)
  assert.equal(calls[2].method, 'POST')
  assert.deepEqual(JSON.parse(calls[2].body), {
    memberId: 20,
    installationId: 'uuid-1',
    title: '입차 안내',
    body: 'B1 A-01에 주차되었습니다.',
  })
  assert.ok(calls.every((call) => call.credentials === 'include'))
})

test('발송 실패 시 서버 message를 전달하고 404 API 미노출 시 서버 배포와 기능 활성화 안내를 반환한다', async () => {
  await assert.rejects(
    () => sendPushTestMessage(
      { memberId: 20, installationId: 'uuid-1', title: '제목', body: '내용' },
      { fetchImpl: async () => jsonResponse({ message: '만료된 기기입니다.' }, 400) },
    ),
    (err) => err instanceof PushTestApiError && err.status === 400 && err.message === '만료된 기기입니다.',
  )

  await assert.rejects(
    () => searchPushTestMembers('', {
      fetchImpl: async () => jsonResponse({ message: 'No static resource api/admin/wook-push-test/members' }, 404),
    }),
    (err) => err instanceof PushTestApiError && err.status === 404 && /서버 배포 상태/.test(err.message)
      && /기능 활성화 설정/.test(err.message) && !/local 프로필/.test(err.message),
  )
})

/* ───────── 2. 회원 기기 선택·차량 상태·발송 조건 ───────── */

test('기기 선택: 1대면 최초 자동 선택, 여러 대면 명시 선택, 새로고침 시 사라진 기기는 다른 기기로 바꾸지 않는다', () => {
  const mixed = [
    { installationId: 'dev-1', memberId: 20, platform: 'WEB' },
    { installationId: 'dev-other', memberId: 99, platform: 'ANDROID' },
  ]
  const ownedSingle = filterMemberInstallations(mixed, 20)
  assert.deepEqual(ownedSingle.map((d) => d.installationId), ['dev-1'])

  // 1대 최초 선택 -> 자동 선택
  assert.equal(selectMemberInstallation(ownedSingle, '', { isInitialForMember: true }), 'dev-1')

  // 다중 기기 최초 선택 -> 명시적 선택 필요('')
  const ownedMulti = [
    { installationId: 'dev-1', memberId: 20, platform: 'WEB' },
    { installationId: 'dev-2', memberId: 20, platform: 'ANDROID' },
  ]
  assert.equal(selectMemberInstallation(ownedMulti, '', { isInitialForMember: true }), '')

  // 새로고침 시 기존 선택 유지
  assert.equal(selectMemberInstallation(ownedMulti, 'dev-2', { isInitialForMember: false }), 'dev-2')

  // 새로고침으로 기존 선택(dev-2)이 사라져도 dev-1로 몰래 바꾸지 않음
  assert.equal(selectMemberInstallation(ownedSingle, 'dev-2', { isInitialForMember: false }), '')
})

test('차량 주차 상태: PARKED·미주차·ENTERED(위치 미확정)을 정확히 구분하고 없는 위치를 채우지 않는다', () => {
  const parked = describeMemberVehicle({
    vehicle: { vehicleId: 1, plateNumber: '12가3456' },
    record: { status: 'PARKED', entryTime: '2026-12-24T14:30:00' },
    location: { branchName: '강남점', floorName: 'B1', zoneName: 'A', seatNo: 'A-01' },
  })
  assert.equal(parked.statusLabel, '주차 중')
  assert.equal(parked.location.seatNo, 'A-01')
  assert.equal(parked.entryTimeText, '2026-12-24 14:30:00')

  const notParked = describeMemberVehicle({
    vehicle: { vehicleId: 2, plateNumber: '34나5678' },
    record: null,
    location: null,
  })
  assert.equal(notParked.statusLabel, '현재 주차 안 함')
  assert.equal(notParked.location, null)

  const entered = describeMemberVehicle({
    vehicle: { vehicleId: 3, plateNumber: '56다7890' },
    record: { status: 'ENTERED', entryTime: '2026-12-24T15:00:00' },
    location: null,
  })
  assert.equal(entered.statusLabel, '입차 후 주차면 미확정')
  assert.equal(entered.location, null)
})

test('발송 검증: 공백만 있는 제목·내용, 기기 없음, Firebase 비활성화, 발송 중 상태는 발송을 막는다', () => {
  const baseContext = {
    member: { memberId: 20, loginId: 'm20', name: '김차곡' },
    firebaseEnabled: true,
    installations: [{ installationId: 'dev-1', memberId: 20, platform: 'WEB' }],
    vehicles: [],
  }

  assert.equal(evaluatePushTestSend({
    selectedMemberId: '20',
    context: baseContext,
    selectedInstallationId: 'dev-1',
    title: '   ',
    body: '본문',
  }).canSend, false)

  assert.equal(evaluatePushTestSend({
    selectedMemberId: '20',
    context: baseContext,
    selectedInstallationId: 'dev-1',
    title: '제목',
    body: '\n  \t',
  }).canSend, false)

  assert.equal(evaluatePushTestSend({
    selectedMemberId: '20',
    context: { ...baseContext, installations: [] },
    selectedInstallationId: '',
    title: '제목',
    body: '내용',
  }).canSend, false)

  assert.equal(evaluatePushTestSend({
    selectedMemberId: '20',
    context: { ...baseContext, firebaseEnabled: false },
    selectedInstallationId: 'dev-1',
    title: '제목',
    body: '내용',
  }).canSend, false)

  assert.equal(evaluatePushTestSend({
    selectedMemberId: '20',
    context: baseContext,
    selectedInstallationId: 'dev-1',
    title: '공지 제목',
    body: '공지 내용',
    sending: true,
  }).canSend, false)

  assert.equal(evaluatePushTestSend({
    selectedMemberId: '20',
    context: baseContext,
    selectedInstallationId: 'dev-1',
    title: '공지 제목',
    body: '공지 내용',
  }).canSend, true)
})

/* ───────── 3. 실제 컴포넌트 렌더링 검증 ───────── */

test('화면 렌더링: 다중 차량·다중 기기·기기/차량 없음 상태와 제목·내용 입력 폼이 정확히 표시된다', async () => {
  const [{ createServer }, React, { renderToStaticMarkup }] = await Promise.all([
    import('vite'),
    import('react'),
    import('react-dom/server'),
  ])
  const server = await createServer({
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })

  try {
    const { default: PushTestPanel, PushTestMemberInfo } = await server.ssrLoadModule(
      '/src/components/notification/PushTestPanel.jsx',
    )
    const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props))

    // 1) 다중 차량 + 다중 기기 회원
    const multiHtml = render(PushTestMemberInfo, {
      selectedMemberId: '35',
      context: {
        member: { memberId: 35, loginId: 'park_user', name: '박다차' },
        firebaseEnabled: true,
        installations: [
          { installationId: 'uuid-web', memberId: 35, platform: 'WEB', updatedAt: '2026-12-24T14:00:00' },
          { installationId: 'uuid-and', memberId: 35, platform: 'ANDROID', updatedAt: '2026-12-24T14:05:00' },
        ],
        vehicles: [
          {
            vehicle: { vehicleId: 1, plateNumber: '11가1111' },
            record: { status: 'PARKED', entryTime: '2026-12-24T12:00:00' },
            location: { branchName: '강남점', floorName: 'B1', zoneName: 'A', seatNo: 'A-05' },
          },
          {
            vehicle: { vehicleId: 2, plateNumber: '22나2222' },
            record: { status: 'ENTERED', entryTime: '2026-12-24T13:00:00' },
            location: null,
          },
          {
            vehicle: { vehicleId: 3, plateNumber: '33다3333' },
            record: null,
            location: null,
          },
        ],
      },
      contextLoading: false,
      contextStale: false,
      contextError: '',
      selectedInstallationId: '',
      sending: false,
      onSelectInstallation() {},
      onRefresh() {},
    })
    assert.match(multiHtml, /박다차/)
    assert.match(multiHtml, /park_user/)
    assert.match(multiHtml, /memberId: 35/)
    assert.match(multiHtml, /11가1111/)
    assert.match(multiHtml, /주차 중/)
    assert.match(multiHtml, /강남점.*B1.*A.*A-05/)
    assert.match(multiHtml, /22나2222/)
    assert.match(multiHtml, /입차 후 주차면 미확정/)
    assert.match(multiHtml, /위치: 미확정/)
    assert.match(multiHtml, /33다3333/)
    assert.match(multiHtml, /현재 주차 안 함/)
    assert.match(multiHtml, /uuid-web/)
    assert.match(multiHtml, /uuid-and/)
    assert.match(multiHtml, /기기를 선택하세요 \(2대\)/)

    // 2) 차량 없음 + 기기 없음 회원
    const emptyHtml = render(PushTestMemberInfo, {
      selectedMemberId: '40',
      context: {
        member: { memberId: 40, loginId: 'empty_user', name: '이무기' },
        firebaseEnabled: true,
        installations: [],
        vehicles: [],
      },
      contextLoading: false,
      contextStale: false,
      contextError: '',
      selectedInstallationId: '',
      sending: false,
      onSelectInstallation() {},
      onRefresh() {},
    })
    assert.match(emptyHtml, /등록된 차량 없음/)
    assert.match(emptyHtml, /등록된 알림 기기 없음/)

    // 3) 전체 패널: 검색·회원 선택·제목/내용 입력·기능 활성화 안내 포함, 고정 문구·web20 하드코딩 없음
    const panelHtml = render(PushTestPanel, {})
    assert.match(panelHtml, /회원 이름 또는 로그인 ID 검색/)
    assert.match(panelHtml, /알림 제목/)
    assert.match(panelHtml, /알림 내용/)
    assert.match(panelHtml, /<textarea/)
    assert.match(panelHtml, /관리자 푸시 기능이 활성화된 서버/)
    assert.doesNotMatch(panelHtml, /local.*프로필/)
    assert.doesNotMatch(panelHtml, /차곡 테스트/)
    assert.doesNotMatch(panelHtml, /버튼 연결 성공/)
    assert.doesNotMatch(panelHtml, /web20/)
  } finally {
    await server.close()
  }
})
