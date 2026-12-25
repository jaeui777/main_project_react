import { useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import PushTestPanel from '../components/notification/PushTestPanel.jsx'
import WookBulkNoticePanel from '../components/notification/WookBulkNoticePanel.jsx'

const MODES = ['다중·전체 공지 발송', '단건 기기 테스트']

export default function SendNotificationPage() {
  const [mode, setMode] = useState(MODES[0])

  return (
    <>
      <PageHeader title="공지사항 보내기" subtitle="여러 회원 또는 전체 회원을 선택해 공지를 보내거나 단건 기기 알림을 테스트하세요.">
        <Segmented label="발송 방식" options={MODES} value={mode} onChange={setMode} />
      </PageHeader>
      <div className="page-body">
        {mode === MODES[0] ? <WookBulkNoticePanel /> : <PushTestPanel />}
      </div>
    </>
  )
}
