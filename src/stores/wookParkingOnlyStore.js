import { notifyParkingOccupancyChanged } from '../api/wookParkingApi.js'
import { createWookParkingOnlyStore } from './wookParkingOnlyStoreCore.js'

export { createWookParkingOnlyStore }

export const wookParkingOnlyStore = createWookParkingOnlyStore({
  onOccupancyChanged: notifyParkingOccupancyChanged,
})

export const resetWookParkingOnlyStore = () => wookParkingOnlyStore.reset()
