import { useCallback, useEffect, useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import CameraView from '../components/parking/CameraView.jsx'
import PlateVideoCard from '../components/parking/PlateVideoCard.jsx'
import { prettyPlate } from '../utils/plateRecognition.js'
import { getRecentRecords } from '../api/plateApi.js'
import { FLOOR_IDS, getCameras } from '../data/parkingData.js'
import { MODEL_NAME, MODEL_STATUS, aisleAlertOf } from '../data/cctvData.js'
import './CctvPage.css'

const LEGEND = [
  { label: 'FREE', color: 'var(--green)' },
  { label: 'OCCUPIED', color: 'var(--blue)' },
  { label: '위반 · 무단', color: 'var(--red)' },
  { label: '확인 대기', color: 'var(--amber)' },
]

// DB 주차 기록 상태 → 화면 표시
const RECORD_STATUS = {
  ENTERED: { label: '입차', className: 'chip--blue' },
  PARKED: { label: '주차 중', className: 'chip--blue' },
  EXITED: { label: '출차', className: 'chip--dark' },
  NEEDS_CHECK: { label: '확인 필요', className: 'chip--amber' },
}

// 출차 기록의 정산 상태 → 화면 표시
const PAY_STATE = {
  PAID: { label: '정산 완료', className: 'chip--green' },
  FREE: { label: '무료', className: 'chip--outline' },
  UNPAID: { label: '미정산', className: 'chip--red' },
}

// '2026-12-10T16:20:15' → '16:20'
const hhmm = (value) => (value ? value.slice(11, 16) : '-')

function CctvPage() {
  const [floorId, setFloorId] = useState('B2')
  const [cameraId, setCameraId] = useState('CAM-B2-05')
  const cameras = getCameras(floorId)
  const camera = cameras.find((item) => item.id === cameraId) ?? cameras[0]
  const [records, setRecords] = useState(null) // DB 입출차 기록, null: 불러오는 중

  // DB의 최근 입출차 기록 불러오기 (처음 + 입차·출차 인식이 저장될 때마다)
  const loadRecords = useCallback(() => {
    getRecentRecords()
      .then((data) => setRecords(data.slice(0, 10)))
      .catch(() => setRecords([]))
  }, [])

  useEffect(() => {
    loadRecords()
  }, [loadRecords])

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
                {/* 아래 썸네일 대신 여기서 카메라 선택 */}
                <select
                  className="select cctv-view__select mono"
                  value={camera.id}
                  onChange={(e) => setCameraId(e.target.value)}
                  aria-label="카메라 선택"
                >
                  {cameras.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.id}
                    </option>
                  ))}
                </select>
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

          {/* 입구·출구 번호판 인식 카메라 (영상 → Spring → 번호판 서버) */}
          <div className="cctv-gates">
            <PlateVideoCard direction="entry" title="입차 번호판 인식" cameraId="IN CAM 01" src="/videos/lpr_entry.mp4" onSaved={loadRecords} autoStart={false} />
            <PlateVideoCard direction="exit" title="출차 번호판 인식" cameraId="OUT CAM 01" src="/videos/lpr_exit.mp4" onSaved={loadRecords} autoStart={false} />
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

          <Card title="입출차 기록">
            {records === null ? (
              <p className="empty">불러오는 중…</p>
            ) : records.length === 0 ? (
              <p className="empty">최근 입출차 기록이 없습니다.</p>
            ) : (
              <ul className="gate-log">
                {records.map((r) => {
                  const st = RECORD_STATUS[r.status] ?? RECORD_STATUS.NEEDS_CHECK
                  const pay = r.exitTime ? PAY_STATE[r.paymentState] : null // 출차한 기록만 정산 표시
                  return (
                    <li key={r.recordId} className="gate-log__row">
                      <span className="plate">{prettyPlate(r.plateNumber)}</span>
                      <span className="gate-log__time mono">
                        {hhmm(r.entryTime)} → {r.exitTime ? hhmm(r.exitTime) : '주차 중'}
                      </span>
                      <span className={`chip ${st.className} gate-log__status`}>{st.label}</span>
                      {pay && (
                        <span className={`chip ${pay.className}`} title={r.feeAmount != null ? `${r.feeAmount.toLocaleString()}원` : undefined}>
                          {pay.label}
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  )
}


export default CctvPage
