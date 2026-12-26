import { formatPhotoConfidence, summarizePhotoConfidence } from '../../utils/photoAnalysisPresentation.js'

export default function WookSeatConfidence({ seats = [], pending = false }) {
  if (!seats.length) return null
  const summary = summarizePhotoConfidence(seats)
  return (
    <section className="wpm-confidence" aria-label="주차면 분석 신뢰도">
      <div className="wpm-confidence__head">
        <strong>주차면 검출 신뢰도</strong>
        <span className="wpm-hint">{pending ? '분석 결과 · 저장 전' : '최근 저장된 사진 분석'}</span>
      </div>
      <div className="wpm-confidence__summary">
        <span>평균 <strong>{formatPhotoConfidence(summary.average)}</strong></span>
        <span>최저 <strong>{formatPhotoConfidence(summary.minimum)}</strong></span>
        <span>점수 제공 {summary.measured}/{summary.total}면</span>
      </div>
      <p className="wpm-hint">
        {summary.measured ? '모델의 주차면 검출 점수이며, 주차 여부나 실제 정확도를 뜻하지 않습니다.'
          : '이 배치에는 신뢰도 정보가 없습니다. 사진을 다시 분석하면 점수를 확인할 수 있습니다.'}
      </p>
      <details open={pending}>
        <summary>주차면별 신뢰도 보기</summary>
        <div className="wpm-confidence__table-wrap">
          <table className="wpm-confidence__table">
            <thead><tr><th>주차면</th><th>검출 신뢰도</th></tr></thead>
            <tbody>{seats.map((seat) => <tr key={seat.detectedId ?? seat.seatId}>
              <td>{seat.seatNo ?? seat.detectedId ?? seat.seatId}</td>
              <td>{formatPhotoConfidence(seat.confidence)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>
    </section>
  )
}
