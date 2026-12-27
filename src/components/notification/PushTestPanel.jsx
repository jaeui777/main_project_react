import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PARKING_CHANGED, PUSH_INSTALLATIONS_CHANGED } from '../../api/notificationApi.js'
import {
  describePushTestError,
  getPushTestMemberContext,
  PushTestApiError,
  searchPushTestMembers,
  sendPushTestMessage,
} from '../../api/wookPushTestApi.js'
import Card from '../common/Card.jsx'
import {
  describeMemberVehicle,
  evaluatePushTestSend,
  filterMemberInstallations,
  formatPushDateTime,
  selectMemberInstallation,
} from './pushTestState.js'
import './PushTestPanel.css'

export function PushTestMemberInfo({
  selectedMemberId,
  context,
  contextLoading,
  contextStale,
  contextError,
  selectedInstallationId,
  sending,
  onSelectInstallation,
  onRefresh,
}) {
  if (!selectedMemberId) {
    return (
      <p className="push-test__empty">
        회원을 선택하면 차량별 현재 주차 상태와 등록된 알림 기기를 확인할 수 있습니다.
      </p>
    )
  }

  const member = context?.member
  const vehicles = (context?.vehicles ?? []).map((entry, idx) => describeMemberVehicle(entry, idx))
  const installations = filterMemberInstallations(context?.installations ?? [], selectedMemberId)
  const selectedDevice = installations.find((item) => item.installationId === selectedInstallationId) ?? null

  return (
    <div className="push-test__context">
      <div className="push-test__context-head">
        <div>
          <h3 className="push-test__section-title">선택 회원 정보</h3>
          {member && (
            <p className="push-test__member-meta">
              <strong>{member.name}</strong>
              {' · '}
              <span className="push-test__mono">{member.loginId}</span>
              {' · '}
              <span className="push-test__mono">memberId: {member.memberId}</span>
            </p>
          )}
        </div>
        <button
          type="button"
          className="btn btn--sm"
          disabled={contextLoading || sending}
          onClick={onRefresh}
        >
          {contextLoading ? '조회 중…' : '정보 새로고침'}
        </button>
      </div>

      {contextLoading && !context && (
        <p className="push-test__empty" role="status">회원 정보를 불러오는 중…</p>
      )}

      {contextError && <p role="alert">{contextError}</p>}

      {context && contextStale && (
        <p role="alert">
          최신 회원 정보 조회에 실패해 마지막 확인 정보를 표시하고 있습니다. 정보 새로고침에 성공한 뒤 발송할 수 있습니다.
        </p>
      )}

      {context && (
        <>
          <div className="push-test__block">
            <h4 className="push-test__sub-title">등록 차량 및 현재 주차 상태 ({vehicles.length}대)</h4>
            {vehicles.length === 0 ? (
              <p className="push-test__empty">등록된 차량 없음</p>
            ) : (
              <ul className="push-test__vehicle-list">
                {vehicles.map((item) => (
                  <li key={item.key} className="push-test__vehicle-item">
                    <div className="push-test__vehicle-top">
                      <strong className="push-test__plate">{item.plateNumber}</strong>
                      <span className={`push-test__badge push-test__badge--${item.statusTone}`}>
                        {item.statusLabel}
                      </span>
                    </div>
                    {item.hasActiveRecord && (
                      <div className="push-test__vehicle-detail">
                        {item.location ? (
                          <span>
                            위치: {item.location.branchName ?? '-'}
                            {' · '}
                            {item.location.floorName ?? '-'}
                            {' · '}
                            {item.location.zoneName ?? '-'}
                            {' · '}
                            {item.location.seatNo ?? '-'}
                          </span>
                        ) : (
                          <span>위치: 미확정</span>
                        )}
                        <span>입차 시각: {item.entryTimeText ?? '-'}</span>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="push-test__block">
            <h4 className="push-test__sub-title">등록된 알림 기기 ({installations.length}대)</h4>
            {installations.length === 0 ? (
              <p className="push-test__empty" role="status">등록된 알림 기기 없음</p>
            ) : (
              <>
                <label htmlFor="push-test-target">수신 기기</label>
                <select
                  id="push-test-target"
                  value={selectedInstallationId}
                  disabled={contextLoading || sending}
                  onChange={(event) => onSelectInstallation(event.target.value)}
                >
                  <option value="">
                    {installations.length > 1 ? `기기를 선택하세요 (${installations.length}대)` : '기기를 선택하세요'}
                  </option>
                  {installations.map((item) => (
                    <option key={item.installationId} value={item.installationId}>
                      {item.platform || 'UNKNOWN'} · {item.installationId}
                    </option>
                  ))}
                </select>
                <ul className="push-test__device-list">
                  {installations.map((item) => (
                    <li
                      key={item.installationId}
                      className={`push-test__device-item${item.installationId === selectedInstallationId ? ' is-selected' : ''}`}
                    >
                      <span className="push-test__badge push-test__badge--info">{item.platform || 'UNKNOWN'}</span>
                      <code className="push-test__mono">{item.installationId}</code>
                      {item.updatedAt && (
                        <span className="push-test__detail">최근 등록: {formatPushDateTime(item.updatedAt)}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {selectedDevice && (
                  <p className="push-test__detail">
                    선택된 기기: <strong>{selectedDevice.platform || 'UNKNOWN'}</strong> · <code>{selectedDevice.installationId}</code>
                  </p>
                )}
              </>
            )}
          </div>

          {!context.firebaseEnabled && (
            <p role="alert">
              서버의 Firebase 발송이 비활성화되어 있습니다. FCM_PROJECT_ID와 ADC 인증 설정을 확인한 뒤 서버를 재시작하세요.
            </p>
          )}
        </>
      )}
    </div>
  )
}

export default function PushTestPanel() {
  const [searchInput, setSearchInput] = useState('')
  const [activeKeyword, setActiveKeyword] = useState('')
  const [members, setMembers] = useState([])
  const [membersLoading, setMembersLoading] = useState(true)
  const [membersError, setMembersError] = useState('')

  const [selectedMemberId, setSelectedMemberId] = useState('')
  const [context, setContext] = useState(null)
  const [contextLoading, setContextLoading] = useState(false)
  const [contextStale, setContextStale] = useState(false)
  const [contextError, setContextError] = useState('')
  const [selectedInstallationId, setSelectedInstallationId] = useState('')

  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [sendResult, setSendResult] = useState('')

  const membersSeqRef = useRef(0)
  const membersAbortRef = useRef(null)
  const contextSeqRef = useRef(0)
  const contextAbortRef = useRef(null)
  const selectedMemberIdRef = useRef('')
  const initializedMemberRef = useRef('')
  const activeKeywordRef = useRef('')
  const sendingRef = useRef(false)

  const loadMembers = useCallback(async (keyword = '') => {
    membersAbortRef.current?.abort()
    const controller = new AbortController()
    membersAbortRef.current = controller
    const reqId = ++membersSeqRef.current
    activeKeywordRef.current = keyword

    setMembersLoading(true)
    setMembersError('')
    try {
      const list = await searchPushTestMembers(keyword, { signal: controller.signal })
      if (controller.signal.aborted || reqId !== membersSeqRef.current) return
      setMembers(list)
    } catch (error) {
      if (controller.signal.aborted || reqId !== membersSeqRef.current) return
      setMembersError(describePushTestError(error))
    } finally {
      if (!controller.signal.aborted && reqId === membersSeqRef.current) {
        setMembersLoading(false)
      }
    }
  }, [])

  const loadMemberContext = useCallback(async (memberId, { preservePrevious = true } = {}) => {
    contextAbortRef.current?.abort()
    if (!memberId) {
      contextSeqRef.current += 1
      return
    }
    const targetId = String(memberId)
    const controller = new AbortController()
    contextAbortRef.current = controller
    const reqId = ++contextSeqRef.current

    setContextLoading(true)
    setContextError('')
    if (!preservePrevious) {
      setContext(null)
      setContextStale(false)
      setSelectedInstallationId('')
    }

    try {
      const data = await getPushTestMemberContext(targetId, { signal: controller.signal })
      if (
        controller.signal.aborted
        || reqId !== contextSeqRef.current
        || selectedMemberIdRef.current !== targetId
      ) {
        return
      }

      const isInitialForMember = initializedMemberRef.current !== targetId
      initializedMemberRef.current = targetId
      const ownedInstallations = filterMemberInstallations(data.installations, targetId)

      setContext(data)
      setContextStale(false)
      setSelectedInstallationId((previous) => selectMemberInstallation(
        ownedInstallations,
        isInitialForMember ? '' : previous,
        { isInitialForMember },
      ))
    } catch (error) {
      if (
        controller.signal.aborted
        || reqId !== contextSeqRef.current
        || selectedMemberIdRef.current !== targetId
      ) {
        return
      }
      setContextStale(true)
      setContextError(describePushTestError(error))
    } finally {
      if (!controller.signal.aborted && reqId === contextSeqRef.current) {
        setContextLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    membersAbortRef.current?.abort()
    membersAbortRef.current = controller
    const reqId = ++membersSeqRef.current
    activeKeywordRef.current = ''

    searchPushTestMembers('', { signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted || reqId !== membersSeqRef.current) return
        setMembers(list)
        setMembersError('')
      })
      .catch((error) => {
        if (controller.signal.aborted || reqId !== membersSeqRef.current) return
        setMembersError(describePushTestError(error))
      })
      .finally(() => {
        if (!controller.signal.aborted && reqId === membersSeqRef.current) {
          setMembersLoading(false)
        }
      })

    function handleParkingChanged() {
      if (selectedMemberIdRef.current) {
        void loadMemberContext(selectedMemberIdRef.current, { preservePrevious: true })
      }
    }

    function handleInstallationsChanged() {
      void loadMembers(activeKeywordRef.current)
      if (selectedMemberIdRef.current) {
        void loadMemberContext(selectedMemberIdRef.current, { preservePrevious: true })
      }
    }

    window.addEventListener(PARKING_CHANGED, handleParkingChanged)
    window.addEventListener(PUSH_INSTALLATIONS_CHANGED, handleInstallationsChanged)

    return () => {
      controller.abort()
      membersAbortRef.current?.abort()
      contextAbortRef.current?.abort()
      window.removeEventListener(PARKING_CHANGED, handleParkingChanged)
      window.removeEventListener(PUSH_INSTALLATIONS_CHANGED, handleInstallationsChanged)
    }
  }, [loadMembers, loadMemberContext])

  function handleSearchSubmit(event) {
    event.preventDefault()
    const trimmed = searchInput.trim()
    setActiveKeyword(trimmed)
    void loadMembers(trimmed)
  }

  function handleSearchReset() {
    setSearchInput('')
    setActiveKeyword('')
    void loadMembers('')
  }

  function handleSelectMember(nextMemberId) {
    if (sending) return
    selectedMemberIdRef.current = nextMemberId
    initializedMemberRef.current = ''
    setSelectedMemberId(nextMemberId)
    setContext(null)
    setContextStale(false)
    setContextError('')
    setSelectedInstallationId('')
    setSendError('')
    setSendResult('')

    if (nextMemberId) {
      void loadMemberContext(nextMemberId, { preservePrevious: false })
    } else {
      contextAbortRef.current?.abort()
      contextSeqRef.current += 1
      setContextLoading(false)
    }
  }

  function handleRefreshContext() {
    if (!selectedMemberId || sending) return
    setSendError('')
    setSendResult('')
    void loadMembers(activeKeywordRef.current)
    void loadMemberContext(selectedMemberId, { preservePrevious: true })
  }

  const sendCheck = useMemo(
    () => evaluatePushTestSend({
      selectedMemberId,
      context,
      contextLoading,
      contextStale,
      selectedInstallationId,
      title,
      body,
      sending,
    }),
    [selectedMemberId, context, contextLoading, contextStale, selectedInstallationId, title, body, sending],
  )

  async function handleSend(event) {
    event.preventDefault()
    if (sendingRef.current || !sendCheck.canSend) {
      if (!sendCheck.canSend && sendCheck.reason) setSendError(sendCheck.reason)
      return
    }

    sendingRef.current = true
    setSending(true)
    setSendError('')
    setSendResult('')

    try {
      const accepted = await sendPushTestMessage({
        memberId: selectedMemberId,
        installationId: selectedInstallationId,
        title,
        body,
      })
      if (!accepted) {
        setSendError('서버가 예상한 발송 수락 응답(204)을 반환하지 않았습니다.')
        return
      }
      // 204는 Firebase의 발송 요청 수락이며 실제 기기 수신 확인을 의미하지 않습니다.
      setSendResult('Firebase가 발송 요청을 수락했습니다.')
    } catch (error) {
      setSendError(describePushTestError(error))
      if (error instanceof PushTestApiError && error.status === 404 && selectedMemberIdRef.current) {
        void loadMemberContext(selectedMemberIdRef.current, { preservePrevious: true })
      }
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const selectedMemberOption = members.find((item) => String(item.memberId) === String(selectedMemberId))

  return (
    <Card title="앱 테스트 알림" className="push-test">
      <p className="push-test__intro">
        회원을 선택해 현재 주차 상태와 등록 기기를 확인한 뒤 알림 제목·내용을 직접 입력해 발송합니다.
        관리자 푸시 기능이 활성화된 서버에서 사용할 수 있으며, 실제 수신 여부는 대상 기기에서 확인해주세요.
      </p>

      <form className="push-test__search" onSubmit={handleSearchSubmit}>
        <label htmlFor="push-test-member-search" className="push-test__sr-label">회원 검색</label>
        <input
          id="push-test-member-search"
          type="search"
          value={searchInput}
          disabled={sending}
          placeholder="회원 이름 또는 로그인 ID 검색"
          onChange={(event) => setSearchInput(event.target.value)}
        />
        <button type="submit" className="btn btn--sm" disabled={membersLoading || sending}>
          {membersLoading ? '검색 중…' : '검색'}
        </button>
        {activeKeyword && (
          <button type="button" className="btn btn--sm" disabled={membersLoading || sending} onClick={handleSearchReset}>
            전체 보기
          </button>
        )}
      </form>

      <div className="push-test__field">
        <label htmlFor="push-test-member">회원 선택</label>
        <select
          id="push-test-member"
          value={selectedMemberId}
          disabled={sending || (membersLoading && members.length === 0)}
          onChange={(event) => handleSelectMember(event.target.value)}
        >
          <option value="">
            {membersLoading
              ? '회원 목록 조회 중…'
              : members.length > 0
                ? `회원을 선택하세요 (${members.length}명)`
                : activeKeyword
                  ? `'${activeKeyword}' 검색 결과 없음`
                  : '등록된 회원이 없습니다'}
          </option>
          {selectedMemberId && !selectedMemberOption && context?.member && (
            <option value={String(context.member.memberId)}>
              {context.member.name} ({context.member.loginId} · ID {context.member.memberId})
            </option>
          )}
          {members.map((member) => (
            <option key={member.memberId} value={String(member.memberId)}>
              {member.name} ({member.loginId} · ID {member.memberId}) · 기기 {member.installationCount ?? 0}대
            </option>
          ))}
        </select>
        {membersError && <p role="alert">{membersError}</p>}
      </div>

      <PushTestMemberInfo
        selectedMemberId={selectedMemberId}
        context={context}
        contextLoading={contextLoading}
        contextStale={contextStale}
        contextError={contextError}
        selectedInstallationId={selectedInstallationId}
        sending={sending}
        onSelectInstallation={(nextId) => {
          setSelectedInstallationId(nextId)
          setSendError('')
          setSendResult('')
        }}
        onRefresh={handleRefreshContext}
      />

      <form className="push-test__compose" onSubmit={handleSend} aria-busy={contextLoading || sending}>
        <div className="push-test__field">
          <label htmlFor="push-test-title">알림 제목</label>
          <input
            id="push-test-title"
            type="text"
            value={title}
            disabled={sending}
            placeholder="알림 제목을 입력하세요"
            onChange={(event) => {
              setTitle(event.target.value)
              setSendError('')
              setSendResult('')
            }}
          />
        </div>

        <div className="push-test__field">
          <label htmlFor="push-test-body">알림 내용</label>
          <textarea
            id="push-test-body"
            rows={4}
            value={body}
            disabled={sending}
            placeholder="알림 내용을 입력하세요"
            onChange={(event) => {
              setBody(event.target.value)
              setSendError('')
              setSendResult('')
            }}
          />
        </div>

        {selectedMemberId && !sendCheck.canSend && sendCheck.reason && (
          <p className="push-test__hint">{sendCheck.reason}</p>
        )}

        <div className="push-test__actions">
          <button
            type="submit"
            className="btn btn--sm"
            disabled={!sendCheck.canSend || sending}
          >
            {sending ? '발송 요청 중…' : '선택 기기로 발송'}
          </button>
        </div>
      </form>

      {sendError && <p role="alert">{sendError}</p>}
      {sendResult && <p role="status">{sendResult}</p>}
    </Card>
  )
}
