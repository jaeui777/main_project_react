import { useRef, useState } from 'react'
import { analyzeVehicleMatch, vehicleMatchErrorMessage } from '../api/vehicleMatchApi.js'
import Card from '../components/common/Card.jsx'
import PageHeader from '../components/common/PageHeader.jsx'
import './VehicleMatchPage.css'

function VideoField({ id, label, file, disabled, onSelect }) {
  return (
    <div className="vehicle-match__file field">
      <label className="vehicle-match__label" htmlFor={id}>{label}</label>
      <div className="vehicle-match__selection">
        <span className="vehicle-match__picker">
          <span className="btn" aria-hidden="true">파일 선택</span>
          <input
            id={id}
            type="file"
            accept="video/*"
            disabled={disabled}
            onChange={(event) => onSelect(event.currentTarget.files[0] ?? null)}
          />
        </span>
        <span className="vehicle-match__filename">{file?.name ?? '선택된 파일 없음'}</span>
      </div>
    </div>
  )
}

function VehicleMatchPage() {
  const [plateVideo, setPlateVideo] = useState(null)
  const [parkingVideo, setParkingVideo] = useState(null)
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const submitting = useRef(false)

  async function handleSubmit(event) {
    event.preventDefault()
    if (submitting.current || !plateVideo || !parkingVideo) return

    submitting.current = true
    setIsAnalyzing(true)
    setResult(null)
    setError('')

    try {
      setResult(await analyzeVehicleMatch(plateVideo, parkingVideo))
    } catch (err) {
      setError(vehicleMatchErrorMessage(err))
    } finally {
      submitting.current = false
      setIsAnalyzing(false)
    }
  }

  return (
    <>
      <PageHeader title="번호판 매칭" />

      <div className="page-body vehicle-match">
        <Card>
          <form className="vehicle-match__form" onSubmit={handleSubmit}>
            <div className="vehicle-match__files">
              <VideoField
                id="plate-video"
                label="번호판 영상"
                file={plateVideo}
                disabled={isAnalyzing}
                onSelect={setPlateVideo}
              />
              <VideoField
                id="parking-video"
                label="주차 영상"
                file={parkingVideo}
                disabled={isAnalyzing}
                onSelect={setParkingVideo}
              />
            </div>

            <button
              type="submit"
              className="btn btn--dark"
              aria-live="polite"
              disabled={!plateVideo || !parkingVideo || isAnalyzing}
            >
              {isAnalyzing ? '분석 중' : '매칭 분석'}
            </button>
            {error && <p className="vehicle-match__error" role="alert">{error}</p>}
          </form>
        </Card>

        {result != null && (
          <Card title="결과값">
            <pre className="vehicle-match__result">{JSON.stringify(result, null, 2)}</pre>
          </Card>
        )}
      </div>
    </>
  )
}

export default VehicleMatchPage
