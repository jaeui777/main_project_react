/**
 * CHAGOK 브랜드 로고 (위치 핀 + 차량 + 적층 주차층 마크 및 워드마크).
 */
export function ChagokLogoMark({ size = 26, className = '' }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
    >
      {/* 위치 핀 */}
      <path
        d="M18 2C11.9 2 7 6.8 7 12.7c0 5.4 6.2 10.6 9.8 13.4a1.9 1.9 0 0 0 2.4 0C22.8 23.3 29 18.1 29 12.7 29 6.8 24.1 2 18 2Z"
        fill="#f05a28"
      />
      {/* 핀 내부 차량 실루엣 */}
      <path
        d="M13.5 9.2c.4-.9 1.1-1.4 2.1-1.4h4.8c1 0 1.7.5 2.1 1.4l.7 1.8h.4c.7 0 1.2.5 1.2 1.2v3.1c0 .5-.4.9-.9.9h-.8v.7c0 .5-.4.9-.9.9h-.8c-.5 0-.9-.4-.9-.9v-.7h-4.2v.7c0 .5-.4.9-.9.9h-.8c-.5 0-.9-.4-.9-.9v-.7h-.8c-.5 0-.9-.4-.9-.9v-3.1c0-.7.5-1.2 1.2-1.2h.4l.7-1.8Z"
        fill="#ffffff"
      />
      <path d="M14.4 9.5h7.2l.5 1.6h-8.2l.5-1.6Z" fill="#f05a28" />
      <circle cx="14.1" cy="13.4" r="1" fill="#f05a28" />
      <circle cx="21.9" cy="13.4" r="1" fill="#f05a28" />
      <rect x="15.8" y="13.1" width="4.4" height="0.9" rx="0.45" fill="#f05a28" />
      {/* 하단 적층 주차층 바 */}
      <rect x="9" y="27.2" width="18" height="2" rx="1" fill="#f05a28" />
      <rect x="8" y="29.9" width="20" height="2" rx="1" fill="#122645" />
      <rect x="7" y="32.6" width="22" height="2" rx="1" fill="#2c6ab8" />
    </svg>
  )
}

function ChagokLogo({ markSize = 28, labelClassName = '' }) {
  return (
    <>
      <ChagokLogoMark size={markSize} className="chagok-logo__mark" />
      <span className={labelClassName ? `chagok-logo__text ${labelClassName}` : 'chagok-logo__text'}>
        CHAGOK
      </span>
    </>
  )
}

export default ChagokLogo
