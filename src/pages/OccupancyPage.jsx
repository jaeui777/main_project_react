import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { errorMessage } from '../api/client.js'
import { getParkingSeats, getParkingZones, PARKING_OCCUPANCY_CHANGED } from '../api/wookParkingApi.js'
import Card from '../components/common/Card.jsx'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import { savedSeatId } from '../data/wookSeatNumbers.js'
import useOccupancyFloors from '../hooks/useOccupancyFloors.js'
import { floorOccupancyPath, resolveOccupancyFloor } from '../utils/occupancyNavigation.js'
import './OccupancyPage.css'

const REFRESH_INTERVAL = 10_000
const LABEL_ORDER = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

const SEAT_TYPES = {
  NORMAL: { label: '일반', color: 'free' },
  EV: { label: '전기차 전용', tag: 'EV', color: 'ev' },
  DISABLED: { label: '장애인 전용', tag: '장애인', color: 'disabled' },
  VIP: { label: 'VIP 전용', tag: 'VIP', color: 'vip' },
}

const SEAT_STATES = {
  EMPTY: '빈자리',
  OCCUPIED: '주차 중',
  UNKNOWN: '점유 미확인',
  INACTIVE: '사용 금지',
}

const LEGEND = [
  { label: '일반 사용 가능', color: 'free' },
  { label: '전기차 전용', color: 'ev' },
  { label: '장애인 전용', color: 'disabled' },
  { label: 'VIP 전용', color: 'vip' },
  { label: SEAT_STATES.OCCUPIED, color: 'occupied' },
  { label: SEAT_STATES.UNKNOWN, color: 'unknown' },
  { label: SEAT_STATES.INACTIVE, color: 'inactive' },
]

function OccupancyPage() {
  const navigate = useNavigate()
  const { floorId } = useParams()
  const [params, setParams] = useSearchParams()
  const { branch, floors, error: loadError, reload } = useOccupancyFloors()
  const floorName = params.get('floor')
  const legacySpace = params.get('space')
  const seatId = params.get('seat')

  const floor = resolveOccupancyFloor(floors, { floorId, floorName, legacySpace })

  return (
    <>
      <PageHeader title="실시간 점유 현황" subtitle={branch ? `${branch.name}${floor ? ` · ${floor.floorName}` : ''}` : undefined}>
        <div className="occ-floor-controls">
        {floor && (
          <Segmented
            label="층 선택"
            options={floors.map((item) => item.floorName)}
            value={floor.floorName}
            onChange={(name) => {
              const next = floors.find((item) => item.floorName === name)
              if (next) navigate(floorOccupancyPath(next.floorId))
            }}
          />
        )}
        </div>
      </PageHeader>
      {floor ? (
        <FloorOccupancy
          key={floor.floorId}
          floor={floor}
          requestedSeatId={seatId}
          legacySpace={legacySpace}
          onSelect={(seat) => setParams(floorId
            ? { seat: String(seat.seatId) }
            : { floor: floor.floorName, seat: String(seat.seatId) })}
        />
      ) : (
        <div className="page-body">
          <Card>
            <Link to="/occupancy" className="btn btn--sm occ-back-link"><span aria-hidden="true">←</span> 전체 층 보기</Link>
            {loadError ? (
              <LoadError
                message={`층 목록을 불러오지 못했습니다. ${loadError}`}
                onRetry={reload}
              />
            ) : (
              <p className="empty" role="status">{floors
                ? floors.length ? '해당 층을 이 지점에서 찾을 수 없습니다. 전체 층 보기에서 다시 선택하세요.' : '등록된 층이 없습니다.'
                : '층 목록을 불러오는 중…'}</p>
            )}
          </Card>
        </div>
      )}
    </>
  )
}

function FloorOccupancy({ floor, requestedSeatId, legacySpace, onSelect }) {
  const [request, setRequest] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const floorId = floor.floorId

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const handleOccupancyChanged = () => setAttempt((previous) => previous + 1)
    window.addEventListener(PARKING_OCCUPANCY_CHANGED, handleOccupancyChanged)
    return () => window.removeEventListener(PARKING_OCCUPANCY_CHANGED, handleOccupancyChanged)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer

    async function refresh() {
      try {
        const zones = await getParkingZones(floorId, signal)
        const withSeats = await Promise.all(zones.map(async (zone) => ({
          ...zone,
          seats: await getParkingSeats(zone.zoneId, signal),
        })))
        if (!signal.aborted) {
          setRequest({ zones: withSeats.sort((left, right) => LABEL_ORDER.compare(left.zoneName, right.zoneName)) })
        }
      } catch (error) {
        if (!signal.aborted) setRequest((previous) => ({ ...previous, error: errorMessage(error) }))
      } finally {
        if (!signal.aborted) timer = window.setTimeout(refresh, REFRESH_INTERVAL)
      }
    }

    refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [floorId, attempt])

  const zones = request?.zones?.map((zone) => ({
    ...zone,
    seats: zone.seats.map((seat) => ({
      ...seat,
      zoneName: zone.zoneName,
      status: floor.active && zone.active && seat.active
        ? seat.occupancyStatus ?? 'UNKNOWN'
        : 'INACTIVE',
    })),
  }))
  const seats = zones?.flatMap((zone) => zone.seats) ?? []
  const selected = findSelectedSeat(seats, floor.floorName, requestedSeatId, legacySpace)
  const freeCount = seats.filter((seat) => seat.status === 'EMPTY').length
  const occupiedCount = seats.filter((seat) => seat.status === 'OCCUPIED').length
  const unknownCount = seats.filter((seat) => seat.status === 'UNKNOWN').length
  const floorNotes = [
    floor.floorType === 'VIP_ONLY' && 'VIP 전용층',
    !floor.active && '사용 금지',
    floor.description,
  ].filter(Boolean)

  return (
    <div className="page-body occ">
      <Card className="occ-map">
        <div className="occ-map__head">
          <div>
            <Link to="/occupancy" className="btn btn--sm occ-back-link"><span aria-hidden="true">←</span> 전체 층 보기</Link>
            <h2 className="occ-map__title">{floor.floorName}</h2>
            {floorNotes.length > 0 && <p className="occ-map__sub">{floorNotes.join(' · ')}</p>}
            {zones && (
              <p className="occ-map__sub">
                {seats.length}면 · 주차 중 {occupiedCount} · 빈자리 {freeCount} · 점유 미확인 {unknownCount}
              </p>
            )}
          </div>
          <div className="legend">
            {LEGEND.map(({ label, color }) => (
              <span key={color} className="legend__item">
                <i
                  className={`legend__swatch ${color === 'unknown' ? 'occ-legend__unknown' : ''}`}
                  style={{ backgroundColor: `var(--occ-${color})` }}
                />
                {label}
              </span>
            ))}
          </div>
        </div>
        {request?.error && (
          <LoadError
            message={`구역 및 주차면을 불러오지 못했습니다. ${request.error}`}
            onRetry={() => {
              setRequest((previous) => previous.zones ? { zones: previous.zones } : null)
              setAttempt((previous) => previous + 1)
            }}
          />
        )}
        {zones?.length > 0 ? (
          <div className="occ-zones">
            {zones.map((zone) => (
              <ZoneMap
                key={zone.zoneId}
                zone={zone}
                selectedId={selected?.seatId}
                onSelect={onSelect}
              />
            ))}
          </div>
        ) : !request?.error && (
          <p className="empty" role="status">{zones ? '이 층에 등록된 구역이 없습니다.' : '구역과 주차면을 불러오는 중…'}</p>
        )}
      </Card>

      {zones?.length > 0 && (
        <div className="occ-side">
          <ZoneSummary zones={zones} />
          <SelectedSpace
            seat={selected}
            floorName={floor.floorName}
            missingSelection={Boolean(requestedSeatId || legacySpace)}
          />
        </div>
      )}
    </div>
  )
}

function findSelectedSeat(seats, floorName, requestedSeatId, legacySpace) {
  if (requestedSeatId) return seats.find((seat) => String(seat.seatId) === requestedSeatId)

  const prefix = `${floorName}-`
  if (!legacySpace?.startsWith(prefix)) return undefined
  const label = legacySpace.slice(prefix.length)
  return seats.find((seat) => {
    if (seat.seatNo === label) return true
    const number = savedSeatId(label, seat.zoneName)
    return number != null && number === savedSeatId(seat.seatNo, seat.zoneName)
  })
}

function ZoneMap({ zone, selectedId, onSelect }) {
  const nearRow = []
  const farRow = []
  const sortedSeats = [...zone.seats].sort((left, right) => LABEL_ORDER.compare(left.seatNo, right.seatNo))

  // 사진 등록에서 부여하는 주차면 번호 11~20은 통로 건너편에 그립니다.
  for (const seat of sortedSeats) {
    const number = Number(savedSeatId(seat.seatNo, zone.zoneName))
    const row = number >= 11 && number <= 20 ? farRow : nearRow
    row.push(seat)
  }

  const rows = [nearRow, farRow].filter((row) => row.length > 0)
  return (
    <section className="occ-zone" aria-label={`${zone.zoneName} 구역`}>
      <h3 className="occ-zone__label">ZONE {zone.zoneName}{!zone.active && ' · 사용 금지'}</h3>
      {rows.length === 0 && <p className="occ-zone__empty">등록된 주차면이 없습니다.</p>}
      {rows.map((row, index) => (
        <div key={index}>
          {index > 0 && <div className="occ-zone__aisle" aria-hidden="true" />}
          <div className="occ-zone__row">
            {row.map((seat) => {
              const type = SEAT_TYPES[seat.seatType] ?? SEAT_TYPES.NORMAL
              const state = SEAT_STATES[seat.status]
              const selected = seat.seatId === selectedId
              const color = seat.status === 'OCCUPIED' || seat.status === 'INACTIVE' ? seat.status.toLowerCase() : type.color
              return (
                <button
                  key={seat.seatId}
                  type="button"
                  className={`occ-cell is-${color} ${seat.status === 'UNKNOWN' ? 'is-unknown' : ''} ${selected ? 'is-selected' : ''}`}
                  title={`${seat.seatNo} · ${type.label} · ${state}`}
                  aria-label={`${seat.seatNo} ${type.label} ${state}`}
                  aria-pressed={selected}
                  onClick={() => onSelect(seat)}
                >
                  <span className="occ-cell__number">{seat.seatNo}</span>
                  {type.tag && <span className="occ-cell__tag">{type.tag}</span>}
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </section>
  )
}

function ZoneSummary({ zones }) {
  return (
    <Card title="구역별 현황" extra="빈자리">
      <ul className="occ-zone-list">
        {zones.map((zone) => {
          const free = zone.seats.filter((seat) => seat.status === 'EMPTY').length
          const rate = zone.seats.length ? (free / zone.seats.length) * 100 : 0
          const types = [...new Set(zone.seats.map((seat) => (SEAT_TYPES[seat.seatType] ?? SEAT_TYPES.NORMAL).label))]
          return (
            <li key={zone.zoneId} className="occ-zone-list__row">
              <span className="occ-zone-list__letter">{zone.zoneName}</span>
              <div className="occ-zone-list__body">
                <div className="occ-zone-list__top">
                  <span>{types.join(' · ')}</span>
                  <strong>{free} / {zone.seats.length}면</strong>
                </div>
                <div className="bar bar--thin">
                  <div className="bar__fill" style={{ width: `${rate}%` }} />
                </div>
              </div>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

function SelectedSpace({ seat, floorName, missingSelection }) {
  return (
    <Card title="선택 주차면">
      {seat ? (
        <>
          <div className="occ-selected__head">
            <span className="occ-selected__id mono">{floorName} · {seat.seatNo}</span>
            <span className={`chip ${seat.status === 'EMPTY' ? 'chip--green' : ''}`}>{SEAT_STATES[seat.status]}</span>
          </div>
          <dl className="kv">
            <div className="kv__row"><dt className="kv__key">구역</dt><dd className="kv__value">{seat.zoneName}</dd></div>
            <div className="kv__row"><dt className="kv__key">유형</dt><dd className="kv__value">{SEAT_TYPES[seat.seatType]?.label ?? seat.seatType}</dd></div>
            <div className="kv__row"><dt className="kv__key">사용 상태</dt><dd className="kv__value">{seat.status === 'INACTIVE' ? SEAT_STATES.INACTIVE : '사용 가능'}</dd></div>
            {seat.lastDetectedAt && (
              <div className="kv__row">
                <dt className="kv__key">최근 감지</dt>
                <dd className="kv__value mono">{seat.lastDetectedAt.replace('T', ' ').slice(0, 19)}</dd>
              </div>
            )}
          </dl>
        </>
      ) : (
        <p className="empty">{missingSelection ? 'DB에서 해당 주차면을 찾을 수 없습니다.' : '지도에서 주차면을 선택하세요.'}</p>
      )}
    </Card>
  )
}

function LoadError({ message, onRetry }) {
  return (
    <div className="occ-load-error">
      <p className="empty" role="alert">{message}</p>
      <button type="button" className="btn btn--sm" onClick={onRetry}>다시 조회</button>
    </div>
  )
}

export default OccupancyPage
