import PageHeader from '../components/common/PageHeader.jsx'
import Card from '../components/common/Card.jsx'

// 아직 시안이 없는 메뉴(차량 등록 승인, 통계 리포트, 설정)용 임시 화면
function ComingSoonPage({ title }) {
  return (
    <>
      <PageHeader title={title} subtitle="화면 준비 중" />
      <div className="page-body">
        <Card>
          <p className="empty">{title} 화면은 아직 준비 중입니다.</p>
        </Card>
      </div>
    </>
  )
}

export default ComingSoonPage
