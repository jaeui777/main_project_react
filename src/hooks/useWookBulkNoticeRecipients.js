import { useCallback, useReducer } from 'react'
import { normalizeNoticeFilters } from '../api/wookBulkNoticeApi.js'

export const NOTICE_TITLE_MAX = 100
export const NOTICE_BODY_MAX = 500
export const PAGINATION_WINDOW_SIZE = 5

/**
 * 삭제·목록 축소 등으로 현재 페이지가 유효 범위를 벗어났을 때 마지막 유효 페이지(0-based)를 계산합니다.
 */
export function resolveValidPage(requestedPage, totalPages) {
  const total = Math.max(0, Number(totalPages) || 0)
  if (total <= 0) return 0
  const requested = Math.max(0, Number(requestedPage) || 0)
  return Math.min(requested, total - 1)
}

/**
 * 0-based 현재 페이지와 총 페이지 수를 기반으로 번호 버튼 구간과 생략 부호(…) 목록을 생성합니다.
 * 사용자 표시는 1-based(label = page + 1)입니다.
 */
export function buildPaginationItems(currentPage, totalPages, windowSize = PAGINATION_WINDOW_SIZE) {
  const total = Math.max(0, Number(totalPages) || 0)
  if (total <= 0) return []

  const safeCurrent = resolveValidPage(currentPage, total)
  const maxVisible = Math.max(1, Number(windowSize) || PAGINATION_WINDOW_SIZE)
  const half = Math.floor(maxVisible / 2)

  let start = Math.max(0, safeCurrent - half)
  let end = Math.min(total - 1, start + maxVisible - 1)
  if (end - start + 1 < maxVisible) {
    start = Math.max(0, end - maxVisible + 1)
  }

  const items = []
  if (start > 0) {
    items.push({ type: 'page', page: 0, label: 1, active: safeCurrent === 0 })
    if (start > 1) items.push({ type: 'ellipsis', key: 'start' })
  }

  for (let p = start; p <= end; p += 1) {
    items.push({ type: 'page', page: p, label: p + 1, active: p === safeCurrent })
  }

  if (end < total - 1) {
    if (end < total - 2) items.push({ type: 'ellipsis', key: 'end' })
    items.push({ type: 'page', page: total - 1, label: total, active: safeCurrent === total - 1 })
  }

  return items
}

export function initialBulkSelection(initial = '') {
  const raw = typeof initial === 'object' && initial !== null
    ? initial
    : { keyword: initial }
  const filters = normalizeNoticeFilters(raw)
  return {
    selectionMode: 'EXPLICIT',
    memberIds: [],
    excludedMemberIds: [],
    keyword: filters.keyword,
    deviceRegistration: filters.deviceRegistration,
    platform: filters.platform,
    resetNotice: '',
  }
}

function toMemberKey(memberId) {
  const num = Number(memberId)
  return Number.isSafeInteger(num) ? num : memberId
}

export function isMemberSelected(state, memberId) {
  const target = toMemberKey(memberId)
  if (state.selectionMode === 'ALL_FILTERED') {
    return !state.excludedMemberIds.includes(target)
  }
  return state.memberIds.includes(target)
}

export function getSelectedMemberCount(state, totalElements = 0) {
  const total = Math.max(0, Number(totalElements) || 0)
  if (state.selectionMode === 'ALL_FILTERED') {
    return Math.max(0, total - state.excludedMemberIds.length)
  }
  return state.memberIds.length
}

/**
 * 전체 선택 체크박스 상태(checked / indeterminate)를 반환합니다.
 * 현재 페이지가 아닌 전체 검색 결과(totalElements) 기준으로 판단합니다.
 */
export function getMasterCheckboxState(state, totalElements = 0) {
  const total = Math.max(0, Number(totalElements) || 0)
  if (total === 0) return { checked: false, indeterminate: false }
  const count = getSelectedMemberCount(state, total)
  return {
    checked: count > 0 && count >= total,
    indeterminate: count > 0 && count < total,
  }
}

export function hasAnySelection(state, totalElements = 0) {
  return getSelectedMemberCount(state, totalElements) > 0
}

export function buildRecipientSetPayload(state) {
  const filters = normalizeNoticeFilters({
    keyword: state.keyword,
    deviceRegistration: state.deviceRegistration,
    platform: state.platform,
  })
  if (state.selectionMode === 'ALL_FILTERED') {
    return {
      selectionMode: 'ALL_FILTERED',
      memberIds: [],
      keyword: filters.keyword,
      deviceRegistration: filters.deviceRegistration,
      platform: filters.platform,
      excludedMemberIds: [...state.excludedMemberIds],
    }
  }
  return {
    selectionMode: 'EXPLICIT',
    memberIds: [...state.memberIds],
    keyword: filters.keyword,
    deviceRegistration: filters.deviceRegistration,
    platform: filters.platform,
    excludedMemberIds: [],
  }
}

export function validateNoticeMessage(title, body) {
  const trimmedTitle = String(title ?? '').trim()
  const trimmedBody = String(body ?? '').trim()

  if (!trimmedTitle) {
    return { valid: false, trimmedTitle, trimmedBody, error: '알림 제목을 입력해 주세요.' }
  }
  if (trimmedTitle.length > NOTICE_TITLE_MAX) {
    return { valid: false, trimmedTitle, trimmedBody, error: `알림 제목은 최대 ${NOTICE_TITLE_MAX}자까지 입력할 수 있습니다.` }
  }
  if (!trimmedBody) {
    return { valid: false, trimmedTitle, trimmedBody, error: '알림 내용을 입력해 주세요.' }
  }
  if (trimmedBody.length > NOTICE_BODY_MAX) {
    return { valid: false, trimmedTitle, trimmedBody, error: `알림 내용은 최대 ${NOTICE_BODY_MAX}자까지 입력할 수 있습니다.` }
  }
  return { valid: true, trimmedTitle, trimmedBody, error: '' }
}

export function bulkSelectionReducer(state, action) {
  switch (action.type) {
    case 'TOGGLE_MEMBER': {
      const id = toMemberKey(action.memberId)
      if (state.selectionMode === 'ALL_FILTERED') {
        const excluded = state.excludedMemberIds.includes(id)
          ? state.excludedMemberIds.filter((item) => item !== id)
          : [...state.excludedMemberIds, id]
        return { ...state, excludedMemberIds: excluded, resetNotice: '' }
      }
      const nextIds = state.memberIds.includes(id)
        ? state.memberIds.filter((item) => item !== id)
        : [...state.memberIds, id]
      return { ...state, memberIds: nextIds, resetNotice: '' }
    }
    case 'SELECT_ALL_FILTERED': {
      return {
        ...state,
        selectionMode: 'ALL_FILTERED',
        memberIds: [],
        excludedMemberIds: [],
        resetNotice: '',
      }
    }
    case 'CLEAR_ALL': {
      return {
        ...state,
        selectionMode: 'EXPLICIT',
        memberIds: [],
        excludedMemberIds: [],
        resetNotice: '',
      }
    }
    case 'CHANGE_KEYWORD': {
      return bulkSelectionReducer(state, {
        type: 'APPLY_FILTERS',
        keyword: action.keyword,
        hadPreview: action.hadPreview,
      })
    }
    case 'APPLY_FILTERS': {
      const nextFilters = normalizeNoticeFilters({
        keyword: action.keyword !== undefined ? action.keyword : state.keyword,
        deviceRegistration: action.deviceRegistration !== undefined ? action.deviceRegistration : state.deviceRegistration,
        platform: action.platform !== undefined ? action.platform : state.platform,
      })
      const changed = (
        nextFilters.keyword !== state.keyword
        || nextFilters.deviceRegistration !== state.deviceRegistration
        || nextFilters.platform !== state.platform
      )
      if (!changed) return state
      const hadSelection = state.selectionMode === 'ALL_FILTERED' || state.memberIds.length > 0
      const shouldNotify = hadSelection || Boolean(action.hadPreview)
      return {
        selectionMode: 'EXPLICIT',
        memberIds: [],
        excludedMemberIds: [],
        keyword: nextFilters.keyword,
        deviceRegistration: nextFilters.deviceRegistration,
        platform: nextFilters.platform,
        resetNotice: shouldNotify
          ? '검색/필터 범위가 변경되어 기존 회원 선택과 확정된 발송 미리보기를 초기화했습니다.'
          : '',
      }
    }
    case 'DISMISS_NOTICE': {
      return { ...state, resetNotice: '' }
    }
    default:
      return state
  }
}

export default function useWookBulkNoticeRecipients() {
  const [selection, dispatch] = useReducer(bulkSelectionReducer, '', initialBulkSelection)

  const toggleMember = useCallback((memberId) => {
    dispatch({ type: 'TOGGLE_MEMBER', memberId })
  }, [])

  const selectAllFiltered = useCallback(() => {
    dispatch({ type: 'SELECT_ALL_FILTERED' })
  }, [])

  const clearAll = useCallback(() => {
    dispatch({ type: 'CLEAR_ALL' })
  }, [])

  const applyKeyword = useCallback((keyword, { hadPreview = false } = {}) => {
    dispatch({ type: 'CHANGE_KEYWORD', keyword, hadPreview })
  }, [])

  const applyFilters = useCallback((filters) => {
    dispatch({ type: 'APPLY_FILTERS', ...filters })
  }, [])

  return {
    selection,
    toggleMember,
    selectAllFiltered,
    clearAll,
    applyKeyword,
    applyFilters,
  }
}
