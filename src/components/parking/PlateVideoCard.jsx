import { useEffect, useRef, useState } from 'react'
import Card from '../common/Card.jsx'
import { recognizePlateVideoOnly, savePlateCar, streamPlateVideo } from '../../api/plateApi.js'
import { errorMessage } from '../../api/client.js'
import { STATUS, prettyPlate } from '../../utils/plateRecognition.js'

// 기본 영상에서 이미 기록한 차 (순서 번호) → 화면을 다시 열어도 같은 차를 두 번 기록하지 않음
// 처음부터 다시 시연하려면 브라우저 새로고침
const savedDefault = { entry: new Set(), exit: new Set() }
// 첫 인식 결과가 늦어지더라도 최대 8초까지만 재생을 기다림
const START_WAIT = 8000

// 기본 영상 파일(public/videos)을 업로드용 File로 바꾸기
async function fileFromSrc(src) {
    const blob = await (await fetch(src)).blob()
    return new File([blob], src.split('/').pop(), { type: 'video/mp4' })
}

// 입구 또는 출구 번호판 인식 카메라 (실시간)
// 번호판 분석을 먼저 시작하고, 첫 결과가 오거나 최대 8초가 지나면 영상을 재생
//   → 재생 시간이 차량의 확정 시각(마지막초)에 도달하면 번호판을 표시하고 주차 기록으로 저장
//   → onSaved() (오른쪽 입출차 기록 새로고침)
// 실시간 연결이 안 되면 자동으로 예전 방식(영상 전체 인식 후, 재생 시간에 맞춰 차마다 저장)으로 바꿈
// 영상이 다시 돌 때는 차가 지나가는 시간(처음초~마지막초)에 맞춰 번호판을 띄움
// [영상 올리기]로 다른 영상을 골라 인식할 수도 있음 ([기본 영상]으로 되돌리기)
// autoStart={false}면 화면을 열어도 바로 시작하지 않고, 영상을 올리거나 [시연 영상 인식]을 눌러야 시작
//   (출차 카드: 입차하자마자 출차로 찍히지 않게, 원하는 때에 출차 처리)
function PlateVideoCard({ direction, title, cameraId, src, onSaved, autoStart = true }) {
    const [cars, setCars] = useState([]) // 지금까지 인식된 차
    const [done, setDone] = useState(false) // 영상 전체 분석이 끝났는지
    const [error, setError] = useState('')
    const [retry, setRetry] = useState(0)
    const [upload, setUpload] = useState(null) // 직접 올린 영상 { file, url }, null이면 기본 영상
    const [started, setStarted] = useState(autoStart) // 기본 영상 인식을 시작했는지
    const [log, setLog] = useState([]) // 한 대씩 기록된 결과 [{ key, plate, result, ok }]
    const [flash, setFlash] = useState(null) // 방금 확정된 차 (몇 초 동안 화면에 표시)
    const [playing, setPlaying] = useState(false) // 첫 결과 또는 대기 시간 종료 후 재생
    const videoRef = useRef(null)
    const shownRef = useRef(new Set()) // 이번 재생에서 확정 표시를 띄운 차
    const savedRef = useRef(savedDefault[direction]) // 지금 영상에서 이미 기록한 차 (순서 번호)
    const lastTimeRef = useRef(0) // 직전 재생 시각 (영상이 처음으로 돌아갔는지 확인)
    const flashTimer = useRef(null)
    const idle = !upload && !started // 아직 아무 영상도 인식하지 않은 대기 상태
    const videoSrc = upload?.url ?? src
    const label = direction === 'entry' ? '입차' : '출차'

    // 올린 영상의 임시 주소는 다른 영상으로 바꾸거나 화면을 닫을 때 정리
    useEffect(() => {
        if (!upload) return undefined
        return () => URL.revokeObjectURL(upload.url)
    }, [upload])

    useEffect(() => () => clearTimeout(flashTimer.current), [])

    // 차 한 대 기록 (같은 차는 한 번만)
    function saveCar(car) {
        const saved = savedRef.current
        if (saved.has(car.순서)) return
        saved.add(car.순서)
        if (!car.번호판) {
            setLog((prev) => [...prev, { key: car.순서, plate: null, result: '번호판 판독 불가', ok: false }])
            return
        }
        savePlateCar(direction, car)
            .then((res) => {
                const r = res?.[0]
                setLog((prev) => [...prev, { key: car.순서, plate: car.번호판, result: r?.result ?? `${label} 기록`, ok: r?.recordId != null }])
                onSaved?.() // 한 대 저장 끝 → 입출차 기록 새로 불러오기
            })
            .catch((err) => {
                saved.delete(car.순서) // 실패하면 다음에 다시 시도
                setLog((prev) => [...prev, { key: `${car.순서}-err-${Date.now()}`, plate: car.번호판, result: errorMessage(err), ok: false }])
            })
    }

    function showFlash(car) {
        setFlash(car)
        clearTimeout(flashTimer.current)
        flashTimer.current = setTimeout(() => setFlash(null), 3000)
    }

    useEffect(() => {
        if (!upload && !started) return undefined // 대기 중에는 인식하지 않음
        const controller = new AbortController()
        let ignore = false
        let received = 0
        // 타이머 콜백에서만 상태 변경: Effect 실행 즉시 재생하지 않음
        const waitTimer = setTimeout(() => {
            if (!ignore) setPlaying(true)
        }, START_WAIT)

        async function run() {
            const file = upload ? upload.file : await fileFromSrc(src)
            try {
                await streamPlateVideo(
                    direction,
                    file,
                    (car) => {
                        if (ignore) return
                        received += 1
                        // 표시·기록은 재생 시간이 그 차의 확정 시각(마지막초)이 됐을 때 (handleTime)
                        // → 분석이 재생보다 빨라도 화면에 차가 나오기 전에 뜨지 않고, 늦게 오면 받는 즉시 뜸
                        setCars((prev) => [...prev.filter((c) => c.순서 !== car.순서), car])
                        clearTimeout(waitTimer)
                        setPlaying(true)
                    },
                    controller.signal,
                )
            } catch (err) {
                if (ignore) return
                if (err?.name === 'AbortError') return
                if (err.stage !== 'connect' || received > 0) throw err
                // 실시간 연결 실패 → 영상 전체 인식 후 재생 시간에 맞춰 표시·기록
                const data = await recognizePlateVideoOnly(direction, file)
                if (!ignore) setCars(data?.recognition?.차량목록 ?? [])
            }
        }

        run()
            .then(() => {
                if (!ignore) setDone(true)
            })
            .catch((err) => {
                if (!ignore) setError(err?.response ? errorMessage(err) : err?.message || errorMessage(err))
            })
            .finally(() => {
                // 결과 없이 분석이 끝난 경우에도 기존처럼 영상 재생 허용
                if (!ignore) {
                    clearTimeout(waitTimer)
                    setPlaying(true)
                }
            })
        return () => {
            ignore = true
            controller.abort()
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [direction, src, retry, upload, started])

    // 대기 중에는 첫 장면에서 정지하고, 준비가 끝나면 재생
    useEffect(() => {
        const video = videoRef.current
        if (!video) return
        video.pause()
        lastTimeRef.current = 0
        video.currentTime = 0
        if (playing) video.play().catch(() => {})
    }, [playing, videoSrc])

    // 재생 시간이 차의 확정 시각(마지막초)이 되면 번호판을 띄우고 그 차를 기록
    function handleTime(e) {
        const t = e.currentTarget.currentTime
        const prev = lastTimeRef.current
        const looped = t + 1 < prev // 끝까지 가서 처음으로 돌아옴 → 영상 끝부분의 차도 처리, 다음 바퀴 표시 초기화
        lastTimeRef.current = t
        for (const car of cars) {
            if (t >= car.마지막초 || (looped && car.처음초 <= prev)) {
                if (!shownRef.current.has(car.순서)) {
                    shownRef.current.add(car.순서)
                    showFlash(car)
                }
                saveCar(car)
            }
        }
        if (looped) shownRef.current = new Set()
    }

    function resetResult() {
        setError('')
        setCars([])
        setDone(false)
        setLog([])
        setFlash(null)
        setPlaying(false)
        shownRef.current = new Set()
        lastTimeRef.current = 0
    }

    function handleRetry() {
        setError('')
        setCars([])
        setDone(false)
        setPlaying(false)
        shownRef.current = new Set()
        setRetry((n) => n + 1)
    }

    function handleUpload(e) {
        const file = e.target.files?.[0]
        e.target.value = '' // 같은 파일을 다시 골라도 동작하게
        if (!file) return
        resetResult()
        savedRef.current = new Set() // 올린 영상은 처음부터 기록
        setUpload({ file, url: URL.createObjectURL(file) })
    }

    function handleDefault() {
        resetResult()
        savedRef.current = savedDefault[direction]
        setUpload(null)
        setStarted(true)
    }

    const analyzing = !idle && !done && !error // 분석 중에는 버튼 잠금
    const current = flash // 방금 확정된 차 (3초 동안)

    return (
        <Card className="plate-cam" title={title}>
            <div className="plate-cam__head mono">
                <i /> {cameraId} · {label} 차단기
                <span className="plate-cam__state">
                    {idle
                        ? '대기 중'
                        : error
                          ? '인식 실패'
                          : done
                            ? `차량 ${cars.length}대 · ${log.length}대 기록`
                            : `실시간 인식 중 · ${cars.length}대`}
                </span>
            </div>

            <div className="plate-cam__tools">
                <span className="plate-cam__source">
                    {upload ? `올린 영상: ${upload.file.name}` : idle ? '영상을 올리거나 시연 영상으로 인식하세요' : '기본 시연 영상'}
                </span>
                {idle && (
                    <button type="button" className="btn btn--sm" onClick={handleDefault}>
                        시연 영상 인식
                    </button>
                )}
                <label className={`btn btn--sm${analyzing ? ' is-disabled' : ''}`}>
                    영상 올리기
                    <input type="file" accept="video/*" hidden disabled={analyzing} onChange={handleUpload} />
                </label>
                {upload && (
                    <button type="button" className="btn btn--sm" onClick={handleDefault} disabled={analyzing}>
                        기본 영상
                    </button>
                )}
            </div>

            <div className="plate-cam__screen">
                {idle ? (
                    <div className="plate-cam__idle">{label} 대기 중 · 영상을 올리면 번호판 인식을 시작합니다</div>
                ) : (
                    <video
                        ref={videoRef}
                        className="plate-cam__video"
                        key={videoSrc}
                        src={videoSrc}
                        muted
                        playsInline
                        loop
                        controls
                        onTimeUpdate={handleTime}
                    />
                )}
                {current && (
                    <div className="plate-cam__overlay is-new">
                        <span className="plate-cam__new">확정</span>
                        <span className="plate">{prettyPlate(current.번호판)}</span>
                        <span className={`chip ${(STATUS[current.상태] ?? STATUS.NEEDS_CHECK).className}`}>
                            {(STATUS[current.상태] ?? STATUS.NEEDS_CHECK).label}
                        </span>
                    </div>
                )}
                {analyzing && <div className="plate-cam__analyzing">번호판 실시간 인식 중…</div>}
            </div>

            {log.length > 0 && (
                <ul className="plate-cam__log">
                    {log.map((item) => (
                        <li key={item.key} className={item.ok ? 'is-ok' : 'is-warn'}>
                            <span className="plate">{prettyPlate(item.plate)}</span>
                            <span>{item.result}</span>
                        </li>
                    ))}
                </ul>
            )}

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
