// 페이지 제목은 보조 기술에 제공하고 조작 버튼이 있는 화면에만 도구 줄을 표시합니다.
function PageHeader({ title, subtitle, feedback, children }) {
  return (
    <>
      <header className="visually-hidden">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </header>
      {(children || feedback) && (
        <div className="page-toolbar">
          {feedback}
          {children && <div className="page-toolbar__actions">{children}</div>}
        </div>
      )}
    </>
  )
}

export default PageHeader
