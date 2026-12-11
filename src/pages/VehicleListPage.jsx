import { useEffect, useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Card from '../components/common/Card.jsx'
import { getRegisters } from '../api/registerApi.js'
import { errorMessage } from '../api/client.js'
import './MemberManagePage.css' // 표 스타일(mm-table) 같이 사용
import './VehicleListPage.css'

const TYPE_LABEL = { NORMAL: '일반', EV: '전기차' }

// '2026-12-08T16:39:12.123' → '2026-12-08 16:39'
function formatDate(value) {
    return value ? value.slice(0, 16).replace('T', ' ') : '-'
}

// 회원이 앱에서 등록한 차량 목록 (DB register 테이블, 승인·반려 없이 보기만)
function VehicleListPage() {
    const [registers, setRegisters] = useState(null) // null: 불러오는 중
    const [error, setError] = useState('')
    const [query, setQuery] = useState('')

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

    // 최근 등록 순 + 검색어(번호판·회원 이름·아이디)로 거르기
    const keyword = query.trim().toLowerCase()
    const visible = (registers ?? [])
        .filter((r) => !keyword || [r.plateNumber, r.memberName, r.loginId].some((v) => v?.toLowerCase().includes(keyword)))
        .sort((a, b) => (b.registeredAt ?? '').localeCompare(a.registeredAt ?? ''))

    return (
        <>
            <PageHeader title="등록 차량 목록" subtitle="회원이 앱에서 등록한 차량" />

            <div className="page-body">
                <Card
                    className="mm-card"
                    title={`등록 차량 ${registers ? registers.length : 0}대`}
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
                        <p className="empty">{keyword ? '검색 결과가 없습니다.' : '등록된 차량이 없습니다.'}</p>
                    ) : (
                        <table className="mm-table">
                            <thead>
                                <tr>
                                    <th>등록일</th>
                                    <th>번호판</th>
                                    <th>차종</th>
                                    <th>크기</th>
                                    <th>회원</th>
                                    <th>전화번호</th>
                                </tr>
                            </thead>
                            <tbody>
                                {visible.map((r) => (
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
                                            <span className="vl-sub">{r.loginId}</span>
                                        </td>
                                        <td className="mono">{r.phone || '-'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </Card>
            </div>
        </>
    )
}

export default VehicleListPage
