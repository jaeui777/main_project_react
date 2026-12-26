import { getParkingSeats, notifyParkingOccupancyChanged } from '../api/wookParkingApi.js'
import { createWookLiveAnalysisStore } from './wookLiveAnalysisStoreCore.js'

export { createWookLiveAnalysisStore }

export const wookLiveAnalysisStore = createWookLiveAnalysisStore({
  getParkingSeats,
  onOccupancyChanged: notifyParkingOccupancyChanged,
})

export const resetWookLiveAnalysisStore = () => wookLiveAnalysisStore.reset()
