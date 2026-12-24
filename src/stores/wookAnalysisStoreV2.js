import { getParkingSeats, notifyParkingOccupancyChanged } from '../api/wookParkingApi.js'
import { createWookAnalysisStore } from './wookAnalysisStoreCore.js'

export { createWookAnalysisStore }

export const wookAnalysisStore = createWookAnalysisStore({
  getParkingSeats,
  notifyParkingOccupancyChanged,
})

export const resetWookAnalysisStore = () => wookAnalysisStore.reset()
