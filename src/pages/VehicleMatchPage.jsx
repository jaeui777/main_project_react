import { memo, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { analyzeVehicleMatch, vehicleMatchErrorMessage } from '../api/vehicleMatchApi.js'
import Card from '../components/common/Card.jsx'
import Icon from '../components/common/Icon.jsx'
import PageHeader from '../components/common/PageHeader.jsx'
import {
  CONNECTION, PHASE, aiStatusText, analysisReducer, entryOrder, formatSeconds, initialAnalysis, isRecovered,
  isUnmatched, isVideoTime, matchBadge, matchStatus, ocrBadge, ocrStatus, parkingBadge, parkingSpaces,
  plateOf, scanOrder, spaceIds, trackingBadge, trackingGaps,
} from './vehicleMatchState.js'
import './VehicleMatchPage.css'

const NONE = '정보 없음'
const FILTERS = [
  ['all', '전체'], ['parked', '주차 완료'], ['unparked', '미주차'], ['unmatched', '미매칭'], ['recovered', '추적 복구'],
]
const STATISTICS = [
  ['전체 탐지 차량 수', 'car', 'blue'], ['주차 완료 차량 수', 'parking', 'green'],
  ['미주차 차량 수', 'violation', 'orange'], ['번호판 인식 차량 수', 'cctv', 'blue'],
  ['번호판 매칭 성공 차량 수', 'search', 'green'], ['번호판 미매칭 차량 수', 'report', 'orange'],
]
const MATCH_FILTER = {
  parked: (vehicle) => vehicle.parking_status === 'PARKED',
  unparked: (vehicle) => vehicle.parking_status === 'NOT_PARKED',
  unmatched: isUnmatched,
  recovered: isRecovered,
}
const STATUS_TONE = { idle: 'gray', scan: 'blue', parking: 'blue', complete: 'green', error: 'red' }
const EVENT_TIME = new Intl.DateTimeFormat('ko-KR', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const valueText = (value) => (
  Array.isArray(value) ? value.join(', ') || NONE : value == null || value === '' ? NONE : String(value)
)
const ocrText = (vehicle) => plateOf(vehicle) ?? (ocrStatus(vehicle) ? '번호판 없음' : NONE)

function Badge({ value: [label, tone] }) {
  return <span className={`vm-badge vm-tone--${tone}`}>{label}</span>
}

function VideoField({ id, label, file, disabled, onSelect }) {
  return (
    <div className="vehicle-match__file field">
      <label className="vehicle-match__label" htmlFor={id}>{label}</label>
      <div className="vehicle-match__selection">
        <span className="vehicle-match__picker">
          <span className="btn" aria-hidden="true">파일 선택</span>
          <input
            id={id}
            type="file"
            accept="video/*"
            disabled={disabled}
            onChange={(event) => onSelect(event.currentTarget.files[0] ?? null)}
          />
        </span>
        <span className="vehicle-match__filename">{file?.name ?? '선택된 파일 없음'}</span>
      </div>
    </div>
  )
}

function SessionStatus({ state }) {
  const receiving = {
    idle: '수신 대기', connecting: '수신 대기', open: state.updatedAt == null ? '첫 데이터 대기' : '실시간 수신 중',
    closed: '최종 결과 수신', failed: '수신 중단',
  }
  return (
    <dl className="vm-session" aria-label="분석 세션">
      <div><dt>분석 진행</dt><dd id="vm-phase" aria-live="polite"><Badge value={[PHASE[state.phase], STATUS_TONE[state.phase]]} /></dd></div>
      <div><dt>세션 ID</dt><dd className="mono">{state.session ?? NONE}</dd></div>
      <div><dt>실시간 수신</dt><dd>{receiving[state.connection]}</dd></div>
      <div><dt>마지막 갱신</dt><dd>{state.updatedAt == null ? NONE : <time dateTime={new Date(state.updatedAt).toISOString()}>{EVENT_TIME.format(state.updatedAt)}</time>}</dd></div>
      <div><dt>Spring 응답 스트림</dt><dd>{CONNECTION[state.connection]}</dd></div>
      {state.aiStatus != null && <div><dt>AI 서비스 연결</dt><dd>{aiStatusText(state.aiStatus)}</dd></div>}
    </dl>
  )
}

function AnalysisError({ error }) {
  if (!error) return null
  const stage = { scan: '번호판 스캔', parking: '주차 분석' }[error.stage]
  const detail = typeof error.detail === 'string' ? error.detail : JSON.stringify(error.detail, null, 2)
  return (
    <div className="vehicle-match__error" role="alert">
      {stage && <strong>{stage} 오류 ({error.status})</strong>}
      <p>{error.message}</p>
      {detail != null && <p>상세 사유 · {detail}</p>}
    </div>
  )
}

function Ratio({ label, count, total, tone }) {
  const percent = total > 0 ? Math.round(count / total * 100) : null
  return (
    <div className={`vm-ratio vm-tone--${tone}`}>
      <div><h3>{label}</h3><strong>{percent == null ? NONE : `${percent}%`}</strong></div>
      {percent != null && <>
        <progress aria-label={label} value={count} max={total} />
        <small>판정된 차량 {total}대 중 {count}대</small>
      </>}
    </div>
  )
}

const Statistics = memo(function Statistics({ scan, parking, scanKnown, parkingKnown }) {
  const parked = parking.filter((vehicle) => vehicle.parking_status === 'PARKED').length
  const unparked = parking.filter((vehicle) => vehicle.parking_status === 'NOT_PARKED').length
  const recognized = scan.filter((vehicle) => ocrStatus(vehicle) === 'OK' && plateOf(vehicle)).length
  const matched = parking.filter((vehicle) => matchStatus(vehicle) === 'MATCHED').length
  const unmatched = parking.filter(isUnmatched).length
  const judged = parked + unparked + parking.filter((vehicle) => vehicle.parking_status === 'WRONG_PARKING').length
  const stats = [
    parkingKnown ? parking.length : scanKnown ? scan.length : null,
    parkingKnown ? parked : null, parkingKnown ? unparked : null, scanKnown ? recognized : null,
    parkingKnown ? matched : null, parkingKnown ? unmatched : null,
  ]
  return (
    <section className="vm-summary" aria-labelledby="vm-summary-title">
      <div className="vm-section-title">
        <h2 id="vm-summary-title">차량 분석 현황</h2>
        {(scanKnown || parkingKnown) && <span>전체 탐지 · {parkingKnown ? '주차 영상' : '번호판 영상'} 기준</span>}
      </div>
      <div className="vm-metrics">
        {STATISTICS.map(([label, icon, tone], index) => (
          <div className={`vm-metric vm-tone--${tone}`} key={label}>
            <span className="vm-metric__icon"><Icon name={icon} size={17} /></span>
            <div>
              <h3>{label}</h3>
              {stats[index] == null ? <strong className="vm-metric__unknown">{NONE}</strong> : <strong>{stats[index]}<small>대</small></strong>}
            </div>
          </div>
        ))}
      </div>
      <div className="vm-ratios">
        <Ratio label="주차 완료율" count={parked} total={judged} tone="green" />
        <Ratio label="번호판 매칭률" count={matched} total={matched + unmatched} tone="blue" />
      </div>
    </section>
  )
})

function Empty({ pending = false, children }) {
  return pending ? <div className="vm-skeleton" role="status"><span>{children}</span></div> : <p className="vm-empty">{children}</p>
}

function mediaUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const base = new URL(import.meta.env.VITE_API_URL || '/', window.location.href)
    const url = new URL(value, base)
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

const ParkingMap = memo(function ParkingMap({ report, spaces, pending, selectVehicle, selection }) {
  const video = mediaUrl(report.analysis_video_url ?? report.cctv_url ?? report.video_url)
  const image = mediaUrl(report.analysis_image_url ?? report.cctv_image_url)
  const positioned = spaces.filter(({ polygon }) => Array.isArray(polygon) && polygon.length >= 3 &&
    polygon.every((point) => Array.isArray(point) && point.length >= 2 && point.slice(0, 2).every(isVideoTime)))
  const list = spaces.filter((space) => !positioned.includes(space))
  const points = positioned.flatMap((space) => space.polygon)
  const width = points.reduce((largest, [x]) => Math.max(largest, x), 1)
  const height = points.reduce((largest, [, y]) => Math.max(largest, y), 1)

  function spaceTile(space, style) {
    const vehicle = space.vehicles[0]
    const plates = space.vehicles.map((item) => plateOf(item)).filter(Boolean)
    return (
      <button
        key={space.id}
        type="button"
        className={`vm-space vm-tone--${space.status[1]}`}
        style={style}
        aria-pressed={selection?.spaceId === space.id}
        onClick={() => selectVehicle(vehicle?.vehicle_id, space.id)}
      >
        <b>{space.id}</b>
        <span>{plates.length ? plates.join(', ') : vehicle ? '번호판 없음' : NONE}</span>
        <small>{space.status[0]} · {matchBadge(vehicle)[0]}</small>
      </button>
    )
  }

  return (
    <Card title="주차면 배치도" extra={spaces.length ? `보고된 주차면 ${spaces.length}개` : undefined}>
      {(video || image) && <figure className="vm-media">
        <figcaption>AI 분석 영상 / CCTV</figcaption>
        {video ? <video src={video} poster={image ?? undefined} controls preload="none" aria-label="분석 영상" /> :
          <img src={image} alt="서버에서 제공한 주차 분석 화면" />}
      </figure>}
      {spaces.length === 0 ? <Empty pending={pending}>보고된 주차면이 없습니다.</Empty> : <>
        {positioned.length > 0 && (
          <div className="vm-floor-plan" role="group" aria-label="서버 주차면 도면">
            {positioned.map((space) => {
              const xs = space.polygon.map(([x]) => x)
              const ys = space.polygon.map(([, y]) => y)
              const left = Math.min(...xs)
              const top = Math.min(...ys)
              const boxWidth = Math.max(...xs) - left || 1
              const boxHeight = Math.max(...ys) - top || 1
              const polygon = space.polygon.map(([x, y]) => `${(x - left) / boxWidth * 100}% ${(y - top) / boxHeight * 100}%`).join(', ')
              return spaceTile(space, {
                left: `${100 * left / width}%`, top: `${100 * top / height}%`,
                width: `${100 * boxWidth / width}%`, height: `${100 * boxHeight / height}%`,
                '--vm-space-polygon': `polygon(${polygon})`,
              })
            })}
          </div>
        )}
        {list.length > 0 && <div className="vm-spaces">{list.map((space) => spaceTile(space))}</div>}
      </>}
      <div className="vm-legend" aria-label="주차면 범례">
        {[['주차 가능', 'green'], ['점유 · 매칭', 'blue'], ['점유 · 미매칭', 'orange'], ['위반·이상', 'red'], ['확인 불가', 'gray']].map((entry) => <Badge key={entry[0]} value={entry} />)}
      </div>
    </Card>
  )
})

const Activity = memo(function Activity({ logs, scan, parking }) {
  const anomalies = parking.filter((vehicle) => vehicle.identity_uncertain === true ||
    vehicle.parking_status === 'WRONG_PARKING' || vehicle.tracking_status === 'LOST')
  return (
    <Card title="실시간 이벤트 로그" extra={logs.length ? `${logs.length}건` : undefined} className="vm-activity">
      {logs.length ? <ol className="vm-events" aria-label="최신 이벤트부터 표시">
        {logs.map((event) => (
          <li key={event.id} className={`vm-tone--${event.tone}`}>
            <span className="vm-event-dot" />
            <div><strong>{event.label}</strong>{event.name && <small>{event.name}</small>}</div>
            {isVideoTime(event.time) && <small className="vm-event-time">{formatSeconds(event.time)}</small>}
          </li>
        ))}
      </ol> : <Empty>기록된 이벤트가 없습니다.</Empty>}

      <div className="vm-activity__group">
        <h3>최근 번호판 인식 결과</h3>
        {scan.length ? (
          <ul className="vm-compact-list">
            {[...scan].sort((a, b) => (b.last_read_sec ?? -1) - (a.last_read_sec ?? -1) || scanOrder(b, a)).slice(0, 3).map((vehicle) => (
              <li key={vehicle.order}><span><small>{vehicle.order}번</small> <strong>{ocrText(vehicle)}</strong></span><Badge value={ocrBadge(vehicle)} /></li>
            ))}
          </ul>
        ) : <p>수신된 인식 결과가 없습니다.</p>}
      </div>
      <div className="vm-activity__group">
        <h3>주요 이상 상태</h3>
        {anomalies.length ? (
          <ul className="vm-compact-list">
            {anomalies.map((vehicle) => (
              <li key={vehicle.vehicle_id}>
                <strong>{plateOf(vehicle) ?? `차량 ${vehicle.vehicle_id}`}</strong>
                <span className="vm-badges">
                  {vehicle.identity_uncertain === true && <Badge value={['차량 식별 불확실', 'red']} />}
                  {vehicle.parking_status === 'WRONG_PARKING' && <Badge value={parkingBadge(vehicle)} />}
                  {vehicle.tracking_status === 'LOST' && <Badge value={trackingBadge(vehicle)} />}
                </span>
              </li>
            ))}
          </ul>
        ) : <p>보고된 이상 상태가 없습니다.</p>}
      </div>
    </Card>
  )
})

function UpdatedRow({ vehicle, children, ...props }) {
  const row = useRef(null)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined
    const flash = row.current.animate([{ backgroundColor: 'var(--blue-soft)' }, { backgroundColor: 'transparent' }], { duration: 650 })
    return () => flash.cancel()
  }, [vehicle])
  return <tr ref={row} {...props}>{children}</tr>
}

const ParkingRow = memo(function ParkingRow({ vehicle, disposition, selectVehicle, selected }) {
  const id = vehicle.vehicle_id
  const match = matchStatus(vehicle)
  return (
    <UpdatedRow vehicle={vehicle} data-vehicle-id={id} className={selected ? 'vm-row--selected' : undefined}>
      <th scope="row" className="mono">{id}</th>
      <td>{valueText(vehicle.entry_order)}</td>
      <td className="vm-plate">{plateOf(vehicle) ?? (isUnmatched(vehicle) || match === 'MATCHED' ? '번호판 없음' : NONE)}</td>
      <td>{valueText(spaceIds(vehicle))}</td>
      <td>{formatSeconds(vehicle.stationary_sec)}</td>
      <td><Badge value={parkingBadge(vehicle)} />{vehicle.parking_result && <small className="vm-cell-note">{valueText(vehicle.parking_result)}</small>}{disposition && <small className="vm-cell-note">{disposition}</small>}</td>
      <td><Badge value={matchBadge(vehicle)} />{disposition && <small className="vm-cell-note">{disposition}</small>}</td>
      <td><Badge value={trackingBadge(vehicle)} />
        {vehicle.identity_uncertain === true && <small className="vm-cell-note vm-alert-text">차량 식별 불확실</small>}</td>
      <td>{formatSeconds(vehicle.first_seen_sec)}</td>
      <td><button type="button" className="btn vm-details-btn" aria-label={`차량 ${id} 상세 보기`} onClick={() => selectVehicle(id)}>상세 보기</button></td>
    </UpdatedRow>
  )
})

function ParkingTable({ vehicles, disposition, pending, selectVehicle, selection }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [sort, setSort] = useState('entry')
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const rows = vehicles.filter((vehicle) =>
      (filter === 'all' || MATCH_FILTER[filter](vehicle)) &&
      (!needle || [plateOf(vehicle), vehicle.vehicle_id, ...spaceIds(vehicle)].some((value) => String(value ?? '').toLowerCase().includes(needle))),
    )
    if (sort === 'stationary') rows.sort((a, b) => (b.stationary_sec ?? -1) - (a.stationary_sec ?? -1) || entryOrder(a, b))
    return rows
  }, [vehicles, query, filter, sort])

  return (
    <Card title="차량별 실시간 분석" extra={`${visible.length} / ${vehicles.length}대`}>
      <div className="vm-toolbar">
        <label className="vm-search">
          <Icon name="search" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            aria-label="차량 검색" placeholder="번호판, 차량 ID, 주차면 검색" />
        </label>
        <div className="vm-filters" role="group" aria-label="차량 필터">
          {FILTERS.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={value === filter} onClick={() => setFilter(value)}>{label}</button>
          ))}
        </div>
        <label className="vm-sort">정렬
          <select aria-label="차량 정렬" value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="entry">등장 순서</option>
            <option value="stationary">정차 시간</option>
          </select>
        </label>
      </div>
      <div className="vm-table-scroll" role="region" aria-label="주차 차량 목록" tabIndex={0}>
        {visible.length ? <table className="vm-table" aria-label="차량별 실시간 분석">
          <thead><tr>{['차량 ID', '등장 순서', '번호판', '주차면 ID', '정차 시간', '주차 상태·판정', '번호판 매칭', '추적 상태', '최초 탐지', '상세'].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{visible.map((vehicle) => <ParkingRow key={vehicle.vehicle_id} vehicle={vehicle} disposition={disposition} selectVehicle={selectVehicle} selected={String(vehicle.vehicle_id) === selection?.vehicleId} />)}</tbody>
        </table> : <Empty pending={pending}>{vehicles.length ? '검색 조건에 맞는 차량이 없습니다.' : '주차 영상에서 수신된 차량이 없습니다.'}</Empty>}
      </div>
    </Card>
  )
}

const ScanRow = memo(function ScanRow({ vehicle, incomplete }) {
  return (
    <UpdatedRow vehicle={vehicle} data-scan-order={vehicle.order}>
      <th scope="row">{vehicle.order}</th>
      <td className="vm-plate">{ocrText(vehicle)}</td>
      <td>{valueText(vehicle.ocr_candidate)}</td>
      <td><Badge value={ocrBadge(vehicle)} />{incomplete && <small className="vm-cell-note">미완료</small>}</td>
      <td>{vehicle.votes == null ? NONE : `${vehicle.votes}회`}</td>
      <td>{vehicle.frames_read == null ? NONE : `${vehicle.frames_read}장`}</td>
      <td>{formatSeconds(vehicle.first_seen_sec)}</td>
      <td>{formatSeconds(vehicle.last_read_sec)}</td>
    </UpdatedRow>
  )
})

const ScanTable = memo(function ScanTable({ vehicles, incomplete, pending }) {
  return (
    <Card title="번호판 OCR 상세 결과" extra={`${vehicles.length}대`}>
      <div className="vm-table-scroll" role="region" aria-label="OCR 결과 목록" tabIndex={0}>
        {vehicles.length ? <table className="vm-table" aria-label="번호판 OCR 상세 결과">
          <thead><tr>{['인식 순서', '최종 번호판', '인식 후보', '인식 상태', '투표 횟수', '분석 프레임 수', '최초 탐지', '마지막 인식'].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{vehicles.map((vehicle) => <ScanRow key={vehicle.order} vehicle={vehicle} incomplete={incomplete} />)}</tbody>
        </table> : <Empty pending={pending}>수신된 번호판 인식 결과가 없습니다.</Empty>}
      </div>
    </Card>
  )
})

const Timeline = memo(function Timeline({ vehicles }) {
  const rows = vehicles.filter((vehicle) => isVideoTime(vehicle.first_seen_sec) && isVideoTime(vehicle.last_seen_sec) && vehicle.last_seen_sec >= vehicle.first_seen_sec)
  const extent = rows.reduce((maximum, vehicle) => Math.max(maximum, vehicle.last_seen_sec, ...trackingGaps(vehicle).map((gap) =>
    isVideoTime(gap.last_seen_sec) && isVideoTime(gap.duration_sec) ? gap.last_seen_sec + gap.duration_sec : 0)), 0)
  const end = Math.max(1, Math.ceil(extent))
  const percent = (value) => `${value / end * 100}%`
  return (
    <Card title="차량 탐지 타임라인" extra="주차 영상 분석 시간">
      {rows.length ? <>
        <div className="vm-timeline">
          <div className="vm-timeline__axis"><span>차량</span><div>{[0, 0.25, 0.5, 0.75, 1].map((tick) => <span key={tick}>{formatSeconds(end * tick)}</span>)}</div></div>
          {rows.map((vehicle) => (
            <div key={vehicle.vehicle_id} className="vm-timeline__row">
              <strong>{plateOf(vehicle) ?? `차량 ${vehicle.vehicle_id}`}</strong>
              <div className="vm-timeline__track">
                <span className={`vm-timeline__bar vm-tone--${parkingBadge(vehicle)[1]}`}
                  style={{ left: percent(vehicle.first_seen_sec), width: percent(vehicle.last_seen_sec - vehicle.first_seen_sec) }}
                  aria-label={`탐지 ${formatSeconds(vehicle.first_seen_sec)} ~ ${formatSeconds(vehicle.last_seen_sec)}`}
                  title={`${formatSeconds(vehicle.first_seen_sec)} ~ ${formatSeconds(vehicle.last_seen_sec)}`} />
                {trackingGaps(vehicle).map((gap, index) => isVideoTime(gap.last_seen_sec) && isVideoTime(gap.duration_sec) && (
                  <span key={index}>
                    <span className="vm-timeline__bar vm-tone--red" title={`추적 유실 ${formatSeconds(gap.last_seen_sec)} · ${formatSeconds(gap.duration_sec)} 동안`}
                      style={{ left: percent(gap.last_seen_sec), width: percent(gap.duration_sec) }} />
                    {gap.recovered && <span className="vm-timeline__marker" title={`추적 복구 ${formatSeconds(gap.last_seen_sec + gap.duration_sec)}`}
                      style={{ left: percent(gap.last_seen_sec + gap.duration_sec) }} />}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="vm-legend">
          <Badge value={['주차 완료', 'green']} /><Badge value={['미주차', 'orange']} />
          <Badge value={['추적 유실', 'red']} /><Badge value={['추적 복구', 'purple']} />
        </div>
      </> : <Empty>최초 및 마지막 탐지 시각이 제공된 차량이 없습니다.</Empty>}
    </Card>
  )
})

function DetailFields({ title, entries }) {
  return (
    <section className="vm-detail-group">
      <h3>{title}</h3>
      <dl>{entries.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}</dl>
    </section>
  )
}

const yesNo = (value) => value === true ? '예' : value === false ? '아니요' : NONE

function VehicleDetails({ selection, vehicle, space, disposition, close }) {
  const dialog = useRef(null)
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal()
  }, [])
  return (
    <dialog ref={dialog} className="vm-dialog" aria-labelledby="vm-detail-title" onClose={close}>
      <header>
        <div><h2 id="vm-detail-title">차량·주차면 상세</h2>
          {disposition && <Badge value={[disposition, disposition === '미완료' ? 'red' : 'blue']} />}</div>
        <button type="button" className="btn" onClick={() => dialog.current.close()}>닫기</button>
      </header>
      {selection.spaceId != null && <DetailFields title="선택한 주차면" entries={[
        ['주차면 ID', selection.spaceId], ['점유 상태', <Badge value={space?.status ?? [NONE, 'gray']} />],
        ['보고된 차량 ID', valueText(space?.vehicles.map((item) => item.vehicle_id))],
      ]} />}
      {vehicle ? <>
        <DetailFields title="기본 정보" entries={[
          ['차량 ID', valueText(vehicle.vehicle_id)], ['추적 ID', valueText(vehicle.track_id)],
          ['번호판', plateOf(vehicle) ?? (isUnmatched(vehicle) ? '번호판 없음' : NONE)], ['차량 등장 순서', valueText(vehicle.entry_order)],
          ['번호판 인식 순서', valueText(vehicle.scan_order)], ['번호판 매칭', <Badge value={matchBadge(vehicle)} />],
        ]} />
        <DetailFields title="주차 정보" entries={[
          ['주차 상태', <Badge value={parkingBadge(vehicle)} />], ['주차면 ID', valueText(spaceIds(vehicle))],
          ['정차 시간', formatSeconds(vehicle.stationary_sec)], ['주차 판정', valueText(vehicle.parking_result)],
        ]} />
        <DetailFields title="AI 분석 정보" entries={[
          ['최초 탐지 프레임', valueText(vehicle.first_frame)], ['마지막 탐지 프레임', valueText(vehicle.last_frame)],
          ['최초 탐지 시각', formatSeconds(vehicle.first_seen_sec)], ['마지막 탐지 시각', formatSeconds(vehicle.last_seen_sec)],
          ['추적 상태', <Badge value={trackingBadge(vehicle)} />],
          ['식별 불확실 여부', vehicle.identity_uncertain === true ? <Badge value={['차량 식별 불확실', 'red']} /> : vehicle.identity_uncertain === false ? '식별 불확실성 없음' : NONE],
          ['추적 ID 목록', valueText(vehicle.track_ids)], ['동일 차량 추정 ID', valueText(vehicle.possible_vehicle_ids)],
        ]} />
        {trackingGaps(vehicle).length ? trackingGaps(vehicle).map((gap, index) => (
          <DetailFields key={index} title={`추적 복구 정보 · ${index + 1}`} entries={[
            ['추적 유실 발생 시각', formatSeconds(gap.last_seen_sec)], ['유실 지속 시간', formatSeconds(gap.duration_sec)],
            ['복구 성공 여부', yesNo(gap.recovered)], ['허용 유실 시간 초과 여부', yesNo(gap.exceeded_grace)],
          ]} />
        )) : <DetailFields title="추적 복구 정보" entries={[
          ['추적 유실 발생 시각', NONE], ['유실 지속 시간', NONE], ['복구 성공 여부', NONE], ['허용 유실 시간 초과 여부', NONE],
        ]} />}
      </> : selection.vehicleId != null && <Empty>선택한 차량 정보가 현재 보고서에 없습니다.</Empty>}
    </dialog>
  )
}

function VehicleMatchPage() {
  const [plateVideo, setPlateVideo] = useState(null)
  const [parkingVideo, setParkingVideo] = useState(null)
  const [state, dispatch] = useReducer(analysisReducer, undefined, initialAnalysis)
  const [selection, setSelection] = useState(null)
  const active = useRef(null)
  const isAnalyzing = state.phase === 'scan' || state.phase === 'parking'

  useEffect(() => {
    function abortActive() {
      const request = active.current
      active.current = null
      request?.abort()
      return request != null
    }
    function leavePage() {
      if (abortActive()) dispatch({ type: 'failure', error: { message: '페이지를 떠나 분석 수신이 중단되었습니다.' } })
    }
    window.addEventListener('pagehide', leavePage)
    return () => {
      window.removeEventListener('pagehide', leavePage)
      abortActive()
    }
  }, [])

  async function handleSubmit(event) {
    event.preventDefault()
    if (active.current || !plateVideo || !parkingVideo) return

    const request = new AbortController()
    active.current = request
    setSelection(null)
    dispatch({ type: 'start' })
    try {
      await analyzeVehicleMatch(plateVideo, parkingVideo, {
        signal: request.signal,
        onOpen: () => {
          if (active.current === request) dispatch({ type: 'open' })
        },
        onEvent: (streamEvent) => {
          if (active.current === request) dispatch({ type: 'event', event: streamEvent, at: Date.now() })
        },
      })
    } catch (error) {
      if (active.current === request) dispatch({ type: 'failure', error: { message: vehicleMatchErrorMessage(error) } })
    } finally {
      if (active.current === request) active.current = null
    }
  }

  const scan = useMemo(() => [...state.scan.values()].map(({ vehicle }) => vehicle).sort(scanOrder), [state.scan])
  const parking = useMemo(() => [...state.parking.values()].map(({ vehicle }) => vehicle).sort(entryOrder), [state.parking])
  const spaces = useMemo(() => parkingSpaces(parking, state.parkingReport), [parking, state.parkingReport])
  const incomplete = state.phase === 'error'
  const disposition = incomplete ? '미완료' : state.phase === 'complete' ? null : '잠정 결과'
  const selectVehicle = useCallback((vehicleId, spaceId) => setSelection({
    vehicleId: vehicleId == null ? null : String(vehicleId), spaceId,
  }), [])

  return (
    <>
      <PageHeader title="AI 실시간 주차 관제" />

      <div className="page-body vehicle-match">
        <SessionStatus state={state} />
        <Card title="분석 영상 업로드" className="vm-upload">
          <form className="vehicle-match__form" onSubmit={handleSubmit}>
            <div className="vehicle-match__files">
              <VideoField id="plate-video" label="번호판 영상" file={plateVideo} disabled={isAnalyzing} onSelect={setPlateVideo} />
              <VideoField id="parking-video" label="주차 영상" file={parkingVideo} disabled={isAnalyzing} onSelect={setParkingVideo} />
            </div>
            <button type="submit" className="btn btn--dark" disabled={!plateVideo || !parkingVideo || isAnalyzing}>
              {isAnalyzing ? '분석 중' : '매칭 분석'}
            </button>
          </form>
          <AnalysisError error={state.error} />
        </Card>

        <Statistics scan={scan} parking={parking} scanKnown={scan.length > 0 || state.scanFinal}
          parkingKnown={parking.length > 0 || state.phase === 'complete'} />
        <div className="vm-middle">
          <ParkingMap report={state.parkingReport} spaces={spaces} pending={state.phase === 'parking'} selectVehicle={selectVehicle} selection={selection} />
          <Activity logs={state.logs} scan={scan} parking={parking} />
        </div>
        <ParkingTable vehicles={parking} disposition={disposition} pending={state.phase === 'parking'} selectVehicle={selectVehicle} selection={selection} />
        <Timeline vehicles={parking} />
        <ScanTable vehicles={scan} incomplete={incomplete} pending={state.phase === 'scan'} />

        {state.result != null && (
          <Card title="결과값">
            <pre className="vehicle-match__result">{JSON.stringify(state.result, null, 2)}</pre>
          </Card>
        )}
        {selection && <VehicleDetails selection={selection} vehicle={state.parking.get(selection.vehicleId)?.vehicle}
          space={spaces.find((space) => space.id === selection.spaceId)} disposition={disposition} close={() => setSelection(null)} />}
      </div>
    </>
  )
}

export default VehicleMatchPage
