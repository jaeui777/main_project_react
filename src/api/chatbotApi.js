import client from './client.js'

// 관리자 AI 챗봇 (React → Spring /chatbot/admin → Python). 대화 구분은 서버가 로그인한 관리자 ID로 처리합니다.

// 질문 보내기. file은 주차장 사진(선택)
// 응답: { answer, tables: [{ title, columns, rows }], navigate?, actions: [{ actionId, type, card, expiresAt }] }
export async function sendChatMessage(message, file) {
  const form = new FormData()
  form.append('message', message)
  if (file) form.append('file', file)
  const { data } = await client.post('/chatbot/admin', form)
  return data
}

// 내 대화 기록: [{ role: 'user' | 'assistant' | 'system', content }]
export async function getChatHistory() {
  const { data } = await client.get('/chatbot/admin')
  return data.messages ?? []
}

export async function deleteChatHistory() {
  await client.delete('/chatbot/admin')
}

// 확인 카드 실행·취소. 응답: { type, message, refresh }
export async function confirmChatAction(actionId) {
  const { data } = await client.post('/chatbot/admin/confirm', { actionId })
  return data
}

export async function cancelChatAction(actionId) {
  const { data } = await client.post('/chatbot/admin/cancel', { actionId })
  return data
}
