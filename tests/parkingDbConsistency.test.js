import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers'
import { buildCurrentSeatStates } from '../src/utils/parkingCurrentState.js'
import { startParkingDbSync } from '../src/utils/parkingDbSync.js'
import { composeParkingOnlySeats } from '../src/pages/wookParkingOnlyState.js'
import { createWookParkingOnlyStore } from '../src/stores/wookParkingOnlyStoreCore.js'
import { createWookLiveAnalysisStore } from '../src/stores/wookLiveAnalysisStoreCore.js'

test('현재 DB가 비었거나 다른 차량이면 이전 출차 분석이 점유·번호판을 덮지 않는다', () => {
  const seats = buildCurrentSeatStates({
    zoneSeats: [
      { seatId: 1, occupancyStatus: 'EMPTY' },
      { seatId: 2, occupancyStatus: 'OCCUPIED', openRecordSummary: { recordId: 22, plateNumber: '새 차량' } },
      { seatId: 3 },
    ],
    initialSnapshot: { seats: [{ seatId: 1, occupancyStatus: 'OCCUPIED', plateNumber: '옛 차량' }] },
    logs: [
      { originSeatId: 1, recordId: 11, plateNumber: '옛 차량', applyStatus: 'UNDONE' },
      { originSeatId: 2, recordId: 12, plateNumber: '옛 차량', applyStatus: 'SAVING' },
      { originSeatId: 99, recordId: 99, applyStatus: 'SAVED' },
    ],
  })
  assert.equal(seats.length, 3)
  assert.equal(seats[0].dbOccupancyStatus, 'EMPTY')
  assert.equal(seats[0].plateNumber, null)
  assert.equal(seats[1].plateNumber, '새 차량')
  assert.equal(seats[1].recordId, 22)
  assert.equal(seats[1].departurePending, false)
  assert.equal(seats[2].dbOccupancyStatus, 'UNKNOWN')
  assert.deepEqual(buildCurrentSeatStates({ initialSnapshot: { seats: [{ seatId: 1 }] } }), [])
})

test('진입·변경 이벤트·포커스·주기 조회를 직렬화하고 화면 이탈 후 중단한다', async () => {
  const target = new EventTarget()
  const visibilityTarget = new EventTarget()
  visibilityTarget.visibilityState = 'visible'
  let finish
  let calls = 0
  const timers = new Map()
  let nextTimer = 0
  const stop = startParkingDbSync(() => {
    calls += 1
    return new Promise((resolve) => { finish = resolve })
  }, {
    target, visibilityTarget,
    setTimer: (cb) => { timers.set(++nextTimer, cb); return nextTimer },
    clearTimer: (id) => timers.delete(id),
  })
  assert.equal(calls, 1)
  target.dispatchEvent(new Event('parking-changed'))
  target.dispatchEvent(new Event('parking-occupancy-changed'))
  assert.equal(calls, 1)
  finish()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 2)
  finish()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(timers.size, 1)
  target.dispatchEvent(new Event('focus'))
  assert.equal(calls, 3)
  assert.equal(timers.size, 0)
  stop()
  finish()
  await new Promise((resolve) => setImmediate(resolve))
  target.dispatchEvent(new Event('parking-changed'))
  visibilityTarget.dispatchEvent(new Event('visibilitychange'))
  assert.equal(calls, 3)
  assert.equal(timers.size, 0)
})

test('주차하기 화면은 서버 UNKNOWN 상태를 EMPTY로 임시 치환하지 않고 실제 값을 그대로 표시한다', () => {
  const composed = composeParkingOnlySeats({
    seats: [
      { seatId: 1, seatNo: 'A-01', active: true, occupancyStatus: 'EMPTY' },
      { seatId: 2, seatNo: 'A-02', active: true, occupancyStatus: 'OCCUPIED' },
      { seatId: 3, seatNo: 'A-03', active: true, occupancyStatus: 'UNKNOWN' },
      { seatId: 4, seatNo: 'A-04', active: true },
    ],
    occupiedSeatIds: [2],
    occupiedRecords: [{ seatId: 2, plateNumber: '12가3456' }],
  })
  assert.equal(composed.find((s) => s.seatId === 1).dbState, 'EMPTY')
  assert.equal(composed.find((s) => s.seatId === 1).cardLabel, '빈자리')
  assert.equal(composed.find((s) => s.seatId === 2).dbState, 'OCCUPIED')
  assert.equal(composed.find((s) => s.seatId === 2).cardLabel, '12가3456')
  assert.equal(composed.find((s) => s.seatId === 3).dbState, 'UNKNOWN')
  assert.equal(composed.find((s) => s.seatId === 3).cardLabel, '점유 미확인')
  assert.equal(composed.find((s) => s.seatId === 4).dbState, 'UNKNOWN')
  assert.equal(composed.find((s) => s.seatId === 4).cardLabel, '점유 미확인')
})

test('주차하기·실시간 분석 저장 후 최신 DB 주차면을 재조회하고 관련 화면 점유 변경 알림을 발행한다', async () => {
  // 1) 주차하기 저장 후 loadSeats 재조회 + onOccupancyChanged 발행
  let parkingSeatsQueries = 0
  let parkingSaved = false
  const parkingNotifications = []
  const parkingStore = createWookParkingOnlyStore({
    getParkingOnlyFloors: async () => [{ floorId: 10, floorName: 'B1', active: true }],
    getParkingOnlyZones: async () => [{ zoneId: 20, zoneName: 'A', active: true }],
    getParkingOnlySeats: async () => {
      parkingSeatsQueries += 1
      return {
        seats: [{ seatId: 101, seatNo: 'A-01', active: true, occupancyStatus: parkingSaved ? 'OCCUPIED' : 'EMPTY' }],
        occupiedSeatIds: parkingSaved ? [101] : [],
        occupiedRecords: parkingSaved ? [{ seatId: 101, plateNumber: '12가3456', recordId: 55 }] : [],
      }
    },
    getLatestParkingOnlySession: async () => ({
      sessionId: 'po-1',
      branchId: 1,
      floorId: 10,
      zoneId: 20,
      status: 'COMPLETED',
      results: [{ analysisVehicleId: 'AV-1', seatId: 101, seatNo: 'A-01', parkingStatus: 'PARKED', saveBlocked: false }],
    }),
    saveParkingOnlyResult: async () => {
      parkingSaved = true
      return {
        recordId: 55,
        seatId: 101,
        vehicleId: 7,
        plateNumber: '12가3456',
        entryTime: '2026-12-25T23:00:00',
        status: 'PARKED',
      }
    },
    onOccupancyChanged: (detail) => { parkingNotifications.push(detail) },
  })

  await parkingStore.syncWithServer({ adminId: 1, adminBranchId: 1, branchId: '1' })
  await parkingStore.loadSeats('1', '10', '20', { force: true })
  const beforeSaveQueries = parkingSeatsQueries
  parkingStore.changeRowField('AV-1', 'plateNumber', '12가3456')
  parkingStore.changeRowField('AV-1', 'entryTime', '2026-12-25T23:00')
  await parkingStore.saveRow(parkingStore.getSnapshot().session.results[0])
  assert.ok(parkingSeatsQueries > beforeSaveQueries)
  assert.equal(parkingNotifications.length, 1)
  assert.equal(parkingNotifications[0].seatId, 101)

  // 2) 실시간 분석 저장 후 loadZoneSeats 재조회 + onOccupancyChanged 발행
  let liveSeatQueries = 0
  const liveNotifications = []
  const liveStore = createWookLiveAnalysisStore({
    getParkingSeats: async () => {
      liveSeatQueries += 1
      return [{ seatId: 101, seatNo: 'A-01', active: true, occupancyStatus: 'OCCUPIED' }]
    },
    getLatestLiveAnalysisSession: async () => ({
      sessionId: 'live-1',
      status: 'COMPLETED',
      branchId: '1',
      floorId: '10',
      zoneId: '20',
      mediaUrl: '/api/admin/wook-live-analysis/v1/sessions/live-1/media/parking',
      timelineUrl: '/api/admin/wook-live-analysis/v1/sessions/live-1/timeline',
      durationMs: 5000,
      resultRows: [{
        analysisVehicleId: 'AV-1',
        trackId: '3',
        plate: '12가3456',
        ocrStatus: 'OK',
        matchStatus: 'MATCHED',
        parkingStatus: 'PARKED',
        seatIds: ['101'],
        seatNos: ['A-01'],
        version: 1,
        canSave: true,
        saveStatus: null,
        record: null,
      }],
    }),
    getLiveAnalysisTimeline: async () => ({ session_id: 'live-1', duration_ms: 5000, frames: [], events: [] }),
    saveLiveAnalysisVehicle: async () => ({
      sessionId: 'live-1',
      analysisVehicleId: 'AV-1',
      version: 2,
      record: { recordId: 99, seatId: 101, plateNumber: '12가3456', entryTime: '2026-12-25T23:00:00', status: 'PARKED' },
    }),
    onOccupancyChanged: (detail) => { liveNotifications.push(detail) },
  })

  await liveStore.syncWithServer({ adminId: 1, branchId: 1 })
  const beforeLiveSave = liveSeatQueries
  liveStore.updateRowDraft('AV-1', 'entryTime', '2026-12-25T23:00')
  await liveStore.saveVehicleRow('AV-1')
  assert.ok(liveSeatQueries > beforeLiveSave)
  assert.equal(liveNotifications.length, 1)
  assert.equal(liveNotifications[0].seatId, 101)
})
