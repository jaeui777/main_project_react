import PageHeader from '../components/common/PageHeader.jsx'
import EventManagementCard from '../components/event/EventManagementCard.jsx'

function SettingsPage() {
  return (
    <>
      <PageHeader title="이벤트 관리" subtitle="쿠폰 이벤트 운영과 발급 현황을 관리합니다." />
      <div className="page-body">
        <EventManagementCard />
      </div>
    </>
  )
}

export default SettingsPage
