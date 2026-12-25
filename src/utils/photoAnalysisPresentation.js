export function photoConfidence(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null
}

export function formatPhotoConfidence(value) {
  const score = photoConfidence(value)
  return score == null ? '미제공' : `${(score * 100).toFixed(1)}%`
}

export function summarizePhotoConfidence(seats = []) {
  const scores = seats.map((seat) => photoConfidence(seat.confidence)).filter((score) => score != null)
  return {
    total: seats.length,
    measured: scores.length,
    average: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
    minimum: scores.length ? Math.min(...scores) : null,
  }
}
