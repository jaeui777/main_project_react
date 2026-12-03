import { Fragment, useState } from 'react'
import PageHeader from '../components/common/PageHeader.jsx'
import Segmented from '../components/common/Segmented.jsx'
import Card from '../components/common/Card.jsx'
import CameraView from '../components/parking/CameraView.jsx'
import { useToast } from '../components/common/toastContext.js'
import { getCameras } from '../data/parkingData.js'
import {
  AUTO_REQUEST_MINUTES,
  SELF_MOVE_RATE,
  STAGES,
  TODAY_SUMMARY,
  VIOLATIONS,
} from '../data/violationData.js'
import './ViolationPage.css'

const TABS = [
  { value: 'open', label: '진행 중' },
  { value: 'all', label: '오늘 전체' },
  { value: 'done', label: '처리 완료' },
]

// 현재 단계 → 상세 카드 오른쪽 위 상태 표시
const STAGE_BADGE = {
  접수: { text: '이동 요청 대기', className: 'chip--red' },
  '이동 요청': { text: '자진 이동 대기', className: 'chip--amber' },
  '단속 요청': { text: '단속 진행 중', className: 'chip--red' },
  완료: { text: '처리 완료', className: 'chip--green' },
}

// 현재 단계 → 앞으로 남은 절차 (타임라인의 빈 동그라미)
const PENDING_STEPS = {
  접수: [`${AUTO_REQUEST_MINUTES}분 경과 시 이동 요청 알림 발송`, '미이동 시 단속 요청 대기'],
  '이동 요청': ['미이동 시 단속 요청 대기'],
  '단속 요청': ['현장 단속 결과 대기'],
  완료: [],
}

function nowTime() {
  const date = new Date()
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

function ViolationPage() {
  const showToast = useToast()
  const [tab, setTab] = useState('all')
  const [items, setItems] = useState(VIOLATIONS) // TODO: API 연동 시 서버 목록으로 교체
  const [selectedId, setSelectedId] = useState('V-0412')

  const visible = items.filter((item) => {
    if (tab === 'open') return item.stage !== '완료'
    if (tab === 'done') return item.stage === '완료'
    return true
  })
  const selected = visible.find((item) => item.id === selectedId) ?? visible[0] ?? null

  // 처리 단계 변경 + 타임라인 기록 추가
  const moveStage = (id, stage, text, message) => {
    setItems((list) =>
      list.map((item) =>
        item.id === id ? { ...item, stage, events: [...item.events, { time: nowTime(), text }] } : item,
      ),
    )
    showToast(message)
  }

  return (
    <>
      <PageHeader title="위반 주차" subtitle={`주차면 외 주차 자동 감지 · ${AUTO_REQUEST_MINUTES}분 경과 시 이동 요청`}>
        <Segmented label="목록 필터" options={TABS} value={tab} onChange={setTab} />
      </PageHeader>

      <div className="page-body vio">
        <Card className="vio-table-card">
          <table className="vio-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>유형 · 위치</th>
                <th>차량</th>
                <th>감지</th>
                <th>경과</th>
                <th>조치 단계</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => {
                const open = item.stage !== '완료'
                return (
                  <tr
                    key={item.id}
                    className={item.id === selected?.id ? 'is-selected' : ''}
                    onClick={() => setSelectedId(item.id)}
                  >
                    <td className="mono vio-table__id">{item.id}</td>
                    <td>
                      <div className="vio-table__type">{item.type}</div>
                      <div className="vio-table__where">
                        {item.floorId} {item.zone}구역 · {item.camera}
                      </div>
                    </td>
                    <td>
                      <span className="plate">{item.plate}</span>
                      {item.repeat && <div className="vio-table__repeat">{item.repeat}</div>}
                    </td>
                    <td className="mono">{item.detectedAt}</td>
                    <td className={`vio-table__elapsed ${open && item.elapsedMin >= AUTO_REQUEST_MINUTES ? 'is-late' : ''}`}>
                      {item.elapsedMin}분
                    </td>
                    <td>
                      <StageFlow current={item.stage} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {visible.length === 0 && <p className="empty">해당하는 위반 건이 없습니다.</p>}
        </Card>

        <div className="vio-side">
          {selected && <ViolationDetail item={selected} onMove={moveStage} />}

          <Card title="오늘 요약">
            <div className="kv">
              {TODAY_SUMMARY.map((row) => (
                <div key={row.label} className="kv__row">
                  <span className="kv__key">{row.label}</span>
                  <span className="kv__value">{row.value}</span>
                </div>
              ))}
            </div>
            <p className="vio-rate">
              알림 후 자진 이동률 <strong>{SELF_MOVE_RATE}%</strong>
            </p>
          </Card>
        </div>
      </div>
    </>
  )
}

// 접수 → 이동 요청 → 단속 요청 → 완료 (현재 단계만 색칠)
function StageFlow({ current }) {
  return (
    <div className="vio-stages">
      {STAGES.map((stage, index) => {
        let className = 'chip--outline'
        if (stage === current) {
          if (stage === '단속 요청') className = 'chip--solid-red'
          else if (stage === '완료') className = 'chip--green'
          else className = 'chip--dark'
        }
        return (
          <Fragment key={stage}>
            {index > 0 && <span className="vio-stages__dash" />}
            <span className={`chip ${className}`}>{stage}</span>
          </Fragment>
        )
      })}
    </div>
  )
}

function ViolationDetail({ item, onMove }) {
  const camera = getCameras(item.floorId).find((cam) => cam.id === item.camera)
  const showAisleBox = item.stage !== '완료' && item.type !== '장애인 구역 무자격'
  const badge = STAGE_BADGE[item.stage]

  return (
    <Card>
      <div className="vio-detail__head">
        <strong className="mono">{item.id}</strong>
        <span className={`chip ${badge.className}`}>{badge.text}</span>
      </div>

      {camera && (
        <CameraView
          camera={camera}
          size="small"
          alert={showAisleBox ? { label: item.type, confidence: item.confidence } : undefined}
        />
      )}

      <ul className="vio-timeline">
        {item.events.map((event) => (
          <li key={`${event.time}-${event.text}`} className="vio-timeline__row">
            <i className="vio-timeline__dot" />
            <span className="vio-timeline__time mono">{event.time}</span>
            <span>{event.text}</span>
          </li>
        ))}
        {PENDING_STEPS[item.stage].map((step, index, steps) => (
          <li key={step} className="vio-timeline__row is-pending">
            <i className="vio-timeline__dot" />
            <span className="vio-timeline__time mono">–</span>
            <span className={index === steps.length - 1 && item.stage !== '단속 요청' ? 'vio-timeline__warn' : ''}>
              {step}
            </span>
          </li>
        ))}
      </ul>

      <div className="vio-actions">
        {item.stage === '접수' && (
          <>
            <button
              type="button"
              className="btn"
              onClick={() =>
                onMove(item.id, '이동 요청', '이동 요청 알림 발송 (관리자)', `${item.plate} 차량에 이동 요청 알림을 보냈습니다.`)
              }
            >
              이동 요청 발송
            </button>
            <button
              type="button"
              className="btn btn--red"
              onClick={() => onMove(item.id, '단속 요청', '단속 요청 접수 (관리자)', `${item.id} 단속 요청을 접수했습니다.`)}
            >
              지금 단속 요청
            </button>
          </>
        )}
        {item.stage === '이동 요청' && (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => onMove(item.id, '완료', '자진 이동 확인 · 처리 완료', `${item.id} 처리 완료로 변경했습니다.`)}
            >
              이동 확인 · 완료
            </button>
            <button
              type="button"
              className="btn btn--red"
              onClick={() => onMove(item.id, '단속 요청', '단속 요청 접수 (관리자)', `${item.id} 단속 요청을 접수했습니다.`)}
            >
              지금 단속 요청
            </button>
          </>
        )}
        {item.stage === '단속 요청' && (
          <button
            type="button"
            className="btn btn--dark vio-actions__full"
            onClick={() => onMove(item.id, '완료', '현장 단속 완료', `${item.id} 단속 완료로 변경했습니다.`)}
          >
            단속 완료 처리
          </button>
        )}
        {item.stage === '완료' && <p className="vio-actions__done">처리가 끝난 위반입니다.</p>}
      </div>
    </Card>
  )
}

export default ViolationPage
