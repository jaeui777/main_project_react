import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import { useToast } from '../components/common/toastContext.js'
import { AUTO_GUIDE, FLOOR_IDS, ZONES, getCameras, getFloor, summarize } from '../data/parkingData.js'
import './OccupancyPage.css'

const LEGEND = [
  { label: '빈자리', color: 'var(--green)' },
  { label: 'VIP 빈자리', color: 'var(--gold)' },
  { label: '장애인 빈자리', color: 'var(--blue)' },
  { label: '주차 중', color: 'var(--beige)' },
  { label: '무단 · 위반', color: 'var(--red)' },
]

const SHORT_TYPE = { 'VIP 전용': 'VIP', '장애인 전용': '장애인', 'EV 충전': 'EV' }

// 주차면 상태 → 칸 색상 클래스
function cellClass(space) {
  if (space.status === 'violation') return 'is-violation'
  if (space.status === 'occupied') return 'is-occupied'
  if (space.type === 'VIP 전용') return 'is-vip'
  if (space.type === '장애인 전용') return 'is-disabled'
  return 'is-free'
}

function statusText(space) {
  if (space.status === 'violation') return '무단 · 위반'
  if (space.status === 'occupied') return '주차 중'
  return '빈자리'
}

function OccupancyPage() {
  // 선택한 층 · 주차면은 주소(?floor=B2&space=B2-A11)에 저장합니다.
  // 그래서 전용 구역 관리 화면의 "상세" 버튼으로 바로 이 화면을 열 수 있습니다.
  const [params, setParams] = useSearchParams()
  const spaceParam = params.get('space')
  const floorParam = params.get('floor')
  const floorId = [floorParam, spaceParam?.slice(0, 2)].find((id) => FLOOR_IDS.includes(id)) ?? 'B2'
  const floor = getFloor(floorId)
  const selected =
    floor.spaces.find((space) => space.id === spaceParam) ??
    floor.spaces.find((space) => space.status === 'violation') ??
    null

  const summary = summarize(floor.spaces)
  const cameraCount = getCameras(floorId).length

  return (
    <>
      <PageHeader title="실시간 점유 현황" subtitle="CNN 판별 결과 · 평균 판정 지연 1.8초">
        <Segmented label="층 선택" options={FLOOR_IDS} value={floorId} onChange={(id) => setParams({ floor: id })} />
      </PageHeader>

      <div className="page-body occ">
        <Card className="occ-map">
          <div className="occ-map__head">
            <div>
              <h2 className="occ-map__title">{floor.name}</h2>
              <p className="occ-map__sub">
                {summary.total}면 · 주차 {summary.occupied} · 빈자리 {summary.free} · 카메라 {cameraCount}대 · {floor.note}
              </p>
            </div>
            <div className="legend">
              {LEGEND.map((item) => (
                <span key={item.label} className="legend__item">
                  <i className="legend__swatch" style={{ background: item.color }} />
                  {item.label}
                </span>
              ))}
            </div>
          </div>

          <div className="occ-zones">
            {ZONES.map((zone) => (
              <ZoneMap
                key={zone}
                zone={zone}
                spaces={floor.spaces.filter((space) => space.zone === zone)}
                selectedId={selected?.id}
                onSelect={(space) => setParams({ floor: floorId, space: space.id })}
              />
            ))}
          </div>
        </Card>

        <div className="occ-side">
          <ZoneSummary spaces={floor.spaces} />
          <AutoGuide />
          <SelectedSpace space={selected} />
        </div>
      </div>
    </>
  )
}

function ZoneMap({ zone, spaces, selectedId, onSelect }) {
  const rows = [spaces.filter((space) => space.row === 1), spaces.filter((space) => space.row === 2)]
  return (
    <div className="occ-zone">
      <div className="occ-zone__label">ZONE {zone}</div>
      {rows.map((row, index) => (
        <div key={index}>
          {index === 1 && <div className="occ-zone__aisle" />}
          <div className="occ-zone__row">
            {row.map((space) => (
              <button
                key={space.id}
                type="button"
                className={`occ-cell ${cellClass(space)} ${space.id === selectedId ? 'is-selected' : ''}`}
                title={`${space.id} · ${space.type} · ${statusText(space)}`}
                aria-label={`${space.id} ${statusText(space)}`}
                onClick={() => onSelect(space)}
              >
                {space.type === 'EV 충전' && <span className="occ-cell__tag">EV</span>}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

function ZoneSummary({ spaces }) {
  return (
    <Card title="구역별 현황" extra="잔여 면수">
      <ul className="occ-zone-list">
        {ZONES.map((zone) => {
          const zoneSpaces = spaces.filter((space) => space.zone === zone)
          const stat = summarize(zoneSpaces)
          const specials = [...new Set(zoneSpaces.map((space) => SHORT_TYPE[space.type]).filter(Boolean))]
          return (
            <li key={zone} className="occ-zone-list__row">
              <span className="occ-zone-list__letter">{zone}</span>
              <div className="occ-zone-list__body">
                <div className="occ-zone-list__top">
                  <span>{specials.length ? `일반 · ${specials.join(' · ')} 포함` : '일반'}</span>
                  <strong>{stat.free}면</strong>
                </div>
                <div className="bar bar--thin">
                  <div className="bar__fill" style={{ width: `${stat.rate}%` }} />
                </div>
              </div>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

function AutoGuide() {
  const showToast = useToast()
  const [first, setFirst] = useState(AUTO_GUIDE.priorities[0])
  const source = summarize(getFloor(AUTO_GUIDE.sourceFloor).spaces)

  return (
    <Card title="자동 분산 안내" extra={AUTO_GUIDE.active && <span className="chip chip--green">작동 중</span>}>
      <p className="occ-guide__text">
        {AUTO_GUIDE.sourceFloor} 점유율 <strong>{source.rate}%</strong> → 전광판 · 앱 안내를 주변 구역으로 자동 분산하고
        있습니다.
      </p>
      <div className="occ-guide__list">
        {AUTO_GUIDE.priorities.map((target, index) => (
          <button
            key={target}
            type="button"
            className={`occ-guide__item ${target === first ? 'is-active' : ''}`}
            onClick={() => {
              setFirst(target)
              showToast(`${target} 구역을 우선 안내합니다.`)
            }}
          >
            {index + 1}순위 {target}
          </button>
        ))}
      </div>
    </Card>
  )
}

function SelectedSpace({ space }) {
  const showToast = useToast()

  if (!space) {
    return (
      <Card title="선택 주차면">
        <p className="empty">지도에서 주차면을 선택하세요.</p>
      </Card>
    )
  }

  const chipClass =
    space.status === 'violation' ? 'chip--red' : space.status === 'occupied' ? '' : 'chip--green'

  return (
    <Card title="선택 주차면">
      <div className="occ-selected__head">
        <span className="occ-selected__id mono">{space.id}</span>
        <span className={`chip ${chipClass}`}>{space.misuse ? '전용 구역 무단' : statusText(space)}</span>
      </div>

      <div className="kv">
        {space.vehicle && (
          <>
            <div className="kv__row">
              <span className="kv__key">차량</span>
              <span className="plate">{space.vehicle.plate}</span>
            </div>
            <div className="kv__row">
              <span className="kv__key">회원 등급</span>
              <span className="kv__value">{space.vehicle.grade}</span>
            </div>
            <div className="kv__row">
              <span className="kv__key">입차</span>
              <span className="kv__value">
                {space.vehicle.enteredAt} · {space.vehicle.elapsedMin}분 경과
              </span>
            </div>
          </>
        )}
        {space.misuse && (
          <div className="kv__row">
            <span className="kv__key">위반 내용</span>
            <span className="kv__value occ-selected__alert">{space.misuse.label}</span>
          </div>
        )}
        <div className="kv__row">
          <span className="kv__key">유형</span>
          <span className="kv__value">
            {space.type} · {space.allowedGrade}
          </span>
        </div>
        <div className="kv__row">
          <span className="kv__key">판별 신뢰도</span>
          <span className="kv__value mono">
            {space.confidence.toFixed(2)} · {space.camera}
          </span>
        </div>
      </div>

      {space.status === 'violation' && (
        <button
          type="button"
          className="btn btn--dark btn--block occ-selected__action"
          onClick={() => showToast(`${space.vehicle.plate} 차량에 이동 요청 알림을 발송했습니다.`)}
        >
          이동 요청 알림 발송
        </button>
      )}
    </Card>
  )
}

export default OccupancyPage
