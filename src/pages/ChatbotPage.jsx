import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  cancelChatAction, confirmChatAction, deleteChatHistory, getChatHistory, sendChatMessage,
} from '../api/chatbotApi.js'
import { errorMessage } from '../api/client.js'
import Icon from '../components/common/Icon.jsx'
import PageHeader from '../components/common/PageHeader.jsx'
import {
  appendReply, IMAGE_TYPES, imageError, MESSAGE_MAX_LENGTH, updateAction,
} from '../utils/chatbotMessages.js'
import './ChatbotPage.css'

const EXAMPLES = [
  '지금 빈자리 몇 개야?',
  '이번 주 운영 현황을 지난주와 비교해줘',
  '어제 총결제 금액 알려줘',
  '우리 지점 운영 시간 알려줘',
  '회원관리 페이지로 이동해줘',
]

const STATUS_LABEL = {
  working: '처리 중…', done: '처리 완료', canceled: '취소됨', failed: '처리 실패', replaced: '만료됨', unknown: '확인 필요',
}

function ResultTable({ table }) {
  return (
    <div className="chat-table" role="region" aria-label={table.title} tabIndex={0}>
      <table>
        <caption>{table.title}</caption>
        <thead>
          <tr>{table.columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>{row.map((cell, index) => <td key={index}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ActionCard({ action, disabled, onConfirm, onCancel }) {
  const { card, status, result } = action
  const pending = status === 'pending'
  return (
    <section className={`chat-action${card.kind === 'DELETE' ? ' chat-action--delete' : ''}`} aria-label={card.title}>
      <div className="chat-action__head">
        <strong>{card.title}</strong>
        <span className="chip">{pending ? '확인 대기' : STATUS_LABEL[status]}</span>
      </div>
      <dl className="chat-action__rows">
        {card.rows?.map((row) => (
          <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>
        ))}
      </dl>
      {card.warnings?.map((warning) => <p key={warning} className="chat-action__warning">{warning}</p>)}
      {result && <p className="chat-action__result" role="status">{result}</p>}
      {pending && (
        <div className="chat-action__buttons">
          <button type="button" className="btn" disabled={disabled} onClick={onCancel}>취소</button>
          <button type="button" className={`btn ${card.kind === 'DELETE' ? 'btn--red' : 'btn--dark'}`}
            disabled={disabled} onClick={onConfirm}>
            {card.confirmLabel ?? '확인'}
          </button>
        </div>
      )}
    </section>
  )
}

// 관리자 AI 챗봇: 조회는 바로 답하고, 등록·수정·삭제는 확인 카드를 눌러야 처리됩니다.
function ChatbotPage() {
  const navigate = useNavigate()
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [file, setFile] = useState(null)
  const [historyState, setHistoryState] = useState('loading') // loading | ready | error
  const [historyKey, setHistoryKey] = useState(0)
  const [busy, setBusy] = useState('') // '' | send | action | clear
  const [error, setError] = useState('')
  const nextId = useRef(0)
  const mounted = useRef(false)
  const log = useRef(null)
  const textarea = useRef(null)
  const fileInput = useRef(null)
  const locked = Boolean(busy) || historyState === 'loading'

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    let ignore = false
    async function load() {
      try {
        const history = await getChatHistory()
        if (ignore) return
        setMessages(history.map((message) => ({ ...message, id: nextId.current++ })))
        setHistoryState('ready')
      } catch (err) {
        if (ignore) return
        setError(errorMessage(err))
        setHistoryState('error')
      }
    }
    load()
    return () => { ignore = true }
  }, [historyKey])

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight })
  }, [messages, busy])

  function retryHistory() {
    setError('')
    setHistoryState('loading')
    setHistoryKey((key) => key + 1)
  }

  function clearFile() {
    setFile(null)
    if (fileInput.current) fileInput.current.value = ''
  }

  function chooseFile(event) {
    const selected = event.target.files[0]
    if (!selected) return
    const problem = imageError(selected)
    setError(problem)
    if (problem) clearFile()
    else setFile(selected)
  }

  async function send(text) {
    const content = text.trim()
    if (!content || locked) return
    const attached = file
    const questionId = nextId.current++
    setError('')
    setBusy('send')
    setInput('')
    clearFile()
    setMessages((previous) => [...previous, { id: questionId, role: 'user', content, fileName: attached?.name }])
    try {
      const reply = await sendChatMessage(content, attached)
      if (!mounted.current) return // 답변을 기다리다 다른 메뉴로 이동했으면 화면을 바꾸지 않음
      const replyId = nextId.current++
      setMessages((previous) => appendReply(previous, replyId, reply))
      // 확인할 카드가 있으면 카드를 놓치지 않도록 이동하지 않음
      if (reply.navigate && !reply.actions?.length) navigate(reply.navigate)
    } catch (err) {
      // 다시 보낼 수 있도록 질문과 첨부를 입력창에 되돌림
      setMessages((previous) => previous.filter((message) => message.id !== questionId))
      setInput(content)
      setFile(attached)
      setError(errorMessage(err))
    } finally {
      setBusy('')
      textarea.current?.focus()
    }
  }

  async function runAction(action, request, status) {
    if (locked) return
    setError('')
    setBusy('action')
    setMessages((previous) => updateAction(previous, action.actionId, { status: 'working' }))
    try {
      const result = await request(action.actionId)
      if (result.refresh === 'chat') setMessages([]) // 대화 기록 삭제 완료
      else setMessages((previous) => updateAction(previous, action.actionId, { status, result: result.message }))
    } catch (err) {
      // 카드는 일회용이라 실패해도 다시 누를 수 없음. 응답을 못 받았으면 처리 여부를 단정하지 않음
      const changes = err.response
        ? { status: 'failed', result: errorMessage(err) }
        : { status: 'unknown', result: '서버 응답을 받지 못했습니다. 관련 화면에서 처리 여부를 확인해 주세요.' }
      setMessages((previous) => updateAction(previous, action.actionId, changes))
    } finally {
      setBusy('')
    }
  }

  async function clearHistory() {
    if (!window.confirm('챗봇 대화 기록을 모두 삭제할까요? 삭제한 대화는 복구할 수 없습니다.')) return
    setError('')
    setBusy('clear')
    try {
      await deleteChatHistory()
      setMessages([])
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy('')
    }
  }

  function handleKeyDown(event) {
    // 한글 조합 중 Enter는 글자 확정이므로 전송하지 않음
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    send(input)
  }

  return (
    <>
      <PageHeader title="챗봇" subtitle="관리자 업무를 돕는 AI 챗봇입니다." />
      <div className="page-body chat-page">
        <section className="card chat" aria-label="관리자 챗봇">
          <div className="chat__head">
            <div>
              <h2>차곡 챗봇</h2>
              <p>담당 지점의 현황 조회와 업무 처리를 도와드립니다.</p>
            </div>
            <button type="button" className="btn btn--sm" disabled={locked || !messages.length} onClick={clearHistory}>
              {busy === 'clear' ? '삭제 중…' : '대화 삭제'}
            </button>
          </div>

          <div className="chat__log" ref={log} role="log" aria-label="대화 내용" aria-busy={locked} tabIndex={0}>
            {historyState === 'loading' && <p className="empty">대화 기록을 불러오는 중…</p>}
            {historyState === 'ready' && !messages.length && !busy && (
              <div className="chat__welcome">
                <Icon name="chatbot" size={34} />
                <strong>무엇을 도와드릴까요?</strong>
                <p>등록·수정·삭제 요청은 확인 카드에서 승인해야 처리됩니다.</p>
                <div className="chat__examples">
                  {EXAMPLES.map((example) => (
                    <button key={example} type="button" className="btn" onClick={() => send(example)}>{example}</button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message) => (
              <div key={message.id} className={`chat-message chat-message--${message.role}`}>
                {message.role !== 'system' && (
                  <span className="visually-hidden">{message.role === 'user' ? '나' : '챗봇'}</span>
                )}
                <p className="chat-message__text">{message.content}</p>
                {message.fileName && <p className="chat-message__file">첨부: {message.fileName}</p>}
                {message.tables?.map((table, index) => <ResultTable key={index} table={table} />)}
                {message.actions?.map((action) => (
                  <ActionCard key={action.actionId} action={action} disabled={locked}
                    onConfirm={() => runAction(action, confirmChatAction, 'done')}
                    onCancel={() => runAction(action, cancelChatAction, 'canceled')} />
                ))}
              </div>
            ))}
            {busy === 'send' && <p className="chat__typing">답변을 작성하고 있습니다…</p>}
          </div>

          {error && (
            <div className="chat__error" role="alert">
              <span>{error}</span>
              {historyState === 'error' && (
                <button type="button" className="btn btn--sm" disabled={locked} onClick={retryHistory}>기록 다시 불러오기</button>
              )}
            </div>
          )}

          <form className="chat__form" onSubmit={(event) => { event.preventDefault(); send(input) }}>
            {file && (
              <div className="chat__file">
                <span>{file.name}</span>
                <button type="button" className="btn btn--sm" aria-label="첨부 사진 제거" disabled={locked} onClick={clearFile}>
                  <Icon name="close" size={12} />
                </button>
              </div>
            )}
            <div className="chat__input-row">
              <input ref={fileInput} type="file" hidden accept={IMAGE_TYPES.join(',')} aria-label="주차장 사진"
                onChange={chooseFile} />
              <button type="button" className="btn" disabled={locked} title="구역 생성에 사용할 주차장 사진 (10MB 이하)"
                onClick={() => fileInput.current?.click()}>
                <Icon name="plus" size={14} /> 사진
              </button>
              <textarea ref={textarea} rows={2} value={input} maxLength={MESSAGE_MAX_LENGTH} aria-label="메시지"
                placeholder="메시지를 입력하세요 (Shift+Enter 줄바꿈)"
                onChange={(event) => setInput(event.target.value)} onKeyDown={handleKeyDown} />
              <button type="submit" className="btn btn--dark" disabled={locked || !input.trim()}>전송</button>
            </div>
          </form>
        </section>
      </div>
    </>
  )
}

export default ChatbotPage
