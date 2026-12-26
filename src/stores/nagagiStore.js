import { notifyParkingOccupancyChanged } from '../api/wookParkingApi.js'
import { createNagagiStore } from './nagagiStoreCore.js'

export { createNagagiStore } from './nagagiStoreCore.js'

/**
 * "분석하기 > 나가기" 전용 모듈 수준 singleton store.
 * 페이지 컴포넌트 unmount 이후에도 파일 업로드, 이벤트 스트림, 분석 상태를 유지한다.
 */
export const nagagiStore = createNagagiStore({
  onOccupancyChanged: (detail) => {
    notifyParkingOccupancyChanged(detail)
  },
})

export function resetNagagiStore(options) {
  nagagiStore.reset(options)
}
