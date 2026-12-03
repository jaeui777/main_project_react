import { useNavigate } from 'react-router-dom'
import PageHeader from '../components/common/PageHeader.jsx'
import Card from '../components/common/Card.jsx'
import { useToast } from '../components/common/toastContext.js'
import { ALL_SPACES, EXCLUSIVE_MISUSE, getSpace, summarize } from '../data/parkingData.js'
import { EXCLUSIVE_GROUPS, VIP_FULL_RATE, VIP_SUGGESTION, VIP_USAGE_PATTERN } from '../data/zoneData.js'
import { AUTO_REQUEST_MINUTES } from '../data/violationData.js'
import './ZonePage.css'

const GROUPS = EXCLUSIVE_GROUPS.map((group) => {
  const spaces = ALL_SPACES.filter((space) => space.type === group.type)
  return { ...group, spaces, ...summarize(spaces) }
})

function ZonePage() {
  const showToast = useToast()

  return (
    <>
      <PageHeader title="등급 전용 구역 관리" subtitle="번호판 인식으로 등급 자동 확인 · 무단 이용 자동 감지">
        <button
          type="button"
          className="btn btn--dark"
          onClick={() => showToast('구역 비율 조정은 백엔드 연동 후 제공됩니다.')}
        >
          구역 비율 조정
        </button>
      </PageHeader>

      <div className="page-body zone">
        {GROUPS.map((group) => (
          <ZoneCard key={group.key} group={group} />
        ))}

        <div className="zone-lower">
          <MisuseList />
          <VipPattern />
        </div>
      </div>
    </>
  )
}

function ZoneCard({ group }) {
  return (
    <Card className="zone-card">
      <div className="zone-card__head">
        <span className={`chip chip--${group.badgeTone}`}>{group.badge}</span>
        <span className="card__extra">{group.location}</span>
      </div>
      <div className="zone-card__value">
        <span className="serif">{group.occupied}</span> / {group.total}면 이용 중
      </div>
      <div className="zone-blocks">
        {group.spaces.map((space) => (
          <i
            key={space.id}
            className={`zone-block is-${space.status} tone-${group.tone}`}
            title={`${space.id} · ${space.status === 'free' ? '빈자리' : space.status === 'occupied' ? '이용 중' : '무단 이용'}`}
          />
        ))}
      </div>
      {group.violations > 0 ? (
        <p className="zone-card__alert">무단 이용 {group.violations}대 감지</p>
      ) : (
        <p className="zone-card__ok">무단 이용 없음</p>
      )}
    </Card>
  )
}

function MisuseList() {
  const navigate = useNavigate()

  return (
    <Card title="무단 이용 차량" extra={`입차 ${AUTO_REQUEST_MINUTES}분 경과 시 자동 알림`}>
      <ul className="zone-misuse">
        {EXCLUSIVE_MISUSE.map((item) => {
          const space = getSpace(item.spaceId)
          const [who, target] = space.misuse.label.split(' → ')
          return (
            <li key={item.spaceId} className="zone-misuse__row">
              <span className="zone-misuse__space mono">{item.spaceId}</span>
              <span className="plate">{item.plate}</span>
              <div className="zone-misuse__desc">
                <div>
                  {who} → <strong>{target}</strong>
                  {item.note && <span className="zone-misuse__note"> · {item.note}</span>}
                </div>
                <div className="zone-misuse__sub">
                  {item.enteredAt} 입차 · {space.camera}
                </div>
              </div>
              <span className={`chip ${item.status === '확인 중' ? 'chip--amber' : 'chip--red'}`}>{item.status}</span>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => navigate(`/occupancy?floor=${space.floorId}&space=${space.id}`)}
              >
                상세
              </button>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

function VipPattern() {
  const fullHours = VIP_USAGE_PATTERN.filter((item) => item.rate >= VIP_FULL_RATE).map((item) => item.hour)

  return (
    <Card title="오늘 VIP 구역 이용 패턴" className="zone-pattern">
      <div className="zone-chart">
        {VIP_USAGE_PATTERN.map((item) => {
          let variant = 'normal'
          if (item.now) variant = 'now'
          else if (item.rate >= VIP_FULL_RATE) variant = 'full'
          return (
            <div key={item.hour} className="zone-chart__col" title={`${item.hour}시 ${item.rate}%`}>
              <div className={`zone-chart__bar is-${variant}`} style={{ height: `${item.rate}%` }} />
            </div>
          )
        })}
      </div>
      <div className="zone-chart__labels">
        {VIP_USAGE_PATTERN.map((item) => (
          <span key={item.hour} className={item.now ? 'is-now' : ''}>
            {item.hour}시
          </span>
        ))}
      </div>
      <div className="legend zone-chart__legend">
        <span className="legend__item">
          <i className="legend__swatch" style={{ background: 'var(--ink)' }} />
          현재
        </span>
        <span className="legend__item">
          <i className="legend__swatch" style={{ background: 'var(--gold)' }} />
          만차({VIP_FULL_RATE}% 이상)
        </span>
        <span className="legend__item">
          <i className="legend__swatch" style={{ background: '#e6d9c3' }} />
          이용률
        </span>
      </div>
      {fullHours.length > 0 && (
        <p className="zone-suggest">
          <strong>
            {fullHours[0]}~{fullHours.at(-1)}시 VIP 구역 만차 예상.
          </strong>{' '}
          {VIP_SUGGESTION}
        </p>
      )}
    </Card>
  )
}

export default ZonePage
