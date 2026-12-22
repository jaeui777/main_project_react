export const MESSAGE_MAX_LENGTH = 1000
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/bmp']
const IMAGE_MAX_BYTES = 10 * 1024 * 1024

/** 첨부할 수 없는 이미지면 안내 문구, 괜찮으면 빈 문자열 (Spring ChatbotService와 같은 기준) */
export function imageError(file) {
  if (!IMAGE_TYPES.includes(file.type)) return 'JPG, PNG, WEBP, BMP 이미지만 첨부할 수 있습니다.'
  if (file.size > IMAGE_MAX_BYTES) return '이미지는 10MB 이하만 첨부할 수 있습니다.'
  return ''
}

/** 답변을 추가합니다. 서버는 같은 종류의 확인 카드를 최신 것만 유지하므로 이전 카드는 닫습니다. */
export function appendReply(messages, id, reply) {
  const actions = reply.actions ?? []
  const lastIndex = new Map(actions.map((action, index) => [action.type, index]))
  const replaced = { status: 'replaced', result: '새 확인 카드로 대체되었습니다.' }
  const previous = messages.map((message) => (message.actions ? {
    ...message,
    actions: message.actions.map((action) => (
      action.status === 'pending' && lastIndex.has(action.type) ? { ...action, ...replaced } : action
    )),
  } : message))
  return [...previous, {
    id,
    role: 'assistant',
    content: reply.answer,
    tables: reply.tables ?? [],
    actions: actions.map((action, index) => (
      lastIndex.get(action.type) === index ? { ...action, status: 'pending' } : { ...action, ...replaced }
    )),
  }]
}

/** 확인 카드 하나의 상태를 바꿉니다. */
export function updateAction(messages, actionId, changes) {
  return messages.map((message) => (message.actions?.some((action) => action.actionId === actionId) ? {
    ...message,
    actions: message.actions.map((action) => (action.actionId === actionId ? { ...action, ...changes } : action)),
  } : message))
}
