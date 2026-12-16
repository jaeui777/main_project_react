export const STATUS = {
    OK: { label: '확정', className: 'chip--green' },
    NEEDS_CHECK: { label: '확인 필요', className: 'chip--amber' },
    NOT_FOUND: { label: '못 찾음', className: 'chip--red' },
}

// 12가3456 → 12가 3456 (보기 좋게 한 칸 띄우기)
export function prettyPlate(plate) {
    if (!plate) return '판독 불가'
    const m = plate.match(/^(.*[가-힣])(\d{4})$/)
    return m ? `${m[1]} ${m[2]}` : plate
}
