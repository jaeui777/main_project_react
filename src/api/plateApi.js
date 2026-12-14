import client from './client.js'

// 입구·출구 카메라 영상 → Spring(/api/plate/entry, exit) → 번호판 서버(8001)
// direction: 'entry' | 'exit', file: 영상 파일(File 또는 Blob)
// 응답: { direction: 'IN' | 'OUT', recognition: { 차량수, 차량목록: [{ 순서, 번호판, 상태, 표수, 읽은장수, 처음초, 마지막초 }] },
//        saved: [{ order, plateNumber, result, recordId }] }  ← DB 주차 기록에 어떻게 저장됐는지
export async function recognizePlateVideo(direction, file) {
    const form = new FormData()
    form.append('file', file)
    const { data } = await client.post(`/api/plate/${direction}`, form, { timeout: 180000 })
    return data
}

// 관리자 지점의 최근 주차 기록 (기본 최근 7일, 최근 입차 순)
// [{ recordId, plateNumber, entryTime, exitTime, status }, ...]
export async function getRecentRecords() {
    const { data } = await client.get('/get_recordAll')
    return data
}
