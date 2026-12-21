import { useEffect, useRef, useState } from 'react'
import { getTestPushTargets, PUSH_INSTALLATIONS_CHANGED, sendTestPush } from '../../api/notificationApi.js'
import { errorMessage } from '../../api/client.js'
import Card from '../common/Card.jsx'
import './PushTestPanel.css'

// 관리자 웹은 발송을 요청합니다. FCM 등록은 Android 또는 Flutter 웹 회원 앱이 담당합니다.
// 목록을 다시 읽어도 다른 기기로 조용히 바뀌지 않도록, 기존 선택은 목록에 있을 때만 유지합니다.
function selectTarget(data, previous = null) {
  const ids = data.installations.map((item) => item.installationId)
  // 새로고침으로 선택한 기기가 사라지면 선택을 비웁니다. 다른 기기로 자동 변경하지 않습니다.
  if (previous !== null) return ids.includes(previous) ? previous : ''
  if (ids.includes(data.defaultInstallationId)) return data.defaultInstallationId
  return ids.length === 1 ? ids[0] : ''
}

function loadError(error) {
  return error.response?.status === 404
    ? '푸시 테스트 API가 없습니다. Spring 서버를 local 프로필로 실행한 뒤 다시 조회하세요.'
    : errorMessage(error)
}

export default function PushTestPanel() {
  const [targets, setTargets] = useState(null)
  const [selectedId, setSelectedId] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [targetsError, setTargetsError] = useState('')
  const [result, setResult] = useState('')
  const [targetsStale, setTargetsStale] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const initiallyLoaded = useRef(false)

  useEffect(() => {
    let disposed = false
    let requestId = 0
    let controller

    async function loadTargets() {
      const currentRequest = ++requestId
      controller?.abort()
      controller = new AbortController()
      setLoading(true)
      setTargetsError('')
      try {
        const data = await getTestPushTargets(controller.signal)
        if (disposed || currentRequest !== requestId) return
        const hadTargets = initiallyLoaded.current
        initiallyLoaded.current = true
        setTargets(data)
        setTargetsStale(false)
        setSelectedId((previous) => selectTarget(data, hadTargets ? previous : null))
      } catch (err) {
        if (disposed || currentRequest !== requestId) return
        // 실패한 조회를 기기 삭제로 해석하지 않고, 성공적으로 다시 조회할 때까지 발송을 막습니다.
        setTargetsStale(true)
        setTargetsError(loadError(err))
      } finally {
        if (!disposed && currentRequest === requestId) setLoading(false)
      }
    }

    function reloadWhenVisible() {
      if (document.visibilityState === 'visible') loadTargets()
    }

    loadTargets()
    window.addEventListener(PUSH_INSTALLATIONS_CHANGED, loadTargets)
    window.addEventListener('focus', reloadWhenVisible)
    document.addEventListener('visibilitychange', reloadWhenVisible)
    return () => {
      disposed = true
      controller?.abort()
      window.removeEventListener(PUSH_INSTALLATIONS_CHANGED, loadTargets)
      window.removeEventListener('focus', reloadWhenVisible)
      document.removeEventListener('visibilitychange', reloadWhenVisible)
    }
  }, [reloadKey])

  function refresh() {
    setError('')
    setResult('')
    setReloadKey((key) => key + 1)
  }

  async function send(event) {
    event.preventDefault()
    if (!selectedId || loading || sending || targetsStale || !targets?.firebaseEnabled) return
    setSending(true)
    setError('')
    setResult('')
    try {
      const accepted = await sendTestPush(selectedId)
      if (!accepted) {
        setError('서버가 예상한 발송 완료 응답(204)을 반환하지 않았습니다.')
        return
      }
      // 204는 Firebase의 요청 수락입니다. 기기 수신 확인 응답으로 해석하지 않습니다.
      setResult('Firebase가 발송 요청을 수락했습니다. 선택한 기기에서 알림 수신을 확인하세요.')
    } catch (err) {
      setError(errorMessage(err))
      // 조회 직후 연결이 해제되거나 Firebase에서 만료된 기기라면 목록도 바로 맞춥니다.
      if (err.response?.status === 404) setReloadKey((key) => key + 1)
    } finally {
      setSending(false)
    }
  }

  const installations = targets?.installations ?? []
  const selected = installations.find((item) => item.installationId === selectedId)

  return (
    <Card title="앱 테스트 알림" className="push-test">
      <p>알림을 받을 기기를 선택하세요. 앱에서 연결을 끊으면 목록에 자동 반영되며, 새로고침으로 현재 상태를 다시 불러올 수 있습니다.</p>
      <form onSubmit={send} aria-busy={loading || sending}>
        <label htmlFor="push-test-target">수신 기기</label>
        <select id="push-test-target" value={selectedId} disabled={loading || sending} onChange={(event) => {
          setSelectedId(event.target.value)
          setError('')
          setResult('')
        }}>
          <option value="">{loading ? '기기 조회 중…' : '기기를 선택하세요'}</option>
          {installations.map((item) => (
            <option key={item.installationId} value={item.installationId}>
              회원 {item.memberId} · {item.platform} · {item.installationId}
            </option>
          ))}
        </select>
        {selected && <p className="push-test__detail">
          설치 UUID: <code>{selected.installationId}</code>
          {selected.updatedAt && <> · 최근 등록: {new Date(selected.updatedAt).toLocaleString('ko-KR')}</>}
        </p>}
        {!loading && targets && !targetsStale && installations.length === 0 && <p role="status">
          등록된 기기가 없습니다. 앱의 알림 탭에서 등록 상태를 확인하고 다시 등록한 뒤 목록을 새로고침하세요.
        </p>}
        {targets && targetsStale && <p role="alert">
          기기 목록 조회에 실패해 마지막 확인 정보를 표시하고 있습니다. 새로고침에 성공한 뒤 발송할 수 있습니다.
        </p>}
        {targets && !targets.firebaseEnabled && <p role="alert">
          서버의 Firebase 발송이 비활성화되어 있습니다. FCM_PROJECT_ID와 ADC 인증 설정을 확인한 뒤 서버를 재시작하세요.
        </p>}
        <p className="push-test__detail">발송 내용: 차곡 테스트 / 버튼 연결 성공</p>
        <div className="push-test__actions">
          <button type="button" className="btn btn--sm" onClick={refresh} disabled={loading || sending}>
            {loading ? '조회 중…' : '기기 목록 새로고침'}
          </button>
          <button type="submit" className="btn btn--sm" disabled={!selectedId || loading || sending || targetsStale || !targets?.firebaseEnabled}>
            {sending ? '발송 요청 중…' : '선택 기기로 발송'}
          </button>
        </div>
      </form>
      {targetsError && <p role="alert">{targetsError}</p>}
      {error && <p role="alert">{error}</p>}
      {result && <p role="status">{result}</p>}
    </Card>
  )
}
