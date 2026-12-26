import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createBulkNoticeRecipientSet,
  createNoticeRequestId,
  DEFAULT_NOTICE_PAGE_SIZE,
  describeWookNoticeError,
  getBulkNoticeMembers,
  getBulkNoticeSendStatus,
  sendBulkNotice,
} from '../../api/wookBulkNoticeApi.js'
import {
  describePushTestError,
  getPushTestMemberContext,
} from '../../api/wookPushTestApi.js'
import useWookBulkNoticeRecipients, {
  buildPaginationItems,
  buildRecipientSetPayload,
  getMasterCheckboxState,
  getSelectedMemberCount,
  isMemberSelected,
  NOTICE_BODY_MAX,
  NOTICE_TITLE_MAX,
  resolveValidPage,
  validateNoticeMessage,
} from '../../hooks/useWookBulkNoticeRecipients.js'
import Card from '../common/Card.jsx'
import { describeMemberVehicle, filterMemberInstallations } from './pushTestState.js'
import './WookBulkNoticePanel.css'

export const BULK_NOTICE_PAGE_SIZE = DEFAULT_NOTICE_PAGE_SIZE
const SEND_STATUS_PAGE_SIZE = 20
const POLL_MS = 1500

const DEVICE_REGISTRATION_LABELS = [
  ['ALL', '전체'],
  ['REGISTERED', '기기 등록'],
  ['UNREGISTERED', '기기 미등록'],
]

const PLATFORM_LABELS = [
  ['ALL', '전체 플랫폼'],
  ['ANDROID', 'ANDROID'],
  ['WEB', 'WEB'],
]

const DEVICE_STATUS_LABEL = {
  ACCEPTED: ['Firebase 요청 수락', 'ok'],
  FAILED: ['실패', 'bad'],
  SKIPPED: ['건너뜀', 'warn'],
  UNKNOWN: ['결과 불명 (UNKNOWN)', 'warn'],
}

const SEND_STATE_LABEL = {
  QUEUED: ['대기 중 (QUEUED)', 'info'],
  PROCESSING: ['발송 처리 중 (PROCESSING)', 'run'],
  COMPLETED: ['작업 완료 (COMPLETED)', 'ok'],
}

function formatSeoulTime(value) {
  if (!value) return '-'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return String(value).replace('T', ' ')
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]))
  return `${fields.year}.${fields.month}.${fields.day} ${fields.hour}:${fields.minute}:${fields.second}`
}

export function WookBulkSendStatusView({ sendStatus, statusLoading, statusError, onPageChange, onRefresh }) {
  if (!sendStatus) return null
  const [stateLabel, stateTone] = SEND_STATE_LABEL[sendStatus.state] ?? [sendStatus.state, 'info']
  const totalPages = Math.max(1, Math.ceil((sendStatus.totalElements || 0) / (sendStatus.size || SEND_STATUS_PAGE_SIZE)))

  return (
    <div className="wbn-status-card">
      <div className="wbn-status-head">
        <div>
          <h3>발송 작업 현황</h3>
          <p className="wbn-hint">
            작업 ID: <code className="wbn-mono">{sendStatus.sendId}</code> ·{' '}
            <span className={`wbn-pill wbn-pill--${stateTone}`}>{stateLabel}</span>
          </p>
        </div>
        <button type="button" className="btn btn--sm" disabled={statusLoading} onClick={onRefresh}>
          {statusLoading ? '조회 중…' : '결과 새로고침'}
        </button>
      </div>

      <p className="wbn-hint">
        ※ <strong>Firebase 요청 수락(ACCEPTED)</strong>은 Firebase가 발송 요청을 수락한 상태이며, 실제 기기 수신 완료를 의미하지 않습니다.
      </p>

      <dl className="wbn-summary-grid">
        <div><dt>선택 회원</dt><dd>{sendStatus.selectedMemberCount}명</dd></div>
        <div><dt>대상 기기</dt><dd>{sendStatus.targetDeviceCount}대</dd></div>
        <div className="is-ok"><dt>Firebase 요청 수락</dt><dd>{sendStatus.acceptedDeviceCount}대</dd></div>
        <div className="is-bad"><dt>실패 (FAILED)</dt><dd>{sendStatus.failedDeviceCount}대</dd></div>
        <div className="is-warn"><dt>건너뜀 (SKIPPED)</dt><dd>{sendStatus.skippedDeviceCount}대</dd></div>
        <div className="is-warn"><dt>결과 불명 (UNKNOWN)</dt><dd>{sendStatus.unknownDeviceCount}대</dd></div>
        <div><dt>기기 없는 회원</dt><dd>{sendStatus.noDeviceMemberCount}명</dd></div>
      </dl>

      {statusError && <p className="wbn-alert" role="alert">{statusError}</p>}

      {sendStatus.memberResults.length > 0 ? (
        <div className="wbn-tablewrap">
          <table className="wbn-table">
            <thead>
              <tr>
                <th>회원</th>
                <th>회원 요약</th>
                <th>기기별 결과</th>
              </tr>
            </thead>
            <tbody>
              {sendStatus.memberResults.map((member, idx) => {
                const devices = Array.isArray(member.deviceResults ?? member.devices)
                  ? (member.deviceResults ?? member.devices)
                  : []
                const memberKey = member.memberId ?? `${member.loginId ?? 'm'}-${idx}`
                return (
                  <tr key={memberKey}>
                    <td>
                      <strong>{member.name ?? '-'}</strong>
                      <span className="wbn-submeta wbn-mono">
                        {member.loginId ? `${member.loginId} · ` : ''}ID {member.memberId ?? '-'}
                      </span>
                    </td>
                    <td>
                      <span className="wbn-pill wbn-pill--muted">{member.summaryStatus ?? member.status ?? '-'}</span>
                    </td>
                    <td>
                      {devices.length === 0 ? (
                        <span className="wbn-submeta">등록 기기 없음</span>
                      ) : (
                        <ul className="wbn-device-results">
                          {devices.map((dev, devIdx) => {
                            const statusKey = String(dev.status ?? dev.result ?? 'UNKNOWN').toUpperCase()
                            const [label, tone] = DEVICE_STATUS_LABEL[statusKey] ?? [statusKey, 'muted']
                            return (
                              <li key={dev.installationId ?? devIdx}>
                                <span className={`wbn-pill wbn-pill--${tone}`}>{label}</span>
                                <span className="wbn-mono">{dev.platform ? `[${dev.platform}] ` : ''}{dev.installationId ?? '-'}</span>
                                {dev.errorMessage && <span className="wbn-err-text">{dev.errorMessage}</span>}
                                {!dev.errorMessage && dev.reason && <span className="wbn-err-text">{dev.reason}</span>}
                              </li>
                            )
                          })}
                        </ul>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="wbn-empty">표시할 회원별 결과가 아직 없습니다.</p>
      )}

      {totalPages > 1 && (
        <div className="wbn-pagination">
          <button
            type="button"
            className="btn btn--sm"
            disabled={statusLoading || sendStatus.page <= 0}
            onClick={() => onPageChange(sendStatus.page - 1)}
          >
            이전
          </button>
          <span className="wbn-hint">{sendStatus.page + 1} / {totalPages} 페이지</span>
          <button
            type="button"
            className="btn btn--sm"
            disabled={statusLoading || sendStatus.page + 1 >= totalPages}
            onClick={() => onPageChange(sendStatus.page + 1)}
          >
            다음
          </button>
        </div>
      )}
    </div>
  )
}

export function WookBulkPagination({
  currentPage,
  totalPages,
  pageSize = BULK_NOTICE_PAGE_SIZE,
  disabled = false,
  onPageChange,
}) {
  const safeTotalPages = Math.max(0, Number(totalPages) || 0)
  const displayTotalPages = Math.max(1, safeTotalPages)
  const safeCurrentPage = safeTotalPages > 0 ? resolveValidPage(currentPage, safeTotalPages) : 0
  const pageItems = buildPaginationItems(safeCurrentPage, safeTotalPages)
  const isFirst = safeCurrentPage <= 0
  const isLast = safeTotalPages <= 0 || safeCurrentPage + 1 >= safeTotalPages

  return (
    <nav className="wbn-pagination" aria-label="회원 목록 페이지 이동">
      <div className="wbn-page-numbers">
        <button
          type="button"
          className="btn btn--sm"
          disabled={disabled || isFirst}
          onClick={() => onPageChange(safeCurrentPage - 1)}
        >
          이전
        </button>

        {pageItems.map((item) => (
          item.type === 'ellipsis' ? (
            <span key={item.key} className="wbn-page-ellipsis" aria-hidden="true">…</span>
          ) : (
            <button
              key={item.page}
              type="button"
              className={`btn btn--sm wbn-page-btn${item.active ? ' is-active' : ''}`}
              aria-current={item.active ? 'page' : undefined}
              aria-label={`${item.label}페이지`}
              disabled={disabled || item.active}
              onClick={() => onPageChange(item.page)}
            >
              {item.label}
            </button>
          )
        ))}

        <button
          type="button"
          className="btn btn--sm"
          disabled={disabled || isLast}
          onClick={() => onPageChange(safeCurrentPage + 1)}
        >
          다음
        </button>
      </div>

      <span className="wbn-hint">
        {safeCurrentPage + 1} / {displayTotalPages} 페이지 (페이지당 최대 {pageSize}명 · 이동해도 선택 유지)
      </span>
    </nav>
  )
}

export function WookBulkMemberDetailPanel({
  inspectedMemberId,
  inspectedMemberSummary,
  inspectState,
  onClose,
}) {
  const inspectedVehicles = (inspectState.context?.vehicles ?? []).map((entry, idx) => describeMemberVehicle(entry, idx))
  const inspectedInstallations = filterMemberInstallations(
    inspectState.context?.installations ?? [],
    inspectedMemberId,
  )
  const member = inspectState.context?.member ?? inspectedMemberSummary

  return (
    <aside
      className={`wbn-detail-panel${inspectedMemberId ? ' is-open' : ''}`}
      aria-label="선택 회원 상세 정보"
    >
      <div className="wbn-detail-panel__head">
        <div>
          <h3>선택 회원 상세 정보</h3>
          <span className="wbn-pill wbn-pill--muted">발송 체크 상태와 독립</span>
        </div>
        {inspectedMemberId && (
          <button type="button" className="btn btn--sm" onClick={onClose}>
            닫기
          </button>
        )}
      </div>

      {!inspectedMemberId ? (
        <div className="wbn-detail-empty">
          <p className="wbn-hint">
            왼쪽 회원 목록에서 <strong>상세 보기</strong>를 누르면 차량·주차·등록 기기 정보가 이 패널에 표시됩니다.
          </p>
          <p className="wbn-hint">
            상세 보기는 발송 대상 체크박스 선택을 변경하지 않습니다.
          </p>
        </div>
      ) : (
        <div className="wbn-detail-body">
          {member && (
            <div className="wbn-detail-summary">
              <strong>{member.name ?? '-'}</strong>
              <span className="wbn-submeta wbn-mono">
                {member.loginId ? `${member.loginId} · ` : ''}ID {member.memberId ?? inspectedMemberId}
              </span>
            </div>
          )}

          {inspectState.loading && (
            <p className="wbn-hint" role="status">회원 상세 정보를 불러오는 중…</p>
          )}
          {inspectState.error && (
            <p className="wbn-alert" role="alert">{inspectState.error}</p>
          )}

          {inspectState.context && (
            <>
              <div className="wbn-detail-block">
                <h4>등록 기기 ({inspectedInstallations.length}대)</h4>
                {inspectedInstallations.length === 0 ? (
                  <p className="wbn-hint">등록된 알림 기기가 없습니다.</p>
                ) : (
                  <ul className="wbn-inspect__list">
                    {inspectedInstallations.map((inst) => (
                      <li key={inst.installationId}>
                        <span className="wbn-pill wbn-pill--info">{inst.platform || 'UNKNOWN'}</span>{' '}
                        <span className="wbn-mono">{inst.installationId}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="wbn-detail-block">
                <h4>차량 및 주차 현황 ({inspectedVehicles.length}대)</h4>
                {inspectedVehicles.length === 0 ? (
                  <p className="wbn-hint">등록된 차량이 없습니다.</p>
                ) : (
                  <ul className="wbn-inspect__list">
                    {inspectedVehicles.map((v) => (
                      <li key={v.key}>
                        <strong className="wbn-mono">{v.plateNumber}</strong> · {v.statusLabel}
                        {v.location && (
                          <span>
                            {' '}({[v.location.branchName, v.location.floorName, v.location.zoneName, v.location.seatNo].filter(Boolean).join(' · ')})
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </aside>
  )
}

export default function WookBulkNoticePanel() {
  const {
    selection,
    toggleMember,
    selectAllFiltered,
    clearAll,
    applyFilters,
  } = useWookBulkNoticeRecipients()

  const [searchInput, setSearchInput] = useState('')
  const [page, setPage] = useState(0)
  const [reloadTick, setReloadTick] = useState(0)
  const [listState, setListState] = useState({
    loading: true,
    items: [],
    page: 0,
    size: BULK_NOTICE_PAGE_SIZE,
    totalElements: 0,
    totalPages: 0,
    firebaseEnabled: false,
    error: '',
  })

  // 발송 대상 선택과 분리된 단건 회원 상세 보기 상태 (오른쪽 패널 / 좁은 화면 drawer)
  const [inspectedMemberId, setInspectedMemberId] = useState('')
  const [inspectedMemberSummary, setInspectedMemberSummary] = useState(null)
  const [inspectState, setInspectState] = useState({ loading: false, context: null, error: '' })

  // 메시지 및 대상 집합 확정·발송 상태
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [confirmError, setConfirmError] = useState('')
  const [recipientSet, setRecipientSet] = useState(null)

  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [uncertainSend, setUncertainSend] = useState(null) // { requestId, recipientSetId, title, body }
  const [sendStatus, setSendStatus] = useState(null)
  const [statusLoading, setStatusLoading] = useState(false)
  const [statusError, setStatusError] = useState('')

  const masterCheckboxRef = useRef(null)
  const membersSeqRef = useRef(0)
  const membersAbortRef = useRef(null)
  const inspectSeqRef = useRef(0)
  const inspectAbortRef = useRef(null)
  const statusAbortRef = useRef(null)
  const pollTimerRef = useRef(null)
  const sendingRef = useRef(false)
  const pendingRequestRef = useRef(null) // { fingerprint, requestId }

  const selectedCount = getSelectedMemberCount(selection, listState.totalElements)
  const masterState = getMasterCheckboxState(selection, listState.totalElements)
  const messageValidation = useMemo(() => validateNoticeMessage(title, body), [title, body])
  const locked = sending || confirming

  useEffect(() => {
    if (masterCheckboxRef.current) {
      masterCheckboxRef.current.indeterminate = masterState.indeterminate
    }
  }, [masterState.indeterminate])

  const invalidatePreview = useCallback(() => {
    setRecipientSet(null)
    setConfirmError('')
    setSendError('')
    setUncertainSend(null)
    pendingRequestRef.current = null
  }, [])

  // 회원 목록 조회 (검색어 + 기기 등록 여부 + 보유 기기 플랫폼 + 서버 페이지네이션 10명)
  useEffect(() => {
    membersAbortRef.current?.abort()
    const controller = new AbortController()
    membersAbortRef.current = controller
    const reqId = ++membersSeqRef.current

    getBulkNoticeMembers(
      {
        keyword: selection.keyword,
        deviceRegistration: selection.deviceRegistration,
        platform: selection.platform,
        page,
        size: BULK_NOTICE_PAGE_SIZE,
      },
      { signal: controller.signal },
    )
      .then((data) => {
        if (controller.signal.aborted || reqId !== membersSeqRef.current) return
        const validPage = resolveValidPage(page, data.totalPages)
        if (validPage !== page) {
          setPage(validPage)
          return
        }
        setListState({
          loading: false,
          items: data.items,
          page: data.page,
          size: data.size,
          totalElements: data.totalElements,
          totalPages: data.totalPages,
          firebaseEnabled: data.firebaseEnabled,
          error: '',
        })
      })
      .catch((error) => {
        if (controller.signal.aborted || reqId !== membersSeqRef.current) return
        setListState((prev) => ({
          ...prev,
          loading: false,
          error: describeWookNoticeError(error),
        }))
      })

    return () => controller.abort()
  }, [selection.keyword, selection.deviceRegistration, selection.platform, page, reloadTick])

  // 컴포넌트 언마운트 시 폴링 및 읽기 요청 정리
  useEffect(() => {
    return () => {
      membersAbortRef.current?.abort()
      inspectAbortRef.current?.abort()
      statusAbortRef.current?.abort()
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current)
    }
  }, [])

  function stopPolling() {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
    statusAbortRef.current?.abort()
  }

  function fetchSendStatus(sendId, targetPage = 0, { schedulePoll = false } = {}) {
    async function run() {
      statusAbortRef.current?.abort()
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current)
        pollTimerRef.current = null
      }
      const controller = new AbortController()
      statusAbortRef.current = controller

      setStatusLoading(true)
      setStatusError('')
      try {
        const data = await getBulkNoticeSendStatus(
          sendId,
          { page: targetPage, size: SEND_STATUS_PAGE_SIZE },
          { signal: controller.signal },
        )
        if (controller.signal.aborted) return
        setSendStatus(data)
        if (schedulePoll && (data.state === 'QUEUED' || data.state === 'PROCESSING')) {
          pollTimerRef.current = setTimeout(() => {
            void run()
          }, POLL_MS)
        }
      } catch (error) {
        if (controller.signal.aborted) return
        setStatusError(describeWookNoticeError(error))
      } finally {
        if (!controller.signal.aborted) setStatusLoading(false)
      }
    }

    void run()
  }

  function applyFilterChange(patch) {
    if (locked) return
    applyFilters({ ...patch, hadPreview: Boolean(recipientSet) })
    setPage(0)
    invalidatePreview()
    setListState((prev) => ({ ...prev, loading: true, error: '' }))
  }

  function handleSearchSubmit(event) {
    event.preventDefault()
    if (locked) return
    const trimmed = searchInput.trim()
    if (trimmed !== selection.keyword) {
      applyFilterChange({ keyword: trimmed })
    }
  }

  function handleFilterReset() {
    if (locked) return
    setSearchInput('')
    if (
      selection.keyword !== ''
      || selection.deviceRegistration !== 'ALL'
      || selection.platform !== 'ALL'
    ) {
      applyFilterChange({ keyword: '', deviceRegistration: 'ALL', platform: 'ALL' })
    }
  }

  function handleDeviceRegistrationChange(nextValue) {
    if (locked || nextValue === selection.deviceRegistration) return
    applyFilterChange({
      deviceRegistration: nextValue,
      platform: nextValue === 'UNREGISTERED' ? 'ALL' : selection.platform,
    })
  }

  function handlePlatformChange(nextValue) {
    if (locked || selection.deviceRegistration === 'UNREGISTERED' || nextValue === selection.platform) return
    applyFilterChange({ platform: nextValue })
  }

  function handleToggleMember(memberId) {
    if (locked) return
    toggleMember(memberId)
    invalidatePreview()
  }

  function handleMasterToggle() {
    if (locked || listState.totalElements === 0) return
    if (masterState.checked) {
      clearAll()
    } else {
      selectAllFiltered()
    }
    invalidatePreview()
  }

  function handleSelectAllFiltered() {
    if (locked || listState.totalElements === 0) return
    selectAllFiltered()
    invalidatePreview()
  }

  function handleClearAll() {
    if (locked) return
    clearAll()
    invalidatePreview()
  }

  function handlePageChange(nextPage) {
    if (locked || nextPage === page || nextPage < 0 || nextPage >= Math.max(1, listState.totalPages)) return
    setPage(nextPage)
    setListState((prev) => ({ ...prev, loading: true, error: '' }))
  }

  function handleCloseInspect() {
    inspectAbortRef.current?.abort()
    setInspectedMemberId('')
    setInspectedMemberSummary(null)
    setInspectState({ loading: false, context: null, error: '' })
  }

  // 발송 대상 체크 상태에 영향 없이 선택한 1명의 차량·주차·기기 정보만 오른쪽 패널에 조회
  function handleInspectMember(member) {
    const targetId = String(member.memberId)
    if (inspectedMemberId === targetId) {
      handleCloseInspect()
      return
    }
    inspectAbortRef.current?.abort()
    const controller = new AbortController()
    inspectAbortRef.current = controller
    const reqId = ++inspectSeqRef.current

    setInspectedMemberId(targetId)
    setInspectedMemberSummary(member)
    setInspectState({ loading: true, context: null, error: '' })

    getPushTestMemberContext(targetId, { signal: controller.signal })
      .then((context) => {
        if (controller.signal.aborted || reqId !== inspectSeqRef.current) return
        setInspectState({ loading: false, context, error: '' })
      })
      .catch((error) => {
        if (controller.signal.aborted || reqId !== inspectSeqRef.current) return
        setInspectState({ loading: false, context: null, error: describePushTestError(error) })
      })
  }

  async function handleConfirmRecipientSet() {
    if (locked) return
    if (selectedCount === 0) {
      setConfirmError('발송할 회원을 1명 이상 선택해 주세요.')
      return
    }
    if (!messageValidation.valid) {
      setConfirmError(messageValidation.error)
      return
    }

    setConfirming(true)
    setConfirmError('')
    setSendError('')
    setUncertainSend(null)
    pendingRequestRef.current = null

    try {
      const payload = buildRecipientSetPayload(selection)
      const confirmed = await createBulkNoticeRecipientSet(payload)
      setRecipientSet(confirmed)
    } catch (error) {
      setRecipientSet(null)
      setConfirmError(describeWookNoticeError(error))
    } finally {
      setConfirming(false)
    }
  }

  async function executeSend({ requestId, recipientSetId, sendTitle, sendBody }) {
    if (sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    setSendError('')
    stopPolling()

    try {
      const accepted = await sendBulkNotice({
        requestId,
        recipientSetId,
        title: sendTitle,
        body: sendBody,
      })
      setUncertainSend(null)
      pendingRequestRef.current = null
      setSendStatus({
        sendId: accepted.sendId,
        state: accepted.state ?? 'QUEUED',
        selectedMemberCount: recipientSet?.selectedMemberCount ?? selectedCount,
        targetDeviceCount: recipientSet?.targetDeviceCount ?? 0,
        acceptedDeviceCount: 0,
        failedDeviceCount: 0,
        skippedDeviceCount: 0,
        unknownDeviceCount: 0,
        noDeviceMemberCount: recipientSet?.noDeviceMemberCount ?? 0,
        memberResults: [],
        page: 0,
        size: SEND_STATUS_PAGE_SIZE,
        totalElements: 0,
      })
      void fetchSendStatus(accepted.sendId, 0, { schedulePoll: true })
    } catch (error) {
      setSendError(describeWookNoticeError(error))
      // 네트워크 단절/타임아웃 등 응답 불확실 시 같은 requestId로 재확인할 수 있게 보존합니다.
      if (!error?.status || error.status >= 500) {
        setUncertainSend({ requestId, recipientSetId, title: sendTitle, body: sendBody })
      }
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  async function handleActualSend() {
    if (locked || !recipientSet) return
    if (!listState.firebaseEnabled) {
      setSendError('서버의 Firebase 발송이 비활성화되어 있어 발송할 수 없습니다.')
      return
    }
    if (!messageValidation.valid) {
      setSendError(messageValidation.error)
      return
    }
    if (recipientSet.selectedMemberCount <= 0) {
      setSendError('선택된 발송 대상 회원이 없습니다.')
      return
    }

    const fingerprint = `${recipientSet.recipientSetId}|${messageValidation.trimmedTitle}|${messageValidation.trimmedBody}`
    let requestId
    if (pendingRequestRef.current?.fingerprint === fingerprint) {
      requestId = pendingRequestRef.current.requestId
    } else {
      requestId = createNoticeRequestId()
      pendingRequestRef.current = { fingerprint, requestId }
    }

    await executeSend({
      requestId,
      recipientSetId: recipientSet.recipientSetId,
      sendTitle: messageValidation.trimmedTitle,
      sendBody: messageValidation.trimmedBody,
    })
  }

  async function handleRecheckSameRequest() {
    if (!uncertainSend || locked) return
    await executeSend({
      requestId: uncertainSend.requestId,
      recipientSetId: uncertainSend.recipientSetId,
      sendTitle: uncertainSend.title,
      sendBody: uncertainSend.body,
    })
  }

  const hasActiveFilters = Boolean(
    selection.keyword
    || selection.deviceRegistration !== 'ALL'
    || selection.platform !== 'ALL',
  )
  const platformDisabled = locked || selection.deviceRegistration === 'UNREGISTERED'

  const canConfirm = !locked && selectedCount > 0 && messageValidation.valid && !listState.error
  const canSend = !locked
    && Boolean(recipientSet)
    && recipientSet.selectedMemberCount > 0
    && messageValidation.valid
    && listState.firebaseEnabled

  return (
    <Card title="공지사항 다중·전체 발송" className="wbn">
      <p className="wbn-intro">
        회원을 개별 선택하거나 현재 필터 조건에 해당하는 <strong>전체 페이지 대상</strong>을 선택해
        선택 회원의 <strong>유효한 등록 기기 전체</strong>로 같은 공지를 발송합니다.
      </p>

      {!listState.loading && !listState.error && !listState.firebaseEnabled && (
        <p className="wbn-alert" role="alert">
          서버의 Firebase 발송이 비활성화되어 있어 발송을 진행할 수 없습니다.
        </p>
      )}

      {/* 상단 좌우 분할: 왼쪽 회원 목록(10명 서버 페이징) · 오른쪽 공지 메시지 작성(상) + 선택 회원 상세 정보(하) */}
      <div className="wbn-member-split">
        <section className="wbn-section wbn-member-list-pane" aria-label="공지 대상 회원 목록">
          <form className="wbn-search" onSubmit={handleSearchSubmit}>
            <input
              type="search"
              value={searchInput}
              disabled={locked}
              placeholder="회원 이름 또는 로그인 ID 검색"
              aria-label="공지 대상 회원 검색"
              onChange={(event) => setSearchInput(event.target.value)}
            />
            <button type="submit" className="btn btn--sm" disabled={locked || listState.loading}>
              검색
            </button>
            {hasActiveFilters && (
              <button type="button" className="btn btn--sm" disabled={locked} onClick={handleFilterReset}>
                필터 초기화
              </button>
            )}
          </form>

          <div className="wbn-filters">
            <label className="wbn-filter-field">
              <span>기기 등록 여부</span>
              <select
                value={selection.deviceRegistration}
                disabled={locked}
                aria-label="기기 등록 여부 필터"
                onChange={(event) => handleDeviceRegistrationChange(event.target.value)}
              >
                {DEVICE_REGISTRATION_LABELS.map(([value, labelText]) => (
                  <option key={value} value={value}>{labelText}</option>
                ))}
              </select>
            </label>

            <label className="wbn-filter-field">
              <span>보유 기기 플랫폼 (목록 필터)</span>
              <select
                value={selection.platform}
                disabled={platformDisabled}
                aria-label="보유 기기 플랫폼 필터"
                onChange={(event) => handlePlatformChange(event.target.value)}
              >
                {PLATFORM_LABELS.map(([value, labelText]) => (
                  <option key={value} value={value}>{labelText}</option>
                ))}
              </select>
            </label>
          </div>

          <p className="wbn-hint">
            ※ 보유 기기 플랫폼은 해당 플랫폼 기기를 보유한 회원을 찾는 목록 필터이며,
            실제 공지 발송은 선택된 회원의 <strong>유효한 등록 기기 전체</strong>로 전송됩니다.
            {selection.deviceRegistration === 'UNREGISTERED' && ' (기기 미등록 필터에서는 플랫폼 선택이 비활성화됩니다.)'}
          </p>

          {selection.resetNotice && (
            <p className="wbn-notice" role="status">{selection.resetNotice}</p>
          )}

          <div className="wbn-toolbar">
            <label className="wbn-master-check">
              <input
                ref={masterCheckboxRef}
                type="checkbox"
                checked={masterState.checked}
                disabled={locked || listState.totalElements === 0}
                onChange={handleMasterToggle}
              />
              <span>
                {hasActiveFilters
                  ? `현재 필터 전체 선택 (${listState.totalElements}명)`
                  : `허용 전체 회원 선택 (${listState.totalElements}명)`}
              </span>
            </label>
            <div className="wbn-toolbar__actions">
              <button
                type="button"
                className="btn btn--sm"
                disabled={locked || listState.totalElements === 0}
                onClick={handleSelectAllFiltered}
              >
                전체 선택
              </button>
              <button
                type="button"
                className="btn btn--sm"
                disabled={locked || selectedCount === 0}
                onClick={handleClearAll}
              >
                전체 해제
              </button>
            </div>
          </div>

          <p className="wbn-selection-summary" role="status">
            선택된 회원: <strong>{selectedCount}명</strong>
            {' / '}필터 결과 전체 {listState.totalElements}명
            {selection.selectionMode === 'ALL_FILTERED' && (
              <span className="wbn-pill wbn-pill--info">
                {selection.excludedMemberIds.length > 0
                  ? `전체 필터 선택 중 (${selection.excludedMemberIds.length}명 제외)`
                  : '현재 필터 전체 페이지 선택'}
              </span>
            )}
          </p>

          {listState.error && (
            <div className="wbn-alert" role="alert">
              회원 목록 조회 실패: {listState.error}{' '}
              <button
                type="button"
                className="wbn-link"
                onClick={() => {
                  setListState((prev) => ({ ...prev, loading: true, error: '' }))
                  setReloadTick((tick) => tick + 1)
                }}
              >
                다시 시도
              </button>
            </div>
          )}

          <div className="wbn-tablewrap">
            <table className="wbn-table">
              <thead>
                <tr>
                  <th className="wbn-col-check">선택</th>
                  <th>회원</th>
                  <th>등록 기기</th>
                  <th>상세</th>
                </tr>
              </thead>
              <tbody>
                {listState.loading && listState.items.length === 0 ? (
                  <tr><td colSpan={4} className="wbn-empty-cell">회원 목록을 불러오는 중…</td></tr>
                ) : listState.items.length === 0 ? (
                  <tr><td colSpan={4} className="wbn-empty-cell">조건에 맞는 회원이 없습니다.</td></tr>
                ) : listState.items.map((member) => {
                  const checked = isMemberSelected(selection, member.memberId)
                  const inspecting = inspectedMemberId === String(member.memberId)
                  const deviceCount = Number(member.installationCount ?? 0)
                  const rowClass = [checked ? 'is-selected' : '', inspecting ? 'is-inspecting' : ''].filter(Boolean).join(' ')
                  return (
                    <tr key={member.memberId} className={rowClass || undefined}>
                      <td className="wbn-col-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={locked}
                          aria-label={`${member.name} (${member.loginId}) 선택`}
                          onChange={() => handleToggleMember(member.memberId)}
                        />
                      </td>
                      <td>
                        <strong>{member.name}</strong>
                        <span className="wbn-submeta wbn-mono">{member.loginId} · ID {member.memberId}</span>
                      </td>
                      <td>
                        {deviceCount > 0 ? (
                          <span className="wbn-pill wbn-pill--ok">{deviceCount}대</span>
                        ) : (
                          <span className="wbn-pill wbn-pill--muted">기기 없음</span>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn--sm"
                          aria-pressed={inspecting}
                          onClick={() => handleInspectMember(member)}
                        >
                          {inspecting ? '닫기' : '상세 보기'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <WookBulkPagination
            currentPage={page}
            totalPages={listState.totalPages}
            pageSize={BULK_NOTICE_PAGE_SIZE}
            disabled={locked}
            onPageChange={handlePageChange}
          />
        </section>

        {/* 오른쪽 컬럼: 위 공지 메시지 작성 + 아래 선택 회원 상세 정보 */}
        <div className="wbn-side-column">
          <section className="wbn-section wbn-compose" aria-label="공지 메시지 작성">
            <h3>공지 메시지 작성</h3>

            <label className="wbn-field">
              <span>알림 제목 ({messageValidation.trimmedTitle.length}/{NOTICE_TITLE_MAX}자)</span>
              <input
                type="text"
                value={title}
                maxLength={NOTICE_TITLE_MAX + 20}
                disabled={locked}
                placeholder="공지 제목을 입력하세요 (최대 100자)"
                onChange={(event) => {
                  setTitle(event.target.value)
                  setConfirmError('')
                  setSendError('')
                  pendingRequestRef.current = null
                }}
              />
            </label>

            <label className="wbn-field">
              <span>알림 내용 ({messageValidation.trimmedBody.length}/{NOTICE_BODY_MAX}자)</span>
              <textarea
                rows={5}
                value={body}
                maxLength={NOTICE_BODY_MAX + 50}
                disabled={locked}
                placeholder="공지 내용을 입력하세요 (최대 500자)"
                onChange={(event) => {
                  setBody(event.target.value)
                  setConfirmError('')
                  setSendError('')
                  pendingRequestRef.current = null
                }}
              />
            </label>

            {!messageValidation.valid && (title || body) && (
              <p className="wbn-alert" role="alert">{messageValidation.error}</p>
            )}

            <div className="wbn-actions">
              <button
                type="button"
                className="btn btn--sm btn--dark"
                disabled={!canConfirm}
                onClick={() => void handleConfirmRecipientSet()}
              >
                {confirming ? '발송 대상 확정 중…' : '발송 대상 확정 및 미리보기'}
              </button>
            </div>

            {confirmError && <p className="wbn-alert" role="alert">{confirmError}</p>}

            {recipientSet && (
              <div className="wbn-preview">
                <h4>확정된 발송 미리보기</h4>
                <dl className="wbn-preview-dl">
                  <div><dt>선택 회원 수</dt><dd><strong>{recipientSet.selectedMemberCount}명</strong></dd></div>
                  <div><dt>대상 기기 수</dt><dd><strong>{recipientSet.targetDeviceCount}대</strong></dd></div>
                  <div><dt>기기 없는 회원 수</dt><dd>{recipientSet.noDeviceMemberCount}명</dd></div>
                  <div><dt>확정 유효 시각</dt><dd className="wbn-mono">{formatSeoulTime(recipientSet.expiresAt)}</dd></div>
                </dl>
                <div className="wbn-preview-msg">
                  <strong>{messageValidation.trimmedTitle}</strong>
                  <p>{messageValidation.trimmedBody}</p>
                </div>
                {recipientSet.targetDeviceCount === 0 && (
                  <p className="wbn-notice">선택된 회원 중 등록된 알림 기기가 있는 대상이 0대입니다.</p>
                )}
                <div className="wbn-actions">
                  <button
                    type="button"
                    className="btn btn--sm btn--dark"
                    disabled={!canSend}
                    onClick={() => void handleActualSend()}
                  >
                    {sending ? '발송 요청 중…' : '실제 발송'}
                  </button>
                </div>
              </div>
            )}

            {sendError && <p className="wbn-alert" role="alert">{sendError}</p>}

            {uncertainSend && (
              <div className="wbn-notice" role="status">
                <p>
                  응답을 확인하지 못했습니다. 중복 발송 방지를 위해 새 요청을 만들지 않고 동일한 요청 ID(
                  <code className="wbn-mono">{uncertainSend.requestId.slice(0, 8)}</code>)로 다시 확인할 수 있습니다.
                </p>
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={sending}
                  onClick={() => void handleRecheckSameRequest()}
                >
                  같은 요청 다시 확인
                </button>
              </div>
            )}
          </section>

          {/* 좁은 화면 drawer 배경 */}
          {inspectedMemberId && (
            <div
              className="wbn-detail-backdrop"
              aria-hidden="true"
              onClick={handleCloseInspect}
            />
          )}

          {/* 공지 메시지 작성 아래: 선택 회원 상세 정보 패널 */}
          <WookBulkMemberDetailPanel
            inspectedMemberId={inspectedMemberId}
            inspectedMemberSummary={inspectedMemberSummary}
            inspectState={inspectState}
            onClose={handleCloseInspect}
          />
        </div>
      </div>

      <WookBulkSendStatusView
        sendStatus={sendStatus}
        statusLoading={statusLoading}
        statusError={statusError}
        onPageChange={(nextPage) => sendStatus && void fetchSendStatus(sendStatus.sendId, nextPage, { schedulePoll: false })}
        onRefresh={() => sendStatus && void fetchSendStatus(sendStatus.sendId, sendStatus.page, { schedulePoll: false })}
      />
    </Card>
  )
}
