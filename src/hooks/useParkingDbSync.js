import { useEffect } from 'react'
import { startParkingDbSync } from '../utils/parkingDbSync.js'

export default function useParkingDbSync(refresh) {
  useEffect(() => startParkingDbSync(refresh), [refresh])
}
