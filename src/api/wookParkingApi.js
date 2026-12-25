import client from './client.js'
import { getManagedFloors, getManagedZones, getZoneLayout } from './wookParkingManagementApi.js'

const BRANCH_ID = 1
const parkingApi = { baseURL: import.meta.env.VITE_WOOK_MANAGEMENT_API_URL || '/wook-api' }
export const PARKING_FLOORS_CHANGED = 'parking-floors-changed'
export const PARKING_OCCUPANCY_CHANGED = 'parking-occupancy-changed'

function notifyParkingFloorsChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PARKING_FLOORS_CHANGED))
  }
}

export function notifyParkingOccupancyChanged(detail = null) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PARKING_OCCUPANCY_CHANGED, { detail }))
    window.dispatchEvent(new Event('parking-changed'))
  }
}

export async function getParkingFloors(signal) {
  return getManagedFloors({ signal })
}

export async function createParkingFloor(order) {
  const { data } = await client.post('/post_floor', {
    branchId: BRANCH_ID,
    floorName: `B${order}`,
    floorOrder: -order,
  }, parkingApi)
  notifyParkingFloorsChanged()
  return data
}

export async function updateParkingFloor(floorId, changes) {
  const { data } = await client.patch('/patch_floor', changes, { ...parkingApi, params: { floorId } })
  notifyParkingFloorsChanged()
  return data
}

export async function setParkingFloorActive(floorId, active) {
  const { data } = await client.patch('/active_floor', { active }, { ...parkingApi, params: { floorId } })
  notifyParkingFloorsChanged()
  return data
}

export async function getParkingZones(floorId, signal) {
  return getManagedZones(floorId, { signal })
}

export async function createParkingZone(floorId, zoneName) {
  const { data } = await client.post('/post_zone', { floorId, zoneName }, parkingApi)
  return data
}

export async function updateParkingZone(zoneId, changes) {
  const { data } = await client.patch('/patch_zone', changes, { ...parkingApi, params: { zoneId } })
  return data
}

export async function setParkingZoneActive(zoneId, active) {
  const { data } = await client.patch('/active_zone', { active }, { ...parkingApi, params: { zoneId } })
  return data
}

export async function getParkingSeats(zoneId, signal) {
  const layout = await getZoneLayout(zoneId, { signal })
  return layout.seats.map((seat) => ({
    ...seat,
    plateNumber: seat.openRecordSummary?.plateNumber ?? null,
    recordId: seat.openRecordSummary?.recordId ?? null,
  }))
}

export async function getSavedParkingSeats(floorName, zoneName) {
  const { data } = await client.get('/parking/seats/recognized', {
    ...parkingApi,
    params: { branchId: BRANCH_ID, floorName, zoneName },
  })
  return data
}

export async function saveRecognizedParkingSeats(floorName, zoneName, seatNos) {
  const { data } = await client.post('/parking/seats/recognized', {
    branchId: BRANCH_ID,
    floorName,
    floorOrder: -Number(floorName.slice(1)),
    zoneName,
    seatNos,
  }, parkingApi)
  notifyParkingFloorsChanged()
  return data
}

export async function updateParkingSeat(seatId, seatType) {
  const { data } = await client.patch('/patch_seats', { seatType }, { ...parkingApi, params: { seatId } })
  return data
}

export async function setParkingSeatActive(seatId, active) {
  const { data } = await client.patch('/active_seats', { active }, { ...parkingApi, params: { seatId } })
  return data
}
