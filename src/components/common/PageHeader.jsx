import LiveClock from './LiveClock.jsx'
import NotificationBell from '../notification/NotificationBell.jsx'

// 각 화면 상단 제목 영역. children 에 층 탭·버튼 등을 넣으면 오른쪽에 표시됩니다.
function PageHeader({ title, subtitle, children }) {
  return (
    <header className="page-header">
      <div>
        <h1 className="page-header__title">{title}</h1>
        {subtitle && <p className="page-header__sub">{subtitle}</p>}
      </div>
      <div className="page-header__actions">
        {children}
        <NotificationBell />
        <LiveClock />
      </div>
    </header>
  )
}

export default PageHeader
