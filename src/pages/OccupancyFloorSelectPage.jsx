import { useState } from 'react'
import { Link } from 'react-router-dom'
import Card from '../components/common/Card.jsx'
import PageHeader from '../components/common/PageHeader.jsx'
import useOccupancyFloors from '../hooks/useOccupancyFloors.js'
import useFloorOccupancy from '../hooks/useFloorOccupancy.js'
import { floorOccupancyPath } from '../utils/occupancyNavigation.js'
import { formatFloorOccupancy } from '../utils/floorOccupancy.js'
import './OccupancyFloorSelectPage.css'

function OccupancyFloorSelectPage() {
  const { branch, floors, error, reload } = useOccupancyFloors()
  const occupancy = useFloorOccupancy(floors)
  const [highlightedId, setHighlightedId] = useState(null)
  const preview = floors?.find((floor) => floor.floorId === highlightedId) ?? floors?.[0]
  const previewOccupancy = preview ? occupancy[preview.floorId] : undefined
  const activeCount = floors?.filter((floor) => floor.active).length ?? 0

  return (
    <>
      <PageHeader title="실시간 점유 현황" subtitle={branch ? `${branch.name} · 확인할 주차층을 선택하세요.` : '확인할 주차층을 선택하세요.'}>
        <button type="button" className="btn btn--sm" onClick={reload}>새로고침</button>
      </PageHeader>
      <div className="page-body floor-select">
        {!floors ? (
          <Card className="floor-select__message">
            {error ? (
              <>
                <p role="alert">층 정보를 불러오지 못했습니다. {error}</p>
                <button type="button" className="btn" onClick={reload}>다시 조회</button>
              </>
            ) : <p role="status">지점의 주차층을 불러오는 중입니다.</p>}
          </Card>
        ) : floors.length === 0 ? (
          <Card className="floor-select__message"><p role="status">이 지점에 등록된 주차층이 없습니다.</p></Card>
        ) : (
          <div className="floor-select__layout">
            <Card className="floor-select__building">
              <div className="floor-select__head">
                <div>
                  <p className="floor-select__eyebrow">PARKING LEVELS</p>
                  <h2>{branch.name} 주차장</h2>
                  <p className="floor-select__description">층에 마우스를 올려 확인하고, 클릭하면 점유 현황으로 이동합니다.</p>
                </div>
                <span className="floor-select__count">총 <strong>{floors.length}</strong>개 층</span>
              </div>

              <div className="floor-select__stage">
                <FloorStack floors={floors} occupancy={occupancy} highlightedId={highlightedId} onHighlight={setHighlightedId} />
              </div>

              <div className="floor-select__foot">
                <span><i /> 운영 중 {activeCount}개 층</span>
                <span>점유 현황 10초마다 갱신 · 층을 클릭해 상세 보기 <span aria-hidden="true">↗</span></span>
              </div>
            </Card>

            <aside className="floor-select__aside" aria-label="선택할 층 정보">
              <Card className="floor-select__preview">
                <p className="floor-select__eyebrow">FLOOR PREVIEW</p>
                <div className="floor-select__preview-title">
                  <h2>{preview.floorName}</h2>
                  <span className={`chip ${preview.active ? 'chip--green' : ''}`}>{preview.active ? '운영 중' : '사용 중지'}</span>
                </div>
                <p className="floor-select__type">{preview.floorType === 'VIP_ONLY' ? 'VIP 전용 주차층' : '일반 주차층'}</p>
                <div className="floor-select__occupancy" aria-live="polite" title={previewOccupancy?.error}>
                  <span>주차 중 / 전체 주차면</span>
                  <strong>{formatFloorOccupancy(previewOccupancy)}{previewOccupancy && !previewOccupancy.error && <small>면</small>}</strong>
                </div>
                {preview.description && <p className="floor-select__note">{preview.description}</p>}
                <Link to={floorOccupancyPath(preview.floorId)} className="btn btn--dark floor-select__open">
                  이 층의 점유 현황 보기 <span aria-hidden="true">→</span>
                </Link>
              </Card>

              <Card className="floor-select__directory" title="주차층 안내">
                <nav aria-label="주차층 바로가기">
                  {floors.map((floor) => (
                    <Link key={floor.floorId} to={floorOccupancyPath(floor.floorId)}
                      className={floor.floorId === preview.floorId ? 'is-current' : ''}
                      onPointerEnter={() => setHighlightedId(floor.floorId)} onPointerLeave={() => setHighlightedId(null)}
                      onFocus={() => setHighlightedId(floor.floorId)} onBlur={() => setHighlightedId(null)}>
                      <span className="mono">{floor.floorName}</span>
                      <span className="floor-select__directory-info">
                        <span>{!floor.active ? '사용 중지' : floor.floorType === 'VIP_ONLY' ? 'VIP 전용' : '일반 주차'}</span>
                        <strong title={occupancy[floor.floorId]?.error}>{formatFloorOccupancy(occupancy[floor.floorId])}</strong>
                        <span aria-hidden="true">↗</span>
                      </span>
                    </Link>
                  ))}
                </nav>
              </Card>
            </aside>
          </div>
        )}
      </div>
    </>
  )
}

// SVG 면을 층별로 쌓습니다. 모든 층은 실제 API 목록에서 생성되며 마우스·키보드로 선택할 수 있습니다.
function FloorStack({ floors, occupancy, highlightedId, onHighlight }) {
  const height = Math.max(350, floors.length * 106 + 170)
  return (
    <svg className="floor-stack" viewBox={`0 0 860 ${height}`} role="group" aria-label="주차층 입체 선택도">
      <title>주차층을 선택하면 해당 층의 점유 현황이 열립니다.</title>
      <defs>
        <filter id="floor-stack-shadow" x="-30%" y="-40%" width="160%" height="200%">
          <feDropShadow dx="0" dy="9" stdDeviation="9" floodColor="#111c2d" floodOpacity="0.07" />
        </filter>
      </defs>
      <path className="floor-stack__guide" d={`M66 68V${height - 90}`} />
      <text className="floor-stack__ground-label" x="80" y={height - 35}>PARKING STRUCTURE</text>
      {[...floors].map((floor, index) => ({ floor, index })).reverse().map(({ floor, index }) => (
        <Link key={floor.floorId} to={floorOccupancyPath(floor.floorId)}
          className={`floor-stack__level ${highlightedId === floor.floorId ? 'is-highlighted' : ''} ${!floor.active ? 'is-inactive' : ''}`}
          aria-label={`${floor.floorName} 점유 현황 보기${!floor.active ? ' · 사용 중지' : ''}`}
          onPointerEnter={() => onHighlight(floor.floorId)} onPointerLeave={() => onHighlight(null)}
          onFocus={() => onHighlight(floor.floorId)} onBlur={() => onHighlight(null)}>
          <g transform={`translate(0 ${index * 106})`}>
            <g className="floor-stack__slab" filter="url(#floor-stack-shadow)">
              <polygon className="floor-stack__front" points="80,180 480,180 480,194 80,194" />
              <polygon className="floor-stack__edge" points="480,180 650,70 650,84 480,194" />
              <polygon className="floor-stack__surface" points="250,70 650,70 480,180 80,180" />
              <g className="floor-stack__plan" transform="matrix(1 0 -1.54545 1 250 70)" aria-hidden="true">
                <path d="M22 20H378M22 43H378M22 70H378M22 93H378" />
                {Array.from({ length: 12 }, (_, position) => (
                  <path key={position} d={`M${22 + position * 32} 20V43M${22 + position * 32} 70V93`} />
                ))}
                <path className="floor-stack__road" d="M22 56H152M244 56H378" />
                <path className="floor-stack__arrow" d="M180 56H220M210 50l10 6-10 6" />
              </g>
            </g>
            <path className="floor-stack__connector" d="M624 116H690" />
            <circle className="floor-stack__dot" cx="690" cy="116" r="3" />
            <text className="floor-stack__name" x="708" y="123">{floor.floorName}</text>
            <text className="floor-stack__caption" x="710" y="146">
              {!floor.active ? '사용 중지' : floor.floorType === 'VIP_ONLY' ? 'VIP 전용층' : '일반 주차층'}
            </text>
            <text className="floor-stack__occupancy" x="710" y="169">
              점유 {formatFloorOccupancy(occupancy[floor.floorId])}{occupancy[floor.floorId] && !occupancy[floor.floorId].error ? '면' : ''}
            </text>
          </g>
        </Link>
      ))}
    </svg>
  )
}

export default OccupancyFloorSelectPage
