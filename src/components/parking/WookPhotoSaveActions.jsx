import { useId } from 'react'

export default function WookPhotoSaveActions({
  analysis, analyzing = false, saving = false, disabled = false,
  commitCheck = {}, savedSeatCount = 0, saveMessage = '',
  onChoosePhoto, onSave, onClosePreview,
}) {
  const statusId = useId()
  const canSave = Boolean(analysis && commitCheck.allowed && !disabled && !analyzing && !saving)
  let status
  if (saving) status = '분석 결과를 저장하고 있습니다…'
  else if (analyzing) status = '사진 분석 중입니다. 분석이 완료되면 결과를 확인하고 저장해 주세요.'
  else if (analysis) status = commitCheck.reason || `검출 ${analysis.seats.length}면 · 저장 대기 중입니다.`
  else if (saveMessage) status = saveMessage
  else status = `현재 저장된 주차면 ${savedSeatCount}면 · 새 사진을 선택하면 분석 후 저장할 수 있습니다.`
  return (
    <div className="wpm-save-actions">
      <div className="wpm-replace__bar">
        <button type="button" className="btn btn--sm btn--dark" disabled={disabled || analyzing || saving} onClick={onChoosePhoto}>
          {analyzing ? '사진 분석 중…' : '사진 변경/재분석'}
        </button>
        <button type="button" className="btn btn--sm btn--dark wpm-save-button" disabled={!canSave}
          aria-describedby={statusId} onClick={onSave}>
          {saving ? '저장 중…' : '분석 결과 저장'}
        </button>
        {analysis && <button type="button" className="btn btn--sm" disabled={saving} onClick={onClosePreview}>미리보기 닫기</button>}
      </div>
      <p id={statusId} className={`wpm-hint${saveMessage && !analysis ? ' wpm-status' : ''}`} role="status" aria-live="polite">
        {status}
      </p>
    </div>
  )
}
