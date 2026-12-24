import client, { redirectToLogin } from './client.js'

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

// 한 대씩 기록하기 1단계: 영상 인식만 (DB 저장 안 함)
// 응답: { direction, recognition: { 차량수, 차량목록: [...] }, saved: [] }
export async function recognizePlateVideoOnly(direction, file) {
    const form = new FormData()
    form.append('file', file)
    const { data } = await client.post(`/api/plate/${direction}/recognize`, form, { timeout: 180000 })
    return data
}

// 한 대씩 기록하기 2단계: 차가 지나간 순간 그 차 한 대만 주차 기록으로 저장
// car: 인식 결과의 차량목록 중 한 대 → 응답: [{ order, plateNumber, result, recordId }]
export async function savePlateCar(direction, car) {
    const { data } = await client.post(`/api/plate/${direction}/save`, { 차량목록: [car] })
    return data
}

// 실시간 인식: 차 한 대가 확정될 때마다 onCar(car)를 바로 호출
// 번호판 서버(Python, /plate/video/stream)에서 직접 받음 → 중간에서 모였다가 한꺼번에 오는 문제 없음
//   (번호판 서버에 못 붙으면 Spring /api/plate/{방향}/stream 으로 다시 시도, 저장은 항상 Spring /save)
// car: { 종류: '차량', 순서, 번호판, 상태, 표수, 읽은장수, 처음초, 마지막초 }
// signal: AbortController.signal (화면을 닫으면 요청 중단 → 번호판 서버 분석도 멈춤)
// 영상이 끝까지 분석되면 resolve, 실패하면 reject (error.stage: 'connect' 이면 아직 차를 하나도 못 받은 상태)
const PLATE_API_URL = import.meta.env.VITE_PLATE_API_URL ?? 'http://127.0.0.1:8000'

async function openStream(url, file, signal, withCookie) {
    const form = new FormData()
    form.append('file', file)
    let res
    try {
        res = await fetch(url, {
            method: 'POST',
            body: form,
            credentials: withCookie ? 'include' : 'omit',
            signal,
        })
    } catch (error) {
        error.stage = 'connect'
        throw error
    }
    if (withCookie && res.status === 401) redirectToLogin()
    if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null)
        const error = new Error(body?.message ?? body?.detail ?? '실시간 인식을 시작할 수 없습니다.')
        error.stage = 'connect'
        throw error
    }
    return res
}

export async function streamPlateVideo(direction, file, onCar, signal) {
    let res
    try {
        res = await openStream(`${PLATE_API_URL}/plate/video/stream`, file, signal, false)
    } catch (error) {
        if (error?.name === 'AbortError') throw error
        res = await openStream(`${import.meta.env.VITE_API_URL ?? ''}/api/plate/${direction}/stream`, file, signal, true)
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const handle = (line) => {
        if (!line.trim()) return
        const event = JSON.parse(line)
        if (event.종류 === '오류') throw new Error(event.메시지 ?? '영상 분석 중 오류가 났어요.')
        if (event.종류 === '차량') onCar(event)
    }
    for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() // 아직 끝나지 않은 마지막 줄은 남겨 둠
        lines.forEach(handle)
    }
    handle(buffer + decoder.decode())
}

// 관리자 지점의 최근 주차 기록 (기본 최근 7일, 최근 입차 순)
// [{ recordId, plateNumber, entryTime, exitTime, status }, ...]
export async function getRecentRecords() {
    const { data } = await client.get('/get_recordAll')
    return data
}
