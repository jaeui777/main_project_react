import { useEffect, useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import { useToast } from '../components/common/toastContext.js'
import { getMembers, changeMemberStatus } from '../api/memberApi.js'
import { errorMessage } from '../api/client.js'
import './MemberManagePage.css'

// 서버 enum 값 → 화면 표시
const GRADE_LABEL = { NORMAL: '일반', VIP: 'VIP' }
const STATUS_LABEL = { ACTIVE: '활성', DORMANT: '휴면', WITHDRAWN: '탈퇴' }

// 관리자가 고를 수 있는 상태 (탈퇴는 본인만 가능, 되돌릴 수 없으므로 제외)
const EDITABLE_STATUS = ['ACTIVE', 'DORMANT']

// '2026-12-08T16:39:12.123' → '2026-12-08 16:39'
function formatDate(value) {
    return value ? value.slice(0, 16).replace('T', ' ') : '-'
}

function MemberManagePage() {
    const showToast = useToast()
    const [members, setMembers] = useState(null) // null: 불러오는 중
    const [error, setError] = useState('')
    const [statusTab, setStatusTab] = useState('ALL')
    const [query, setQuery] = useState('')
    const [savingId, setSavingId] = useState(null)

    // 처음 들어왔을 때 회원 목록 불러오기
    useEffect(() => {
        let ignore = false
        getMembers()
            .then((data) => {
                if (!ignore) setMembers(data)
            })
            .catch((err) => {
                if (!ignore) setError(errorMessage(err))
            })
        return () => {
            ignore = true
        }
    }, [])

    const list = members ?? []

    // 상태 탭 (개수 함께 표시)
    const tabs = [
        { value: 'ALL', label: `전체 ${list.length}` },
        ...Object.keys(STATUS_LABEL).map((status) => ({
            value: status,
            label: `${STATUS_LABEL[status]} ${list.filter((m) => m.status === status).length}`,
        })),
    ]

    // 상태 탭 + 검색어(아이디·이름·전화번호)로 거르기
    const keyword = query.trim().toLowerCase()
    const visible = list.filter((m) => {
        if (statusTab !== 'ALL' && m.status !== statusTab) return false
        if (!keyword) return true
        return [m.loginId, m.name, m.phone].some((value) => value?.toLowerCase().includes(keyword))
    })

    // 등급 또는 상태를 바꾸면 바로 서버에 저장
    async function handleChange(member, field, value) {
        if (member[field] === value) return
        setSavingId(member.memberId)
        try {
            const updated = await changeMemberStatus(member.memberId, { [field]: value })
            setMembers((prev) => prev.map((m) => (m.memberId === updated.memberId ? updated : m)))
            showToast(`${updated.name} 회원의 ${field === 'grade' ? '등급을' : '상태를'} 변경했습니다.`)
        } catch (err) {
            showToast(errorMessage(err))
        } finally {
            setSavingId(null)
        }
    }

    return (
        <>
            <PageHeader title="회원 관리" subtitle="임시 페이지 · 회원 조회와 등급·상태 변경">
                <Segmented label="회원 상태" options={tabs} value={statusTab} onChange={setStatusTab} />
            </PageHeader>

            <div className="page-body">
                <Card
                    className="mm-card"
                    title="회원 목록"
                    extra={
                        <input
                            className="input mm-search"
                            type="search"
                            placeholder="아이디 · 이름 · 전화번호 검색"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                        />
                    }
                >
                    {error ? (
                        <p className="empty mm-error">{error}</p>
                    ) : members === null ? (
                        <p className="empty">불러오는 중…</p>
                    ) : visible.length === 0 ? (
                        <p className="empty">조건에 맞는 회원이 없습니다.</p>
                    ) : (
                        <table className="mm-table">
                            <thead>
                                <tr>
                                    <th>번호</th>
                                    <th>아이디</th>
                                    <th>이름</th>
                                    <th>전화번호</th>
                                    <th>등급</th>
                                    <th>상태</th>
                                    <th>최근 수정</th>
                                </tr>
                            </thead>
                            <tbody>
                                {visible.map((m) => {
                                    const withdrawn = m.status === 'WITHDRAWN'
                                    const saving = savingId === m.memberId
                                    return (
                                        <tr key={m.memberId} className={withdrawn ? 'is-withdrawn' : ''}>
                                            <td className="mono">{m.memberId}</td>
                                            <td className="mono">{m.loginId}</td>
                                            <td>{m.name}</td>
                                            <td className="mono">{m.phone || '-'}</td>
                                            <td>
                                                <select
                                                    className="select mm-select"
                                                    value={m.grade}
                                                    disabled={withdrawn || saving}
                                                    onChange={(e) => handleChange(m, 'grade', e.target.value)}
                                                >
                                                    {Object.entries(GRADE_LABEL).map(([value, label]) => (
                                                        <option key={value} value={value}>
                                                            {label}
                                                        </option>
                                                    ))}
                                                </select>
                                            </td>
                                            <td>
                                                {withdrawn ? (
                                                    <span className="chip chip--red">탈퇴</span>
                                                ) : (
                                                    <select
                                                        className="select mm-select"
                                                        value={m.status}
                                                        disabled={saving}
                                                        onChange={(e) => handleChange(m, 'status', e.target.value)}
                                                    >
                                                        {EDITABLE_STATUS.map((value) => (
                                                            <option key={value} value={value}>
                                                                {STATUS_LABEL[value]}
                                                            </option>
                                                        ))}
                                                    </select>
                                                )}
                                            </td>
                                            <td className="mono mm-date">{formatDate(m.updatedAt)}</td>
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

export default MemberManagePage