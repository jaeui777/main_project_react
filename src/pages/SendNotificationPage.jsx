import PageHeader from '../components/common/PageHeader.jsx'
import PushTestPanel from '../components/notification/PushTestPanel.jsx'

export default function SendNotificationPage() {
  return (
    <>
      <PageHeader title="공지사항 보내기" subtitle="알림 수신에 동의한 회원 앱의 기기를 선택해 메시지를 보내세요." />
      <div className="page-body">
        <PushTestPanel />
      </div>
    </>
  )
}
