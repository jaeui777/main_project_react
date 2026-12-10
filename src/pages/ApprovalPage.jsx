import { useEffect, useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import { useToast } from '../components/common/toastContext.js'
import { getRegisters, changeRegisterStatus, REGISTER_CHANGED } from '../api/registerApi.js'
import { errorMessage } from '../api/client.js'
import './MemberManagePage.css' // 표 스타일(mm-table) 같이 사용
import './ApprovalPage.css'

// 서버 enum 값 → 화면 표시
const STATUS_LABEL = { PENDING: '승인 대기', APPROVED: '승인', REJECTED: '반려' }
const TYPE_LABEL = { NORMAL: '일반', EV: '전기차' }

// '2026-12-08T16:39:12.123' → '2026-12-08 16:39'
function formatDate(value) {
    return value ? value.slice(0, 16).replace('T', ' ') : '-'
}

function ApprovalPage() {
    const showToast = useToast()
    const [registers, setRegisters] = useState(null) // null: 불러오는 중
    const [error, setError] = useState('')
    const [tab, setTab] = useState('PENDING')
    const [query, setQuery] = useState('')
    const [savingId, setSavingId] = useState(null)
    const [rejecting, setRejecting] = useState(null) // 반려 사유 입력 중인 registerId
    const [reason, setReason] = useState('')

    // 전체를 한 번 불러오고 탭은 화면에서 거르기 (탭마다 개수 표시)
    useEffect(() => {
        let ignore = false
        getRegisters()
            .then((data) => {
                if (!ignore) setRegisters(data)
            })
            .catch((err) => {
                if (!ignore) setError(errorMessage(err))
            })
        return () => {
            ignore = true
        }
    }, [])

    const list = registers ?? []
    const tabs = Object.keys(STATUS_LABEL).map((status) => ({
        value: status,
        label: `${STATUS_LABEL[status]} ${list.filter((r) => r.status === status).length}`,
    }))

    // 탭 + 검색어(번호판·회원 이름·아이디)로 거르기
    const keyword = query.trim().toLowerCase()
    const visible = list.filter((r) => {
        if (r.status !== tab) return false
        if (!keyword) return true
        return [r.plateNumber, r.memberName, r.loginId].some((value) => value?.toLowerCase().includes(keyword))
    })

    // 승인 또는 반려 저장
    async function save(register, changes) {
        setSavingId(register.registerId)
        try {
            const updated = await changeRegisterStatus(register.registerId, changes)
            setRegisters((prev) => prev.map((r) => (r.registerId === updated.registerId ? updated : r)))
            showToast(`${updated.plateNumber} 차량을 ${STATUS_LABEL[updated.status]} 처리했습니다.`)
            setRejecting(null)
            setReason('')
            window.dispatchEvent(new Event(REGISTER_CHANGED))
        } catch (err) {
            showToast(errorMessage(err))
        } finally {
            setSavingId(null)
        }
    }

    function startReject(register) {
        setRejecting(register.registerId)
        setReason('')
    }

    function submitReject(register) {
        if (!reason.trim()) {
            showToast('반려 사유를 입력해 주세요.')
            return
        }
        save(register, { status: 'REJECTED', rejectReason: reason.trim() })
    }

    return (
        <>
            <PageHeader title="차량 등록 승인" subtitle="회원이 앱에서 등록한 차량을 확인하고 승인 · 반려">
                <Segmented label="신청 상태" options={tabs} value={tab} onChange={setTab} />
            </PageHeader>

            <div className="page-body">
                <Card
                    className="mm-card"
                    title="등록 신청 목록"
                    extra={
                        <input
                            className="input mm-search"
                            type="search"
                            placeholder="번호판 · 이름 · 아이디 검색"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                        />
                    }
                >
                    {error ? (
                        <p className="empty mm-error">{error}</p>
                    ) : registers === null ? (
                        <p className="empty">불러오는 중…</p>
                    ) : visible.length === 0 ? (
                        <p className="empty">{STATUS_LABEL[tab]} 상태인 신청이 없습니다.</p>
                    ) : (
                        <table className="mm-table">
                            <thead>
                                <tr>
                                    <th>신청일</th>
                                    <th>번호판</th>
                                    <th>차종</th>
                                    <th>크기</th>
                                    <th>회원</th>
                                    <th>전화번호</th>
                                    {tab === 'PENDING' ? <th>처리</th> : <th>처리일</th>}
                                    {tab === 'REJECTED' && <th>반려 사유</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {visible.map((r) => {
                                    const saving = savingId === r.registerId
                                    return (
                                        <tr key={r.registerId}>
                                            <td className="mono mm-date">{formatDate(r.registeredAt)}</td>
                                            <td>
                                                <span className="plate">{r.plateNumber}</span>
                                            </td>
                                            <td>
                                                {r.vehicleType === 'EV' ? (
                                                    <span className="chip chip--green">전기차</span>
                                                ) : (
                                                    TYPE_LABEL[r.vehicleType] ?? r.vehicleType
                                                )}
                                            </td>
                                            <td>{r.vehicleSize || '-'}</td>
                                            <td>
                                                {r.memberName}
                                                <span className="ap-sub">{r.loginId}</span>
                                            </td>
                                            <td className="mono">{r.phone || '-'}</td>
                                            {tab === 'PENDING' ? (
                                                <td>
                                                    {rejecting === r.registerId ? (
                                                        <div className="ap-actions">
                                                            <input
                                                                className="input ap-reason"
                                                                placeholder="반려 사유"
                                                                value={reason}
                                                                autoFocus
                                                                onChange={(e) => setReason(e.target.value)}
                                                                onKeyDown={(e) => e.key === 'Enter' && submitReject(r)}
                                                            />
                                                            <button type="button" className="btn btn--sm btn--red" disabled={saving} onClick={() => submitReject(r)}>
                                                                반려
                                                            </button>
                                                            <button type="button" className="btn btn--sm" disabled={saving} onClick={() => setRejecting(null)}>
                                                                취소
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <div className="ap-actions">
                                                            <button
                                                                type="button"
                                                                className="btn btn--sm btn--dark"
                                                                disabled={saving}
                                                                onClick={() => save(r, { status: 'APPROVED' })}
                                                            >
                                                                승인
                                                            </button>
                                                            <button type="button" className="btn btn--sm" disabled={saving} onClick={() => startReject(r)}>
                                                                반려
                                                            </button>
                                                        </div>
                                                    )}
                                                </td>
                                            ) : (
                                                <td className="mono mm-date">{formatDate(r.processedAt)}</td>
                                            )}
                                            {tab === 'REJECTED' && <td className="ap-reason-text">{r.rejectReason}</td>}
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    )}
                </Card>
            </div>
        </>
    )
}

export default ApprovalPage
