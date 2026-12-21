import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import PageHeader from '../components/common/PageHeader.jsx'
import Card from '../components/common/Card.jsx'
import Segmented from '../components/common/Segmented.jsx'
import { getSpecialSeats } from '../api/dashboardApi.js'
import { errorMessage } from '../api/client.js'
import './ZonePage.css'

// 전용 주차면 종류 3가지. match: 이 종류에 들어가는 주차면인지 판단
// VIP층의 EV 주차면은 VIP·EV 둘 다 해당하므로 카드끼리 더하지 않습니다.
const KINDS = [
  { key: 'vip', label: 'VIP', badge: '◇ VIP', chip: 'chip--gold', tone: 'vip', match: (seat) => seat.vip },
  { key: 'disabled', label: '장애인', badge: '장애인', chip: 'chip--blue', tone: 'blue', match: (seat) => seat.seatType === 'DISABLED' },
  { key: 'ev', label: 'EV', badge: 'EV', chip: '', tone: 'blue', match: (seat) => seat.seatType === 'EV' },
]

const STATUS = {
  OCCUPIED: { label: '이용 중', chip: 'chip--dark' },
  EMPTY: { label: '빈자리', chip: 'chip--green' },
  UNKNOWN: { label: '확인 불가', chip: 'chip--amber' },
}

const LIST_TABS = [{ value: 'all', label: '전체' }, ...KINDS.map((kind) => ({ value: kind.key, label: kind.label }))]

// 사용 중인 면만 세고, 사용 중지된 면은 따로 셈
function countSeats(seats) {
  const active = seats.filter((seat) => seat.active)
  const count = (status) => active.filter((seat) => seat.occupancyStatus === status).length
  return {
    total: active.length,
    occupied: count('OCCUPIED'),
    empty: count('EMPTY'),
    unknown: count('UNKNOWN'),
    inactive: seats.length - active.length,
  }
}

// 주차면 한 칸의 상태 (사용 중지면 상태 대신 '사용 중지')
function seatStatus(seat) {
  return seat.active ? STATUS[seat.occupancyStatus] : { label: '사용 중지', chip: 'chip--outline' }
}

// 목록 정렬 순서: 확인 불가 → 이용 중 → 빈자리 → 사용 중지 (같으면 서버가 보낸 위치 순서)
function sortRank(seat) {
  if (!seat.active) return 3
  return { UNKNOWN: 0, OCCUPIED: 1, EMPTY: 2 }[seat.occupancyStatus]
}

// '2026-11-26T15:00:00' → '11-26 15:00'
function formatTime(value) {
  return value ? value.slice(5, 16).replace('T', ' ') : '–'
}

function ZonePage() {
  const navigate = useNavigate()
  const [data, setData] = useState(null) // null: 불러오는 중
  const [error, setError] = useState('')

  useEffect(() => {
    let ignore = false
    getSpecialSeats()
      .then((result) => {
        if (!ignore) setData(result)
      })
      .catch((err) => {
        if (!ignore) setError(errorMessage(err))
      })
    return () => {
      ignore = true
    }
  }, [])

  const seats = data?.seats ?? []

  const subtitle = data && `${data.branchName} · 층별 등급 전용 주차면 현황`

  return (
    <>
      <PageHeader title="전용 구역 현황" subtitle={subtitle} feedback={error ? <p role="alert">{error}</p>
        : !data && <p role="status">현황을 불러오는 중입니다.</p>}>
        <button type="button" className="btn" onClick={() => navigate('/wook')}>
          주차면 관리
        </button>
      </PageHeader>

      <div className="page-body zone">
        {KINDS.map((kind) => (
          <KindCard key={kind.key} kind={kind} seats={seats.filter(kind.match)} />
        ))}

        <div className="zone-lower">
          <FloorTable seats={seats} />
          <SeatList seats={seats} loading={!data && !error} />
        </div>
      </div>
    </>
  )
}

// 종류별 카드: 이용 중 / 전체 + 주차면 칸
function KindCard({ kind, seats }) {
  const count = countSeats(seats)
  const floorNames = [...new Set(seats.map((seat) => seat.floorName))]

  return (
    <Card className="zone-card">
      <div className="zone-card__head">
        <span className={`chip ${kind.chip}`}>{kind.badge}</span>
        <span className="card__extra">{floorNames.length > 0 ? floorNames.join(' · ') : '주차면 없음'}</span>
      </div>
      <div className="zone-card__value">
        <span className="serif">{count.occupied}</span> / {count.total}면 이용 중
      </div>
      {seats.length > 0 ? (
        <div className="zone-blocks">
          {seats.map((seat) => {
            const state = seat.active ? seat.occupancyStatus.toLowerCase() : 'off'
            return (
              <i
                key={seat.seatId}
                className={`zone-block is-${state} tone-${kind.tone}`}
                title={`${seat.floorName} · ${seat.seatNo} · ${seatStatus(seat).label}`}
              />
            )
          })}
        </div>
      ) : (
        <div className="zone-blocks is-empty" />
      )}
      <p className="zone-card__sub">
        빈자리 {count.empty} · 확인 불가 {count.unknown}
        {count.inactive > 0 && ` · 사용 중지 ${count.inactive}`}
      </p>
    </Card>
  )
}

// 층별 표: 층마다 종류별 이용 중 / 전체 (행 합계는 겹치므로 만들지 않음)
function FloorTable({ seats }) {
  // 서버가 위층(B1)부터 보내므로 처음 나온 순서대로 층 목록 만들기
  const floors = []
  for (const seat of seats) {
    if (!floors.some((floor) => floor.floorId === seat.floorId)) {
      floors.push({ floorId: seat.floorId, floorName: seat.floorName, vipFloor: seat.vipFloor })
    }
  }

  return (
    <Card title="층별 현황" extra="이용 중 / 전체">
      {floors.length === 0 ? (
        <p className="empty">전용 주차면이 없습니다.</p>
      ) : (
        <table className="zone-table">
          <thead>
            <tr>
              <th>층</th>
              {KINDS.map((kind) => (
                <th key={kind.key}>{kind.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {floors.map((floor) => {
              const floorSeats = seats.filter((seat) => seat.floorId === floor.floorId)
              return (
                <tr key={floor.floorId}>
                  <td>
                    <strong>{floor.floorName}</strong>
                    {floor.vipFloor && <span className="chip chip--gold zone-table__tag">VIP 전용층</span>}
                  </td>
                  {KINDS.map((kind) => {
                    const count = countSeats(floorSeats.filter(kind.match))
                    return (
                      <td key={kind.key} className={count.total === 0 ? 'is-none' : ''}>
                        {count.total === 0 ? '–' : `${count.occupied} / ${count.total}`}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </Card>
  )
}

// 전용 주차면 목록: 종류 탭 + 위치·종류·상태·마지막 감지
function SeatList({ seats, loading }) {
  const [tab, setTab] = useState('all')
  const kind = KINDS.find((item) => item.key === tab)
  const rows = (kind ? seats.filter(kind.match) : seats).toSorted((a, b) => sortRank(a) - sortRank(b))

  return (
    <Card title="전용 주차면 목록" extra={<Segmented label="종류" options={LIST_TABS} value={tab} onChange={setTab} />}>
      {rows.length === 0 ? (
        <p className="empty">{loading ? '불러오는 중입니다.' : '해당하는 주차면이 없습니다.'}</p>
      ) : (
        <table className="zone-table">
          <thead>
            <tr>
              <th>위치</th>
              <th>종류</th>
              <th>상태</th>
              <th>마지막 감지</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((seat) => {
              const status = seatStatus(seat)
              return (
                <tr key={seat.seatId}>
                  <td className="mono">
                    {seat.floorName} · {seat.seatNo}
                  </td>
                  <td>
                    <span className="zone-table__kinds">
                      {KINDS.filter((item) => item.match(seat)).map((item) => (
                        <span key={item.key} className={`chip ${item.chip}`}>
                          {item.label}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td>
                    <span className={`chip ${status.chip}`}>{status.label}</span>
                  </td>
                  <td className="zone-table__time">{formatTime(seat.lastDetectedAt)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </Card>
  )
}

export default ZonePage
