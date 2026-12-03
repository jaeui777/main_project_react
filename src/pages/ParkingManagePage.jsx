import { useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import Icon from '../components/common/Icon.jsx'
import { useToast } from '../components/common/toastContext.js'
import {
  ALLOWED_GRADES,
  BRANCHES,
  CAMERA_FRAME,
  PARKING_FLOORS,
  SPACE_TYPES,
  ZONES,
  getFloor,
} from '../data/parkingData.js'
import './ParkingManagePage.css'

const ZONE_TABS = [{ value: 'all', label: '전체' }, ...ZONES.map((zone) => ({ value: zone, label: zone }))]
const THRESHOLDS = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]

const TYPE_CHIP = { 'VIP 전용': 'chip--gold', '장애인 전용': 'chip--blue', 'EV 충전': 'chip--green' }
const STATUS_CHIP = {
  free: { text: '빈자리', className: 'chip--green' },
  occupied: { text: '주차 중', className: '' },
  violation: { text: '무단 이용', className: 'chip--red' },
}

function ParkingManagePage() {
  const showToast = useToast()
  const [floorId, setFloorId] = useState('B2')
  // 화면 안에서 수정할 수 있도록 주차면 목록을 복사해 둡니다. TODO: 저장 시 API 호출
  const [spacesByFloor, setSpacesByFloor] = useState(() =>
    Object.fromEntries(PARKING_FLOORS.map((floor) => [floor.id, floor.spaces])),
  )
  const [zoneTab, setZoneTab] = useState('all')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState('B2-A05')

  const floor = getFloor(floorId)
  const spaces = spacesByFloor[floorId]
  const cameraIds = [...new Set(spaces.map((space) => space.camera))].sort()
  const keyword = query.trim().toUpperCase()
  const visible = spaces.filter(
    (space) => (zoneTab === 'all' || space.zone === zoneTab) && space.id.includes(keyword),
  )
  const selected = spaces.find((space) => space.id === selectedId) ?? null

  const selectFloor = (id) => {
    setFloorId(id)
    setSelectedId(null)
  }

  const saveSpace = (id, draft) => {
    setSpacesByFloor((all) => ({
      ...all,
      [floorId]: all[floorId].map((space) => (space.id === id ? { ...space, ...draft } : space)),
    }))
    showToast(`${id} 설정을 저장했습니다.`)
  }

  const addSpace = () => {
    const zone = zoneTab === 'all' ? 'A' : zoneTab
    const lastNum = Math.max(0, ...spaces.filter((space) => space.zone === zone).map((space) => space.num))
    const num = lastNum + 1
    const id = `${floorId}-${zone}${String(num).padStart(2, '0')}`
    const newSpace = {
      id,
      floorId,
      zone,
      num,
      row: 2,
      type: '일반',
      allowedGrade: '전체 등급',
      camera: cameraIds.find((camera) => spaces.some((space) => space.zone === zone && space.camera === camera)) ?? cameraIds[0],
      roi: { x: 340, y: 300, w: 112, h: 150 },
      threshold: 0.7,
      status: 'free',
      confidence: 1,
      vehicle: null,
      misuse: null,
    }
    setSpacesByFloor((all) => ({ ...all, [floorId]: [...all[floorId], newSpace] }))
    setQuery('')
    setSelectedId(id)
    showToast(`${id} 주차면을 추가했습니다. 오른쪽에서 설정을 확인하세요.`)
  }

  return (
    <>
      <PageHeader title="주차장 · 구역 · 주차면 관리" subtitle="지점 공통 구조 — 주차장 › 층 › 구역 › 주차면">
        <button type="button" className="btn btn--dark" onClick={addSpace}>
          <Icon name="plus" size={14} /> 주차면 추가
        </button>
      </PageHeader>

      <div className="page-body pm">
        <BranchTree floorId={floorId} spacesByFloor={spacesByFloor} onSelectFloor={selectFloor} />

        <div className="pm-center">
          <Card className="pm-floor">
            <div>
              <h2 className="pm-floor__title">
                {floor.id} · {floor.name}
              </h2>
              <p className="pm-floor__sub">본점 본관 주차장 · {floor.note}</p>
            </div>
            <div className="pm-floor__stats">
              {ZONES.map((zone) => (
                <div key={zone}>
                  <span>{zone}구역</span>
                  <strong>{spaces.filter((space) => space.zone === zone).length}면</strong>
                </div>
              ))}
              <div>
                <span>카메라</span>
                <strong>{cameraIds.length}대</strong>
              </div>
            </div>
          </Card>

          <Card className="pm-list">
            <div className="pm-list__toolbar">
              <Segmented label="구역 필터" options={ZONE_TABS} value={zoneTab} onChange={setZoneTab} />
              <label className="pm-search">
                <Icon name="search" size={14} />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="주차면 ID 검색"
                  aria-label="주차면 ID 검색"
                />
              </label>
            </div>

            <div className="pm-table-wrap">
              <table className="pm-table">
                <thead>
                  <tr>
                    <th>주차면 ID</th>
                    <th>구역</th>
                    <th>유형</th>
                    <th>연결 카메라</th>
                    <th>ROI 영역</th>
                    <th>현재 상태</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((space) => (
                    <tr
                      key={space.id}
                      className={space.id === selectedId ? 'is-selected' : ''}
                      onClick={() => setSelectedId(space.id)}
                    >
                      <td className="mono pm-table__id">{space.id}</td>
                      <td>{space.zone}</td>
                      <td>
                        {TYPE_CHIP[space.type] ? (
                          <span className={`chip ${TYPE_CHIP[space.type]}`}>{space.type}</span>
                        ) : (
                          <span className="pm-table__muted">{space.type}</span>
                        )}
                      </td>
                      <td className="mono">{space.camera}</td>
                      <td className="mono pm-table__muted">
                        [{space.roi.x}, {space.roi.y}] {space.roi.w}×{space.roi.h}
                      </td>
                      <td>
                        <span className={`chip ${STATUS_CHIP[space.status].className}`}>
                          {STATUS_CHIP[space.status].text}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {visible.length === 0 && <p className="empty">검색 결과가 없습니다.</p>}
            </div>
          </Card>
        </div>

        {selected ? (
          // key 가 바뀌면 편집 폼이 새로 만들어져서 선택한 주차면 값으로 초기화됩니다.
          <SpaceEditor key={selected.id} space={selected} cameraIds={cameraIds} onSave={saveSpace} />
        ) : (
          <Card title="주차면 편집" className="pm-edit">
            <p className="empty">목록에서 주차면을 선택하세요.</p>
          </Card>
        )}
      </div>
    </>
  )
}

function BranchTree({ floorId, spacesByFloor, onSelectFloor }) {
  const [openBranches, setOpenBranches] = useState(['main'])

  const toggle = (id) => {
    setOpenBranches((list) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id]))
  }

  return (
    <Card title="지점 · 주차장" className="pm-tree">
      <ul className="pm-tree__list">
        {BRANCHES.map((branch) => {
          const open = openBranches.includes(branch.id)
          return (
            <li key={branch.id}>
              <button type="button" className="pm-tree__branch" onClick={() => toggle(branch.id)} aria-expanded={open}>
                <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} />
                {branch.name}
              </button>
              {open && (
                <ul className="pm-tree__lots">
                  {branch.lots.map((lot) => (
                    <li key={lot.id}>
                      <div className={`pm-tree__lot ${lot.floors.length === 0 ? 'is-empty' : ''}`}>{lot.name}</div>
                      {lot.floors.length > 0 && (
                        <ul className="pm-tree__floors">
                          {lot.floors.map((id) => (
                            <li key={id}>
                              <button
                                type="button"
                                className={`pm-tree__floor ${id === floorId ? 'is-active' : ''}`}
                                onClick={() => onSelectFloor(id)}
                              >
                                <span>
                                  {id} · {getFloor(id).name}
                                </span>
                                <span className="pm-tree__count">{spacesByFloor[id].length}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

function SpaceEditor({ space, cameraIds, onSave }) {
  const [draft, setDraft] = useState({
    zone: space.zone,
    type: space.type,
    allowedGrade: space.allowedGrade,
    camera: space.camera,
    threshold: space.threshold,
  })

  const update = (key) => (event) => {
    const value = key === 'threshold' ? Number(event.target.value) : event.target.value
    setDraft((current) => ({ ...current, [key]: value }))
  }

  const roi = space.roi
  const roiStyle = {
    left: `${(roi.x / CAMERA_FRAME.width) * 100}%`,
    top: `${(roi.y / CAMERA_FRAME.height) * 100}%`,
    width: `${(roi.w / CAMERA_FRAME.width) * 100}%`,
    height: `${(roi.h / CAMERA_FRAME.height) * 100}%`,
  }

  return (
    <Card title="주차면 편집" className="pm-edit">
      <div className="pm-edit__id mono">{space.id}</div>

      <div className="pm-edit__fields">
        <label className="field">
          <span className="field__label">구역</span>
          <select className="select" value={draft.zone} onChange={update('zone')}>
            {ZONES.map((zone) => (
              <option key={zone} value={zone}>
                {zone}구역
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">유형</span>
          <select className="select" value={draft.type} onChange={update('type')}>
            {SPACE_TYPES.map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">허용 등급</span>
          <select className="select" value={draft.allowedGrade} onChange={update('allowedGrade')}>
            {ALLOWED_GRADES.map((grade) => (
              <option key={grade}>{grade}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">연결 카메라</span>
          <select className="select" value={draft.camera} onChange={update('camera')}>
            {cameraIds.map((camera) => (
              <option key={camera}>{camera}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">판별 임계값</span>
          <select className="select" value={draft.threshold} onChange={update('threshold')}>
            {THRESHOLDS.map((value) => (
              <option key={value} value={value}>
                {value.toFixed(2)}
              </option>
            ))}
          </select>
        </label>

        <div className="field">
          <span className="field__label">ROI (카메라 프레임 내 영역)</span>
          <div className="pm-roi">
            <div className="pm-roi__box" style={roiStyle} />
          </div>
          <span className="pm-roi__text mono">
            [{roi.x}, {roi.y}] {roi.w}×{roi.h} · {CAMERA_FRAME.width}×{CAMERA_FRAME.height} 기준
          </span>
        </div>
      </div>

      <button type="button" className="btn btn--dark btn--block pm-edit__save" onClick={() => onSave(space.id, draft)}>
        저장
      </button>
    </Card>
  )
}

export default ParkingManagePage
