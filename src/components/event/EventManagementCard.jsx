import { useEffect, useRef, useState } from 'react'
import Card from '../common/Card.jsx'
import { getEvent, startEvent, endEvent } from '../../api/eventApi.js'
import { errorMessage } from '../../api/client.js'
import './EventManagementCard.css'

const STATUS = { READY: '시작 전', OPEN: '진행 중', ENDED: '종료' }

function EventManagementCard() {
  const [event, setEvent] = useState(null)
  const [name, setName] = useState('차곡 테스트 쿠폰')
  const [quantity, setQuantity] = useState('100')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const lifecycle = useRef({ active: false, version: 0, busy: false, dirty: false, poll: null })

  useEffect(() => {
    // StrictMode 재실행과 이전 조회의 늦은 응답을 각각 구분합니다.
    const state = lifecycle.current
    state.active = true
    let stopped = false
    let timer
    let request
    let pollGeneration = 0
    async function poll() {
      if (stopped) return
      const generation = ++pollGeneration
      if (!state.busy && !document.hidden) {
        const version = state.version
        const currentRequest = new AbortController()
        request = currentRequest
        try {
          const next = await getEvent({ signal: currentRequest.signal })
          if (!stopped && version === state.version) {
            setEvent(next)
            setError('')
            if (!state.dirty || next.status === 'OPEN') {
              setName(next.name)
              setQuantity(String(next.totalQuantity))
            }
          }
        } catch (failure) {
          if (!stopped && !currentRequest.signal.aborted && version === state.version) {
            setError(errorMessage(failure))
          }
        }
      }
      if (!stopped && generation === pollGeneration) timer = setTimeout(poll, 2000)
    }
    state.poll = () => {
      state.version += 1
      clearTimeout(timer)
      request?.abort()
      void poll()
    }
    void poll()
    return () => {
      stopped = true
      state.active = false
      clearTimeout(timer)
      request?.abort()
      state.poll = null
    }
  }, [])

  async function mutate(action) {
    const state = lifecycle.current
    if (state.busy) return
    if (action === 'start' && (!name.trim() || name.trim().length > 100 ||
      !/^\d+$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > 100000)) {
      setError('이벤트명은 1~100자, 발급 수량은 1~100,000 사이의 정수로 입력해주세요.')
      return
    }
    if (action === 'end' && !window.confirm('이벤트를 종료할까요? 대기 중인 신청은 종료 처리되고, 발급된 쿠폰은 유지됩니다.')) return
    state.busy = true
    state.version += 1
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = action === 'start'
        ? await startEvent(name.trim(), Number(quantity))
        : await endEvent()
      if (!state.active) return
      setEvent(next)
      setName(next.name)
      setQuantity(String(next.totalQuantity))
      state.dirty = false
      setNotice(action === 'start' ? '이벤트를 시작했습니다. 앱 알림 탭에서 참여할 수 있습니다.' : '이벤트를 종료했습니다.')
    } catch (failure) {
      if (state.active) setError(errorMessage(failure))
    } finally {
      state.busy = false
      // 변동 전에 시작된 GET 응답이 POST 결과를 덮지 못하도록 합니다.
      state.version += 1
      if (state.active) setBusy(false)
    }
  }

  const open = event?.status === 'OPEN'
  return (
    <Card className="event-admin" title="이벤트 관리"
      extra={<span className={`event-admin__badge ${open ? 'event-admin__badge--open' : ''}`}>{event ? STATUS[event.status] ?? event.status : '연결 확인 중'}</span>}>
      <div className="event-admin__layout">
        <form className="event-admin__form" onSubmit={(e) => { e.preventDefault(); void mutate('start') }}>
          <p className="event-admin__eyebrow">COUPON EVENT · TEST</p>
          <p className="event-admin__description">회원 앱의 알림 탭에 표시됩니다. 준비한 수량이 모두 발급되면 자동으로 종료됩니다.</p>
          <div className="event-admin__fields">
            <label>이벤트명<input value={name} maxLength={100} required disabled={busy || open}
              onChange={(e) => { lifecycle.current.dirty = true; setName(e.target.value) }} /></label>
            <label>발급 수량<input type="number" min="1" max="100000" step="1" required value={quantity} disabled={busy || open}
              onChange={(e) => { lifecycle.current.dirty = true; setQuantity(e.target.value) }} /></label>
          </div>
          <div className="event-admin__actions">
            <button className="event-admin__primary" type="submit" disabled={!event || busy || open}>
              {busy ? '처리 중…' : event?.status === 'ENDED' ? '새 이벤트 시작' : '이벤트 시작'}
            </button>
            <button type="button" disabled={!open || busy} onClick={() => void mutate('end')}>이벤트 종료</button>
            <button type="button" className="event-admin__refresh" disabled={busy} onClick={() => lifecycle.current.poll?.()}>새로고침</button>
          </div>
        </form>
        <div className="event-admin__summary">
          <div className="event-admin__stats">
            <div><span>전체 수량</span><strong>{event?.totalQuantity?.toLocaleString() ?? '–'}<small>장</small></strong></div>
            <div><span>발급 완료</span><strong>{event?.issuedQuantity?.toLocaleString() ?? '–'}<small>장</small></strong></div>
            <div><span>남은 수량</span><strong>{event?.remainingQuantity?.toLocaleString() ?? '–'}<small>장</small></strong></div>
            <div><span>현재 대기</span><strong>{event?.waitingCount?.toLocaleString() ?? '–'}<small>명</small></strong></div>
          </div>
          <p className="event-admin__state" aria-live="polite">
            {!event ? '서버의 이벤트 상태를 확인하고 있습니다.' : event.status === 'OPEN' ? '신청 접수 중 · 현황은 약 2초마다 갱신됩니다.' : event.status === 'READY' ? '이벤트를 시작하면 회원이 신청할 수 있습니다.' : event.endReason === 'SOLD_OUT' ? '수량 소진으로 자동 종료되었습니다.' : '관리자가 이벤트를 종료했습니다.'}
          </p>
        </div>
      </div>
      {error && <p className="event-admin__error" role="alert">{error}</p>}
      {notice && <p className="event-admin__notice" role="status">{notice}</p>}
      <p className="event-admin__footnote">전체 지점 공통 테스트 이벤트입니다. 실제 주차 할인에는 사용할 수 없습니다. 새 이벤트를 시작하거나 Spring 서버를 재시작하면 이전 테스트 신청·발급 내역이 초기화됩니다.</p>
    </Card>
  )
}

export default EventManagementCard
