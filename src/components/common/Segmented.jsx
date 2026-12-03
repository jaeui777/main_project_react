// 알약 모양 탭 (층 선택 B1~B4, 기간 선택 등)
// options: ['B1', 'B2'] 또는 [{ value: 'today', label: '오늘' }]
function Segmented({ options, value, onChange, label }) {
  return (
    <div className="seg" role="tablist" aria-label={label}>
      {options.map((option) => {
        const item = typeof option === 'string' ? { value: option, label: option } : option
        const active = item.value === value
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            className={`seg__item ${active ? 'is-active' : ''}`}
            onClick={() => onChange(item.value)}
          >
            {item.label}
          </button>
        )
      })}
    </div>
  )
}

export default Segmented
