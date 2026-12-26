import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createBulkNoticeRecipientSet,
  DEFAULT_NOTICE_PAGE_SIZE,
  getBulkNoticeMembers,
  getBulkNoticeSendStatus,
  sendBulkNotice,
  WookNoticeApiError,
} from '../src/api/wookBulkNoticeApi.js'
import {
  buildPaginationItems,
  buildRecipientSetPayload,
  bulkSelectionReducer,
  getMasterCheckboxState,
  getSelectedMemberCount,
  initialBulkSelection,
  isMemberSelected,
  resolveValidPage,
  validateNoticeMessage,
} from '../src/hooks/useWookBulkNoticeRecipients.js'

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

/* ───────── 1. 다중/전체 선택·제외·검색 변경 로직 ───────── */

test('전체 선택은 ALL_FILTERED와 excludedMemberIds로 관리되고 개별 제외·부분 선택·검색 변경 시 초기화를 정확히 처리한다', () => {
  let state = initialBulkSelection('')
  assert.equal(getSelectedMemberCount(state, 55), 0)
  assert.deepEqual(getMasterCheckboxState(state, 55), { checked: false, indeterminate: false })

  // 1명 개별 선택 (단건 발송 가능)
  state = bulkSelectionReducer(state, { type: 'TOGGLE_MEMBER', memberId: 10 })
  assert.equal(isMemberSelected(state, 10), true)
  assert.equal(getSelectedMemberCount(state, 55), 1)
  assert.deepEqual(getMasterCheckboxState(state, 55), { checked: false, indeterminate: true })
  assert.deepEqual(buildRecipientSetPayload(state), {
    selectionMode: 'EXPLICIT',
    memberIds: [10],
    keyword: '',
    deviceRegistration: 'ALL',
    platform: 'ALL',
    excludedMemberIds: [],
  })

  // 전체 선택 (현재 페이지가 아닌 서버 전체 55명 대상)
  state = bulkSelectionReducer(state, { type: 'SELECT_ALL_FILTERED' })
  assert.equal(state.selectionMode, 'ALL_FILTERED')
  assert.equal(getSelectedMemberCount(state, 55), 55)
  assert.deepEqual(getMasterCheckboxState(state, 55), { checked: true, indeterminate: false })

  // 전체 선택 상태에서 2명 개별 제외
  state = bulkSelectionReducer(state, { type: 'TOGGLE_MEMBER', memberId: 12 })
  state = bulkSelectionReducer(state, { type: 'TOGGLE_MEMBER', memberId: 35 })
  assert.equal(isMemberSelected(state, 12), false)
  assert.equal(isMemberSelected(state, 10), true)
  assert.equal(getSelectedMemberCount(state, 55), 53)
  assert.deepEqual(getMasterCheckboxState(state, 55), { checked: false, indeterminate: true })
  assert.deepEqual(buildRecipientSetPayload(state), {
    selectionMode: 'ALL_FILTERED',
    memberIds: [],
    keyword: '',
    deviceRegistration: 'ALL',
    platform: 'ALL',
    excludedMemberIds: [12, 35],
  })

  // 검색 조건 변경 시 기존 선택 초기화 및 안내 문구 생성
  state = bulkSelectionReducer(state, { type: 'CHANGE_KEYWORD', keyword: '김차곡' })
  assert.equal(state.selectionMode, 'EXPLICIT')
  assert.deepEqual(state.memberIds, [])
  assert.deepEqual(state.excludedMemberIds, [])
  assert.equal(state.keyword, '김차곡')
  assert.match(state.resetNotice, /초기화/)

  // EXPLICIT 빈 배열은 전체 발송을 의미하지 않는다
  assert.equal(getSelectedMemberCount(state, 12), 0)
  assert.deepEqual(buildRecipientSetPayload(state), {
    selectionMode: 'EXPLICIT',
    memberIds: [],
    keyword: '김차곡',
    deviceRegistration: 'ALL',
    platform: 'ALL',
    excludedMemberIds: [],
  })

  // 기기 등록 여부·플랫폼 필터 및 UNREGISTERED 시 플랫폼 ALL 초기화
  state = bulkSelectionReducer(state, { type: 'APPLY_FILTERS', deviceRegistration: 'REGISTERED', platform: 'ANDROID' })
  state = bulkSelectionReducer(state, { type: 'SELECT_ALL_FILTERED' })
  assert.deepEqual(buildRecipientSetPayload(state), {
    selectionMode: 'ALL_FILTERED',
    memberIds: [],
    keyword: '김차곡',
    deviceRegistration: 'REGISTERED',
    platform: 'ANDROID',
    excludedMemberIds: [],
  })

  // UNREGISTERED 전환 시 platform이 ALL로 초기화되고 기존 전체 선택·미리보기 초기화 안내 표시
  state = bulkSelectionReducer(state, { type: 'APPLY_FILTERS', deviceRegistration: 'UNREGISTERED', hadPreview: true })
  assert.equal(state.deviceRegistration, 'UNREGISTERED')
  assert.equal(state.platform, 'ALL')
  assert.equal(state.selectionMode, 'EXPLICIT')
  assert.deepEqual(state.memberIds, [])
  assert.match(state.resetNotice, /초기화/)
})

test('페이지네이션 계산: 0-based를 1-based로 표시하고 많은 페이지는 일부 구간만 노출하며 축소 시 마지막 유효 페이지로 보정한다', () => {
  assert.equal(resolveValidPage(3, 0), 0)
  assert.equal(resolveValidPage(3, 2), 1)
  assert.equal(resolveValidPage(1, 5), 1)
  assert.equal(resolveValidPage(-2, 5), 0)

  assert.deepEqual(buildPaginationItems(0, 0), [])
  assert.deepEqual(
    buildPaginationItems(0, 1).map((item) => item.label),
    [1],
  )
  assert.deepEqual(
    buildPaginationItems(2, 5).map((item) => item.label),
    [1, 2, 3, 4, 5],
  )
  // 12페이지 중 1페이지(index 0): 1 2 3 4 5 … 12
  assert.deepEqual(
    buildPaginationItems(0, 12).map((item) => (item.type === 'ellipsis' ? '…' : item.label)),
    [1, 2, 3, 4, 5, '…', 12],
  )
  // 12페이지 중 6페이지(index 5): 1 … 4 5 6 7 8 … 12
  assert.deepEqual(
    buildPaginationItems(5, 12).map((item) => (item.type === 'ellipsis' ? '…' : item.label)),
    [1, '…', 4, 5, 6, 7, 8, '…', 12],
  )
  // 12페이지 중 마지막 12페이지(index 11): 1 … 8 9 10 11 12
  assert.deepEqual(
    buildPaginationItems(11, 12).map((item) => (item.type === 'ellipsis' ? '…' : item.label)),
    [1, '…', 8, 9, 10, 11, 12],
  )
})

test('공지 메시지 검증은 공백 제거 후 제목 최대 100자, 내용 최대 500자를 강제한다', () => {
  assert.equal(validateNoticeMessage('   ', '내용').valid, false)
  assert.equal(validateNoticeMessage('제목', '   ').valid, false)
  assert.equal(validateNoticeMessage('a'.repeat(101), '내용').valid, false)
  assert.equal(validateNoticeMessage('제목', 'b'.repeat(501)).valid, false)

  const ok = validateNoticeMessage(`  ${'가'.repeat(100)}  `, `  ${'나'.repeat(500)}  `)
  assert.equal(ok.valid, true)
  assert.equal(ok.trimmedTitle.length, 100)
  assert.equal(ok.trimmedBody.length, 500)
})

/* ───────── 2. /api/admin/wook-notices API 계약 검증 ───────── */

test('공지 API: 회원 조회, recipient-sets 확정, sends 발송, 작업 상태 조회를 계약대로 호출한다', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body, credentials: init.credentials })
    if (url.includes('/members?')) {
      return jsonResponse({
        items: [{ memberId: 1, name: '홍길동', loginId: 'hong', installationCount: 2 }],
        page: 1,
        size: 10,
        totalElements: 45,
        totalPages: 5,
        firebaseEnabled: true,
      })
    }
    if (url.endsWith('/recipient-sets')) {
      return jsonResponse({
        recipientSetId: 'rset-1',
        selectedMemberCount: 44,
        targetDeviceCount: 51,
        noDeviceMemberCount: 3,
        expiresAt: '2026-12-24T16:30:00+09:00',
      }, 201)
    }
    if (url.endsWith('/sends')) {
      return jsonResponse({ sendId: 'send-99', state: 'QUEUED' }, 202)
    }
    if (url.includes('/sends/send-99?')) {
      return jsonResponse({
        sendId: 'send-99',
        state: 'COMPLETED',
        selectedMemberCount: 44,
        targetDeviceCount: 51,
        acceptedDeviceCount: 45,
        failedDeviceCount: 3,
        skippedDeviceCount: 2,
        unknownDeviceCount: 1,
        noDeviceMemberCount: 3,
        memberResults: [],
        page: 0,
        size: 20,
        totalElements: 44,
      })
    }
    throw new Error(`unexpected: ${url}`)
  }

  assert.equal(DEFAULT_NOTICE_PAGE_SIZE, 10)
  const pageData = await getBulkNoticeMembers(
    { keyword: '홍', deviceRegistration: 'REGISTERED', platform: 'ANDROID', page: 1 },
    { fetchImpl },
  )
  assert.equal(pageData.totalElements, 45)
  assert.equal(pageData.size, 10)
  assert.equal(pageData.firebaseEnabled, true)
  assert.match(calls[0].url, /\/api\/admin\/wook-notices\/members\?keyword=.*&deviceRegistration=REGISTERED&platform=ANDROID&page=1&size=10$/)

  // Spring Page 형식(content/number) 응답도 안전하게 호환한다
  const springPage = await getBulkNoticeMembers(
    { page: 2, size: 10 },
    {
      fetchImpl: async () => jsonResponse({
        content: [{ memberId: 21, name: '이페이지', loginId: 'page21', installationCount: 1 }],
        number: 2,
        size: 10,
        totalElements: 25,
        totalPages: 3,
        firebaseEnabled: true,
      }),
    },
  )
  assert.equal(springPage.items.length, 1)
  assert.equal(springPage.page, 2)
  assert.equal(springPage.totalPages, 3)

  const set = await createBulkNoticeRecipientSet(
    {
      selectionMode: 'ALL_FILTERED',
      memberIds: [],
      keyword: '홍',
      deviceRegistration: 'REGISTERED',
      platform: 'ANDROID',
      excludedMemberIds: [9],
    },
    { fetchImpl },
  )
  assert.equal(set.recipientSetId, 'rset-1')
  assert.deepEqual(JSON.parse(calls[1].body), {
    selectionMode: 'ALL_FILTERED',
    memberIds: [],
    keyword: '홍',
    deviceRegistration: 'REGISTERED',
    platform: 'ANDROID',
    excludedMemberIds: [9],
  })

  const sent = await sendBulkNotice(
    { requestId: 'req-uuid-1', recipientSetId: 'rset-1', title: '점검 안내', body: '내일 오전 점검합니다.' },
    { fetchImpl },
  )
  assert.equal(sent.sendId, 'send-99')
  assert.equal(JSON.parse(calls[2].body).requestId, 'req-uuid-1')

  const status = await getBulkNoticeSendStatus('send-99', { page: 0, size: 20 }, { fetchImpl })
  assert.equal(status.acceptedDeviceCount, 45)
  assert.equal(status.unknownDeviceCount, 1)
  assert.ok(calls.every((call) => call.credentials === 'include'))

  // 서버 오류를 목업 성공으로 숨기지 않음
  await assert.rejects(
    () => sendBulkNotice(
      { requestId: 'req-uuid-1', recipientSetId: 'rset-1', title: '다른 제목', body: '본문' },
      { fetchImpl: async () => jsonResponse({ code: 'IDEMPOTENCY_CONFLICT', message: '같은 요청 ID에 다른 내용입니다.' }, 409) },
    ),
    (err) => err instanceof WookNoticeApiError && err.status === 409 && err.code === 'IDEMPOTENCY_CONFLICT',
  )
})

/* ───────── 3. 부분 발송 결과 렌더링 검증 ───────── */

test('화면 렌더링: ACCEPTED는 Firebase 요청 수락으로 표시하고 FAILED/SKIPPED/UNKNOWN/기기 없음 회원을 구분한다', async () => {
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
    const { default: WookBulkNoticePanel, WookBulkMemberDetailPanel, WookBulkPagination, WookBulkSendStatusView, BULK_NOTICE_PAGE_SIZE } = await server.ssrLoadModule(
      '/src/components/notification/WookBulkNoticePanel.jsx',
    )
    assert.equal(BULK_NOTICE_PAGE_SIZE, 10)

    // 페이지네이션 컴포넌트: 첫 페이지 이전 비활성화, 중간 페이지 구간·생략표시, 마지막 페이지 다음 비활성화
    const firstPageHtml = renderToStaticMarkup(React.createElement(WookBulkPagination, {
      currentPage: 0,
      totalPages: 12,
      onPageChange() {},
    }))
    assert.match(firstPageHtml, /disabled=""[^>]*>이전<\/button>/)
    assert.match(firstPageHtml, /aria-current="page"[^>]*>1<\/button>/)
    assert.match(firstPageHtml, /class="wbn-page-ellipsis"/)
    assert.match(firstPageHtml, />12<\/button>/)
    assert.doesNotMatch(firstPageHtml, /disabled=""[^>]*>다음<\/button>/)

    const midPageHtml = renderToStaticMarkup(React.createElement(WookBulkPagination, {
      currentPage: 5,
      totalPages: 12,
      onPageChange() {},
    }))
    assert.match(midPageHtml, /aria-current="page"[^>]*>6<\/button>/)
    assert.equal((midPageHtml.match(/class="wbn-page-ellipsis"/g) ?? []).length, 2)

    const lastPageHtml = renderToStaticMarkup(React.createElement(WookBulkPagination, {
      currentPage: 11,
      totalPages: 12,
      onPageChange() {},
    }))
    assert.doesNotMatch(lastPageHtml, /disabled=""[^>]*>이전<\/button>/)
    assert.match(lastPageHtml, /aria-current="page"[^>]*>12<\/button>/)
    assert.match(lastPageHtml, /disabled=""[^>]*>다음<\/button>/)

    // 좌측 목록 + 우측(위: 공지 메시지 작성, 아래: 선택 회원 상세 정보) 분할, 필터, 정책 안내, 10명 페이징 렌더링 확인
    const panelHtml = renderToStaticMarkup(React.createElement(WookBulkNoticePanel))
    assert.match(panelHtml, /class="wbn-member-split"/)
    assert.match(panelHtml, /class="wbn-side-column"/)
    assert.match(panelHtml, /aria-label="공지 대상 회원 목록"/)
    assert.match(panelHtml, /aria-label="공지 메시지 작성"/)
    assert.match(panelHtml, /aria-label="선택 회원 상세 정보"/)
    assert.match(panelHtml, /aria-label="기기 등록 여부 필터"/)
    assert.match(panelHtml, /aria-label="보유 기기 플랫폼 필터"/)
    assert.match(panelHtml, /유효한 등록 기기 전체/)
    assert.match(panelHtml, /페이지당 최대 10명/)
    assert.ok(panelHtml.indexOf('aria-label="공지 대상 회원 목록"') < panelHtml.indexOf('aria-label="공지 메시지 작성"'))
    assert.ok(panelHtml.indexOf('aria-label="공지 메시지 작성"') < panelHtml.indexOf('aria-label="선택 회원 상세 정보"'))

    const detailHtml = renderToStaticMarkup(React.createElement(WookBulkMemberDetailPanel, {
      inspectedMemberId: '10',
      inspectedMemberSummary: { memberId: 10, name: '김상세', loginId: 'detail10' },
      inspectState: {
        loading: false,
        error: '',
        context: {
          member: { memberId: 10, name: '김상세', loginId: 'detail10' },
          installations: [{ installationId: 'inst-1', memberId: 10, platform: 'ANDROID' }],
          vehicles: [{ vehicle: { vehicleId: 1, plateNumber: '12가3456' }, record: { status: 'PARKED' }, location: { branchName: '강남점', floorName: 'B1', zoneName: 'A', seatNo: 'A-01' } }],
        },
      },
      onClose() {},
    }))
    assert.match(detailHtml, /class="wbn-detail-panel is-open"/)
    assert.match(detailHtml, /발송 체크 상태와 독립/)
    assert.match(detailHtml, /ANDROID/)
    assert.match(detailHtml, /12가3456/)

    const html = renderToStaticMarkup(React.createElement(WookBulkSendStatusView, {
      sendStatus: {
        sendId: 'send-partial-1',
        state: 'COMPLETED',
        selectedMemberCount: 3,
        targetDeviceCount: 4,
        acceptedDeviceCount: 1,
        failedDeviceCount: 1,
        skippedDeviceCount: 1,
        unknownDeviceCount: 1,
        noDeviceMemberCount: 1,
        page: 0,
        size: 20,
        totalElements: 3,
        memberResults: [
          {
            memberId: 10,
            name: '김수락',
            loginId: 'kim10',
            summaryStatus: 'PARTIAL',
            deviceResults: [
              { installationId: 'dev-a', platform: 'WEB', status: 'ACCEPTED' },
              { installationId: 'dev-b', platform: 'ANDROID', status: 'FAILED', errorMessage: '만료된 등록' },
            ],
          },
          {
            memberId: 11,
            name: '박불명',
            loginId: 'park11',
            summaryStatus: 'MIXED',
            deviceResults: [
              { installationId: 'dev-c', platform: 'WEB', status: 'SKIPPED', reason: '수신 거부' },
              { installationId: 'dev-d', platform: 'ANDROID', status: 'UNKNOWN', errorMessage: '응답 시간 초과' },
            ],
          },
          {
            memberId: 12,
            name: '이무기',
            loginId: 'lee12',
            summaryStatus: 'NO_DEVICE',
            deviceResults: [],
          },
        ],
      },
      statusLoading: false,
      statusError: '',
      onPageChange() {},
      onRefresh() {},
    }))

    assert.match(html, />Firebase 요청 수락</)
    assert.doesNotMatch(html, />기기 수신 완료</)
    assert.match(html, /실패/)
    assert.match(html, /만료된 등록/)
    assert.match(html, /건너뜀/)
    assert.match(html, /결과 불명 \(UNKNOWN\)/)
    assert.match(html, /등록 기기 없음/)
    assert.match(html, /기기 없는 회원/)
  } finally {
    await server.close()
  }
})
