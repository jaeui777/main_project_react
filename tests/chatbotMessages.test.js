import test from 'node:test'
import assert from 'node:assert/strict'
import { appendReply, imageError, updateAction } from '../src/utils/chatbotMessages.js'

const reply = (...actions) => ({ answer: '확인해 주세요.', tables: [], actions })

test('같은 종류의 새 확인 카드가 오면 이전 대기 카드만 닫힌다', () => {
  let messages = appendReply([], 1, reply({ actionId: 'a', type: 'CREATE_ZONE' }, { actionId: 'b', type: 'RESET_CHAT' }))
  messages = appendReply(messages, 2, reply({ actionId: 'c', type: 'CREATE_ZONE' }))
  assert.deepEqual(messages[0].actions.map((action) => action.status), ['replaced', 'pending'])
  assert.equal(messages[1].actions[0].status, 'pending')
})

test('한 답변에 같은 종류의 카드가 여러 개면 마지막 카드만 누를 수 있다', () => {
  const [message] = appendReply([], 1, reply({ actionId: 'a', type: 'CREATE_ZONE' }, { actionId: 'b', type: 'CREATE_ZONE' }))
  assert.deepEqual(message.actions.map((action) => action.status), ['replaced', 'pending'])
})

test('처리한 카드의 상태만 바뀌고 이후 새 카드가 와도 유지된다', () => {
  let messages = appendReply([], 1, reply({ actionId: 'a', type: 'CREATE_ZONE' }))
  messages = updateAction(messages, 'a', { status: 'done', result: '완료' })
  messages = appendReply(messages, 2, reply({ actionId: 'b', type: 'CREATE_ZONE' }))
  assert.equal(messages[0].actions[0].status, 'done')
})

test('첨부 이미지는 형식과 10MB 제한을 검사한다', () => {
  assert.equal(imageError({ type: 'image/png', size: 10 * 1024 * 1024 }), '')
  assert.match(imageError({ type: 'image/png', size: 10 * 1024 * 1024 + 1 }), /10MB/)
  assert.match(imageError({ type: 'image/gif', size: 1 }), /JPG/)
})
