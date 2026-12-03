import { boxState } from '../../data/cctvData.js'
import './CameraView.css'

const STATE_CODE = { free: 'FREE', occupied: 'OCC', violation: 'VIOL', check: 'CHK' }

// CCTV 한 대의 화면에 주차면 인식 박스를 그립니다.
// camera: getCameras() 결과 한 개 / alert: 통로 등 주차면 밖 위반 { label, confidence }
// size: 'large'(CCTV 화면) | 'small'(위반 상세) | 'mini'(썸네일)
function CameraView({ camera, alert, size = 'large' }) {
  const showLabels = size === 'large'

  return (
    <div className={`camview camview--${size}`}>
      {size !== 'mini' && (
        <div className="camview__rec">
          <i /> {camera.id} · {camera.capturedAt}
        </div>
      )}

      <div className="camview__row camview__row--far">
        {camera.far.map((space) => (
          <SpaceBox key={space.id} space={space} showLabel={showLabels} labelAt="top" />
        ))}
      </div>

      <div className="camview__aisle">
        {alert && (
          <div className="camview__alert">
            {size !== 'mini' && (
              <span className="camview__label camview__label--violation camview__label--top">
                {alert.label} {alert.confidence.toFixed(2)}
              </span>
            )}
            <div className="camview__car" />
          </div>
        )}
      </div>

      <div className="camview__row camview__row--near">
        {camera.near.map((space) => (
          <SpaceBox key={space.id} space={space} showLabel={showLabels} labelAt="bottom" />
        ))}
      </div>
    </div>
  )
}

function SpaceBox({ space, showLabel, labelAt }) {
  const state = boxState(space)
  return (
    <div className={`camview__box is-${state}`} title={`${space.id} ${STATE_CODE[state]} ${space.confidence.toFixed(2)}`}>
      {showLabel && (
        <span className={`camview__label camview__label--${state} camview__label--${labelAt}`}>
          {space.id.slice(3)} {STATE_CODE[state]} {space.confidence.toFixed(2)}
        </span>
      )}
      {state !== 'free' && <div className="camview__car" />}
    </div>
  )
}

export default CameraView
