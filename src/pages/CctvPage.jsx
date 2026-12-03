import { useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import CameraView from '../components/parking/CameraView.jsx'
import { FLOOR_IDS, getCameras } from '../data/parkingData.js'
import {
  LOW_CONFIDENCE,
  MODEL_NAME,
  MODEL_STATUS,
  RECENT_CHANGES,
  aisleAlertOf,
  boxState,
} from '../data/cctvData.js'
import './CctvPage.css'

const LEGEND = [
  { label: 'FREE', color: '#5aa874' },
  { label: 'OCCUPIED', color: '#6f9fcf' },
  { label: '위반 · 무단', color: 'var(--red)' },
  { label: '확인 대기', color: 'var(--amber)' },
]

function CctvPage() {
  const [floorId, setFloorId] = useState('B2')
  const [cameraId, setCameraId] = useState('CAM-B2-05')
  const cameras = getCameras(floorId)
  const camera = cameras.find((item) => item.id === cameraId) ?? cameras[0]
  const changes = RECENT_CHANGES[floorId] ?? []

  return (
    <>
      <PageHeader title="CCTV 인식 결과" subtitle={`CNN 주차면 점유 판별 · ${MODEL_NAME}`}>
        <Segmented label="층 선택" options={FLOOR_IDS} value={floorId} onChange={setFloorId} />
      </PageHeader>

      <div className="page-body cctv">
        <div className="cctv-main">
          <Card className="cctv-view">
            <div className="cctv-view__head">
              <div>
                <strong className="mono">{camera.id}</strong>
                <span className="cctv-view__sub">
                  {camera.zone}구역 · {camera.far[0].id.slice(4)}–{camera.far.at(-1).id.slice(4)}번,{' '}
                  {camera.near[0].id.slice(4)}–{camera.near.at(-1).id.slice(4)}번
                </span>
              </div>
              <div className="legend">
                {LEGEND.map((item) => (
                  <span key={item.label} className="legend__item">
                    <i className="legend__swatch" style={{ background: item.color, borderRadius: '50%' }} />
                    {item.label}
                  </span>
                ))}
              </div>
            </div>
            <CameraView camera={camera} alert={aisleAlertOf(camera.id)} />
          </Card>

          <div className="cctv-thumbs">
            {cameras.map((item) => (
              <CameraThumb
                key={item.id}
                camera={item}
                active={item.id === camera.id}
                onClick={() => setCameraId(item.id)}
              />
            ))}
          </div>
        </div>

        <div className="cctv-side">
          <Card title="모델 상태">
            <div className="cctv-model">
              {MODEL_STATUS.map((item) => (
                <div key={item.label}>
                  <div className="cctv-model__label">{item.label}</div>
                  <div className="cctv-model__value">{item.value}</div>
                  <div className="cctv-model__sub">{item.sub}</div>
                </div>
              ))}
            </div>
          </Card>

          <Card title="최근 상태 변화" className="cctv-changes-card">
            {changes.length === 0 ? (
              <p className="empty">최근 상태 변화가 없습니다.</p>
            ) : (
              <ul className="cctv-changes">
                {changes.map((item) => (
                  <li key={`${item.time}-${item.target}`} className="cctv-changes__row">
                    <span className="cctv-changes__time mono">{item.time}</span>
                    <span className="cctv-changes__target mono">{item.target}</span>
                    <span className={`cctv-changes__text ${item.tone ? `is-${item.tone}` : ''}`}>{item.text}</span>
                    <span className="cctv-changes__conf mono">{item.confidence.toFixed(2)}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="cctv-note">신뢰도 {LOW_CONFIDENCE} 미만은 관리자 확인 대기로 기록됩니다.</p>
          </Card>
        </div>
      </div>
    </>
  )
}

function CameraThumb({ camera, active, onClick }) {
  const states = camera.spaces.map(boxState)
  const free = states.filter((state) => state === 'free').length
  const violations = states.filter((state) => state === 'violation').length + (aisleAlertOf(camera.id) ? 1 : 0)
  const checks = states.filter((state) => state === 'check').length

  let status = <span className="cctv-thumb__ok">정상</span>
  if (violations) status = <span className="cctv-thumb__bad">위반 {violations}</span>
  else if (checks) status = <span className="cctv-thumb__warn">확인 {checks}</span>

  return (
    <button type="button" className={`cctv-thumb ${active ? 'is-active' : ''}`} onClick={onClick}>
      <div className="cctv-thumb__head mono">
        <i /> {camera.id} · {camera.capturedAt}
      </div>
      <CameraView camera={camera} alert={aisleAlertOf(camera.id)} size="mini" />
      <div className="cctv-thumb__foot">
        <span>
          {camera.zone}구역 · 빈자리 {free}면
        </span>
        {status}
      </div>
    </button>
  )
}

export default CctvPage
