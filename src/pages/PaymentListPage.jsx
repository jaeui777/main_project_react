import { useEffect, useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Card from '../components/common/Card.jsx'
import { getPayments } from '../api/paymentApi.js'
import { errorMessage } from '../api/client.js'
import './MemberManagePage.css' // 표 스타일(mm-table) 같이 사용
import './PaymentListPage.css'

// 결제 상태 → 화면 표시
const STATUS = {
    DONE: { label: '결제 완료', className: 'chip--green' },
    READY: { label: '결제 대기', className: 'chip--outline' },
    PROCESSING: { label: '승인 중', className: 'chip--amber' },
    FAILED: { label: '실패·취소', className: 'chip--red' },
    CANCELED: { label: '환불', className: 'chip--dark' },
}

// 오늘 날짜 'YYYY-MM-DD' (한국 시간)
function today() {
    const now = new Date()
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    return local.toISOString().slice(0, 10)
}

// '2026-12-15T16:39:12.123' → '16:39'
const hhmm = (value) => (value ? value.slice(11, 16) : '-')

// 관리자: 앱 사전 정산 결제 내역과 하루 매출
function PaymentListPage() {
    const [date, setDate] = useState(today())
    const [payments, setPayments] = useState(null) // null: 불러오는 중
    const [error, setError] = useState('')

    useEffect(() => {
        let ignore = false
        getPayments(date)
            .then((data) => {
                if (!ignore) setPayments(data)
            })
            .catch((err) => {
                if (!ignore) setError(errorMessage(err))
            })
        return () => {
            ignore = true
        }
    }, [date])

    // 날짜를 바꾸면 목록을 비우고 다시 불러오기
    function changeDate(value) {
        if (!value || value === date) return
        setPayments(null)
        setError('')
        setDate(value)
    }

    const list = payments ?? []
    const done = list.filter((p) => p.status === 'DONE')
    const sales = done.reduce((sum, p) => sum + p.amount, 0)

    return (
        <>
            <PageHeader title="결제 내역" subtitle="회원 앱 사전 정산 결제와 하루 매출">
                <input
                    className="input pl-date"
                    type="date"
                    value={date}
                    max={today()}
                    onChange={(e) => changeDate(e.target.value)}
                    aria-label="조회 날짜"
                />
            </PageHeader>

            <div className="page-body">
                <div className="pl-summary">
                    <Card title="결제 완료">
                        <div className="pl-summary__value">{done.length}건</div>
                    </Card>
                    <Card title="매출 합계">
                        <div className="pl-summary__value">{sales.toLocaleString()}원</div>
                    </Card>
                    <Card title="실패·대기">
                        <div className="pl-summary__value">{list.length - done.length}건</div>
                    </Card>
                </div>

                <Card className="mm-card" title={`${date} 결제 ${list.length}건`}>
                    {error ? (
                        <p className="empty mm-error">{error}</p>
                    ) : payments === null ? (
                        <p className="empty">불러오는 중…</p>
                    ) : list.length === 0 ? (
                        <p className="empty">이 날짜의 결제가 없습니다.</p>
                    ) : (
                        <table className="mm-table">
                            <thead>
                                <tr>
                                    <th>시각</th>
                                    <th>번호판</th>
                                    <th>금액</th>
                                    <th>상태</th>
                                    <th>주문번호</th>
                                    <th>비고</th>
                                </tr>
                            </thead>
                            <tbody>
                                {list.map((p) => {
                                    const st = STATUS[p.status] ?? STATUS.READY
                                    return (
                                        <tr key={p.paymentId}>
                                            <td className="mono mm-date">{hhmm(p.approvedAt ?? p.createdAt)}</td>
                                            <td>
                                                <span className="plate">{p.plateNumber}</span>
                                            </td>
                                            <td className="mono">{p.amount.toLocaleString()}원</td>
                                            <td>
                                                <span className={`chip ${st.className}`}>{st.label}</span>
                                            </td>
                                            <td className="mono pl-order">{p.orderId}</td>
                                            <td className="pl-note">{p.memberCouponId ? `무료주차쿠폰 · ${(p.discountAmount ?? 0).toLocaleString()}원 할인` : p.failReason || '-'}</td>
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

export default PaymentListPage
