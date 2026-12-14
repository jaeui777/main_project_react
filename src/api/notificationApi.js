import client from './client.js'

// 주차 기록이 바뀌었을 때 다른 화면에 알리는 브라우저 이벤트 이름
// (서버 SSE 'parking' 신호를 받으면 NotificationProvider가 발생시킴)
export const PARKING_CHANGED = 'parking-changed'

// 내 알림 목록 (최근 50개) + 안 읽은 개수 → { unreadCount, notifications }
export async function getNotifications() {
    const { data } = await client.get('/get_notificationAll')
    return data
}

// 알림 하나 읽음
export async function readNotification(notificationId) {
    const { data } = await client.patch('/patch_notificationRead', null, { params: { notificationId } })
    return data
}

// 내 알림 모두 읽음
export async function readAllNotifications() {
    await client.patch('/patch_notificationReadAll')
}

// 테스트 알림 보내기 (내 지점 관리자 모두에게)
export async function sendTestNotification() {
    await client.post('/post_testNotification')
}

// 실시간 알림 연결 (SSE)
// 브라우저 기본 EventSource는 Authorization 헤더를 못 붙여서 fetch로 직접 읽음
// - 이벤트가 올 때마다 onEvent(이벤트 이름, data 문자열) 호출
// - 서버가 연결을 끝내면(시간 초과 등) 정상 종료(resolve)
// - 연결 실패면 error.status 에 상태 코드를 담아 오류(reject)
export async function openNotificationStream(onEvent, signal) {
    const response = await fetch(`${import.meta.env.VITE_API_URL}/subscribe_notification`, {
        headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${localStorage.getItem('token')}`,
        },
        signal, // 화면을 떠날 때 연결 끊기용
    })
    if (!response.ok) {
        const error = new Error('알림 연결에 실패했습니다.')
        error.status = response.status
        throw error
    }

    // 응답을 조금씩 읽어서 글자로 바꿈
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    while (true) {
        const { value, done } = await reader.read()
        if (done) return // 서버가 연결을 끝냄

        buffer += value.replaceAll('\r\n', '\n')
        // 이벤트 하나는 빈 줄(\n\n)로 끝남. 한 번에 여러 개가 오거나 반쯤 잘려 올 수 있어서 완성된 것만 꺼냄
        let end = buffer.indexOf('\n\n')
        while (end >= 0) {
            const event = parseEvent(buffer.slice(0, end))
            buffer = buffer.slice(end + 2)
            if (event) onEvent(event.name, event.data)
            end = buffer.indexOf('\n\n')
        }
    }
}

// "event:notification\ndata:{...}" → { name: 'notification', data: '{...}' }
// ":ping" 같은 주석(하트비트)만 있으면 null
function parseEvent(block) {
    let name = 'message'
    const data = []
    for (const line of block.split('\n')) {
        if (line.startsWith('event:')) name = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    return data.length > 0 ? { name, data: data.join('\n') } : null
}