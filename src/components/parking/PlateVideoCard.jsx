import { useEffect, useRef, useState } from 'react'
import Card from '../common/Card.jsx'
import { recognizePlateVideo } from '../../api/plateApi.js'
import { errorMessage } from '../../api/client.js'

export const STATUS = {
    OK: { label: '확정', className: 'chip--green' },
    NEEDS_CHECK: { label: '확인 필요', className: 'chip--amber' },
    NOT_FOUND: { label: '못 찾음', className: 'chip--red' },
}

// 영상마다 한 번만 서버에 요청 (화면을 다시 열거나 개발 모드에서 두 번 그려져도 재사용)
const requests = {}
// 요청을 하나씩 순서대로 보내기 (입차 카드가 먼저 그려지므로 입차 → 출차)
// 출차가 먼저 처리되면 입차 기록이 없어서 출차 저장이 안 되기 때문
let queue = Promise.resolve()

function loadRecognition(direction, src) {
    if (!requests[direction]) {
        requests[direction] = queue.then(() =>
            fetch(src)
                .then((res) => res.blob())
                .then((blob) => recognizePlateVideo(direction, new File([blob], src.split('/').pop(), { type: 'video/mp4' }))),
        )
        requests[direction].catch(() => {
            delete requests[direction] // 실패하면 다음에 다시 시도
        })
        queue = requests[direction].catch(() => {})
    }
    return requests[direction]
}

// 12가3456 → 12가 3456 (보기 좋게 한 칸 띄우기)
export function prettyPlate(plate) {
    if (!plate) return '판독 불가'
    const m = plate.match(/^(.*[가-힣])(\d{4})$/)
    return m ? `${m[1]} ${m[2]}` : plate
}

// 입구 또는 출구 번호판 인식 카메라
// 화면을 열면 자동으로 영상을 인식하고, 영상이 재생되면서 차가 지나갈 때마다 번호판이 뜸
// 인식 결과는 Spring에서 DB 주차 기록으로 저장됨 → onSaved(): 저장이 끝나면 호출 (오른쪽 입출차 기록 새로고침)
function PlateVideoCard({ direction, title, cameraId, src, onSaved }) {
    const videoRef = useRef(null)
    const [cars, setCars] = useState(null) // null: 인식 중
    const [error, setError] = useState('')
    const [time, setTime] = useState(0)
    const [retry, setRetry] = useState(0)

    useEffect(() => {
        let ignore = false
        loadRecognition(direction, src)
            .then((data) => {
                if (!ignore) setCars(data?.recognition?.차량목록 ?? [])
                onSaved?.() // DB 저장 끝 → 입출차 기록 새로 불러오기
            })
            .catch((err) => {
                if (!ignore) setError(errorMessage(err))
            })
        return () => {
            ignore = true
        }
    }, [direction, src, retry, onSaved])

    function handleRetry() {
        setError('')
        setCars(null)
        setRetry((n) => n + 1)
    }

    const list = cars ?? []
    const current = list.find((car) => time >= car.처음초 && time <= car.마지막초 + 0.5) // 지금 화면에 있는 차

    return (
        <Card className="plate-cam" title={title}>
            <div className="plate-cam__head mono">
                <i /> {cameraId} · {direction === 'entry' ? '입차' : '출차'} 차단기
                <span className="plate-cam__state">
                    {error ? '인식 실패' : cars === null ? '번호판 인식 중…' : `차량 ${list.length}대 인식`}
                </span>
            </div>

            <div className="plate-cam__screen">
                <video
                    ref={videoRef}
                    className="plate-cam__video"
                    src={src}
                    autoPlay
                    muted
                    playsInline
                    loop
                    controls
                    onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
                />
                {current && (
                    <div className="plate-cam__overlay">
                        <span className="plate">{prettyPlate(current.번호판)}</span>
                        <span className={`chip ${(STATUS[current.상태] ?? STATUS.NEEDS_CHECK).className}`}>
                            {(STATUS[current.상태] ?? STATUS.NEEDS_CHECK).label}
                        </span>
                    </div>
                )}
            </div>

            {error && (
                <p className="empty plate-cam__error">
                    {error}{' '}
                    <button type="button" className="btn btn--sm" onClick={handleRetry}>
                        다시 시도
                    </button>
                </p>
            )}
        </Card>
    )
}

export default PlateVideoCard
