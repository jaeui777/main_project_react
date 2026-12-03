// 흰색 카드. title 은 왼쪽 위, extra 는 오른쪽 위에 표시됩니다.
function Card({ title, extra, className = '', children }) {
  return (
    <section className={`card ${className}`}>
      {(title || extra) && (
        <div className="card__head">
          {title && <h2 className="card__title">{title}</h2>}
          {extra && <div className="card__extra">{extra}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

export default Card
