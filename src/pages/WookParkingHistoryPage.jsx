import { useEffect, useRef, useState } from 'react'
import {
  describeWookParkingError,
  getManagedFloors,
  getManagedZones,
  getParkingHistory,
  WookParkingApiError,
} from '../api/wookParkingManagementApi.js'
import Card from '../components/common/Card.jsx'
import PageHeader from '../components/common/PageHeader.jsx'
import {
  defaultHistoryDateRange,
  formatHistoryDuration,
  formatHistoryExitType,
  formatHistoryLocation,
  formatHistoryStatus,
  formatSeoulDateTime,
  sortManagedFloors,
} from '../hooks/useWookParkingManagement.js'
import './WookParkingHistoryPage.css'

const PAGE_SIZE_OPTIONS = [20, 50, 100]

export function WookParkingHistoryTable({ state, onRetry, onPageChange }) {
  if (state.status === 'loading' && state.items.length === 0) {
    return <p className="wph-empty" role="status">주차 기록을 불러오는 중…</p>
  }

  if (state.status === 'forbidden') {
    return (
      <div className="wph-alert" role="alert">
        <strong>조회 권한 없음:</strong> {state.error || '주차 현황 로그를 조회할 권한이 없습니다.'}
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="wph-alert" role="alert">
        <span>주차 기록 조회에 실패했습니다. {state.error}</span>{' '}
        <button type="button" className="wph-link" onClick={onRetry}>다시 시도</button>
      </div>
    )
  }

  if (state.items.length === 0) {
    return <p className="wph-empty">조회 조건에 해당하는 DB 주차 기록이 없습니다.</p>
  }

  const totalPages = Math.max(1, state.totalPages || Math.ceil((state.totalElements || 0) / (state.size || 20)))

  return (
    <div className="wph-results">
      <div className="wph-summary">
        <span>총 <strong>{state.totalElements}건</strong> (페이지 {state.page + 1} / {totalPages})</span>
        {state.status === 'loading' && <span className="wph-hint" role="status">갱신 중…</span>}
      </div>

      <div className="wph-tablewrap">
        <table className="wph-table">
          <thead>
            <tr>
              <th>기록 ID</th>
              <th>차량번호</th>
              <th>지점 / 층 / 구역 / 면</th>
              <th>입차 시각</th>
              <th>출차 시각</th>
              <th>주차 시간</th>
              <th>현재 상태</th>
              <th>출차 구분 / 강제 출차 상세</th>
            </tr>
          </thead>
          <tbody>
            {state.items.map((item) => {
              const statusInfo = formatHistoryStatus(item.status)
              const exitInfo = formatHistoryExitType(item.exitType)
              const isForced = String(item.exitType ?? '').toUpperCase() === 'ADMIN_FORCE_EXIT'

              return (
                <tr key={item.recordId}>
                  <td className="wph-mono">{item.recordId}</td>
                  <td><strong className="wph-mono">{item.plateNumber ?? '-'}</strong></td>
                  <td>{formatHistoryLocation(item)}</td>
                  <td className="wph-mono">{formatSeoulDateTime(item.entryTime)}</td>
                  <td className="wph-mono">{item.exitTime ? formatSeoulDateTime(item.exitTime) : '-'}</td>
                  <td>{formatHistoryDuration(item.durationSeconds)}</td>
                  <td>
                    <span className={`wph-pill wph-pill--${statusInfo.tone}`}>{statusInfo.label}</span>
                  </td>
                  <td>
                    <span className={`wph-pill wph-pill--${exitInfo.tone}`}>{exitInfo.label}</span>
                    {isForced && (
                      <dl className="wph-forced-detail">
                        <div><dt>처리 관리자</dt><dd>{item.forcedExitAdminName || '-'}</dd></div>
                        <div><dt>사유</dt><dd>{item.forcedExitReason || '-'}</dd></div>
                        <div><dt>처리 시각</dt><dd className="wph-mono">{formatSeoulDateTime(item.forcedExitAt)}</dd></div>
                      </dl>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="wph-pagination">
          <button
            type="button"
            className="btn btn--sm"
            disabled={state.status === 'loading' || state.page <= 0}
            onClick={() => onPageChange(state.page - 1)}
          >
            이전 페이지
          </button>
          <span className="wph-hint">{state.page + 1} / {totalPages} 페이지</span>
          <button
            type="button"
            className="btn btn--sm"
            disabled={state.status === 'loading' || state.page + 1 >= totalPages}
            onClick={() => onPageChange(state.page + 1)}
          >
            다음 페이지
          </button>
        </div>
      )}
    </div>
  )
}

export default function WookParkingHistoryPage() {
  const [defaultRange] = useState(() => defaultHistoryDateRange())
  const [filters, setFilters] = useState({
    from: defaultRange.from,
    to: defaultRange.to,
    keyword: '',
    floorId: '',
    zoneId: '',
    status: '',
    forcedOnly: false,
    size: 20,
  })
  const [keywordInput, setKeywordInput] = useState('')
  const [page, setPage] = useState(0)
  const [reloadTick, setReloadTick] = useState(0)

  const [floors, setFloors] = useState([])
  const [zones, setZones] = useState([])
  const [historyState, setHistoryState] = useState({
    status: 'loading', // loading | loaded | error | forbidden
    items: [],
    page: 0,
    size: 20,
    totalElements: 0,
    totalPages: 0,
    error: '',
  })

  const historySeqRef = useRef(0)
  const zonesSeqRef = useRef(0)

  // 필터용 층 목록 조회
  useEffect(() => {
    const controller = new AbortController()
    getManagedFloors({ signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted) setFloors(sortManagedFloors(items))
      })
      .catch(() => {
        // 층 목록 필터 실패 시에도 전체 이력 조회는 유지
      })
    return () => controller.abort()
  }, [])

  // 층 선택 시 구역 목록 조회
  useEffect(() => {
    if (!filters.floorId) return undefined
    const controller = new AbortController()
    const reqId = ++zonesSeqRef.current
    getManagedZones(filters.floorId, { signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted && reqId === zonesSeqRef.current) setZones(items)
      })
      .catch(() => {
        if (!controller.signal.aborted && reqId === zonesSeqRef.current) setZones([])
      })
    return () => controller.abort()
  }, [filters.floorId])

  // 서버 페이지네이션 주차 현황 이력 조회 (늦게 도착한 이전 필터 응답 차단)
  useEffect(() => {
    const controller = new AbortController()
    const reqId = ++historySeqRef.current

    getParkingHistory({ ...filters, page }, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted || reqId !== historySeqRef.current) return
        setHistoryState({
          status: 'loaded',
          items: data.items,
          page: data.page,
          size: data.size,
          totalElements: data.totalElements,
          totalPages: data.totalPages,
          error: '',
        })
      })
      .catch((error) => {
        if (controller.signal.aborted || reqId !== historySeqRef.current) return
        const isForbidden = error instanceof WookParkingApiError && error.status === 403
        setHistoryState((prev) => ({
          ...prev,
          status: isForbidden ? 'forbidden' : 'error',
          items: isForbidden ? [] : prev.items,
          error: describeWookParkingError(error),
        }))
      })

    return () => controller.abort()
  }, [filters, page, reloadTick])

  function updateFilter(patch) {
    setPage(0)
    setFilters((prev) => ({ ...prev, ...patch }))
    setHistoryState((prev) => ({ ...prev, status: 'loading', error: '' }))
  }

  function handleSearchSubmit(event) {
    event.preventDefault()
    updateFilter({ keyword: keywordInput.trim() })
  }

  function handleReset() {
    const freshRange = defaultHistoryDateRange()
    setKeywordInput('')
    setZones([])
    setPage(0)
    setFilters({
      from: freshRange.from,
      to: freshRange.to,
      keyword: '',
      floorId: '',
      zoneId: '',
      status: '',
      forcedOnly: false,
      size: 20,
    })
    setHistoryState((prev) => ({ ...prev, status: 'loading', error: '' }))
  }

  return (
    <>
      <PageHeader
        title="주차 현황 확인"
        subtitle="실제 DB 주차 기록을 기간·차량번호·위치·상태·강제 출차 여부로 조회하는 전용 페이지입니다."
      />

      <div className="page-body wph">
        <Card title="조회 필터">
          <form className="wph-filters" onSubmit={handleSearchSubmit}>
            <label className="wph-field">
              <span>시작일</span>
              <input
                type="date"
                value={filters.from}
                onChange={(event) => updateFilter({ from: event.target.value })}
              />
            </label>

            <label className="wph-field">
              <span>종료일</span>
              <input
                type="date"
                value={filters.to}
                onChange={(event) => updateFilter({ to: event.target.value })}
              />
            </label>

            <label className="wph-field">
              <span>차량번호</span>
              <input
                type="search"
                value={keywordInput}
                placeholder="예: 12가3456"
                onChange={(event) => setKeywordInput(event.target.value)}
              />
            </label>

            <label className="wph-field">
              <span>층</span>
              <select
                value={filters.floorId}
                onChange={(event) => {
                  const nextFloorId = event.target.value
                  if (!nextFloorId) setZones([])
                  updateFilter({ floorId: nextFloorId, zoneId: '' })
                }}
              >
                <option value="">전체 층</option>
                {floors.map((floor) => (
                  <option key={floor.floorId} value={String(floor.floorId)}>{floor.floorName}</option>
                ))}
              </select>
            </label>

            <label className="wph-field">
              <span>구역</span>
              <select
                value={filters.zoneId}
                disabled={!filters.floorId}
                onChange={(event) => updateFilter({ zoneId: event.target.value })}
              >
                <option value="">{filters.floorId ? '전체 구역' : '층을 먼저 선택'}</option>
                {zones.map((zone) => (
                  <option key={zone.zoneId} value={String(zone.zoneId)}>{zone.zoneName}</option>
                ))}
              </select>
            </label>

            <label className="wph-field">
              <span>주차 상태</span>
              <select
                value={filters.status}
                onChange={(event) => updateFilter({ status: event.target.value })}
              >
                <option value="">전체 상태</option>
                <option value="PARKED">주차 중 (PARKED)</option>
                <option value="ENTERED">입차 (ENTERED)</option>
                <option value="EXITED">출차 (EXITED)</option>
              </select>
            </label>

            <label className="wph-field">
              <span>페이지당 개수</span>
              <select
                value={String(filters.size)}
                onChange={(event) => updateFilter({ size: Math.min(100, Number(event.target.value) || 20) })}
              >
                {PAGE_SIZE_OPTIONS.map((size) => (
                  <option key={size} value={String(size)}>{size}개씩 보기</option>
                ))}
              </select>
            </label>

            <label className="wph-check">
              <input
                type="checkbox"
                checked={filters.forcedOnly}
                onChange={(event) => updateFilter({ forcedOnly: event.target.checked })}
              />
              <span>관리자 강제 출차만 보기</span>
            </label>

            <div className="wph-filter-actions">
              <button type="submit" className="btn btn--sm btn--dark">조회</button>
              <button type="button" className="btn btn--sm" onClick={handleReset}>초기화</button>
            </div>
          </form>
        </Card>

        <Card title="DB 주차 기록 목록">
          <WookParkingHistoryTable
            state={historyState}
            onRetry={() => {
              setHistoryState((prev) => ({ ...prev, status: 'loading', error: '' }))
              setReloadTick((tick) => tick + 1)
            }}
            onPageChange={(nextPage) => {
              setPage(nextPage)
              setHistoryState((prev) => ({ ...prev, status: 'loading', error: '' }))
            }}
          />
        </Card>
      </div>
    </>
  )
}
