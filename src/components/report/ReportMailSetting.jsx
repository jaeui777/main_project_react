import { useEffect, useState } from 'react'
import { getReportMailSetting, saveReportMailSetting, sendReportMail } from '../../api/reportApi.js'
import { errorMessage } from '../../api/client.js'

// 지난주 보고서를 받을 이메일과 자동 전송 켜기/끄기 (로그인한 관리자 본인 설정)
function ReportMailSetting() {
    const [email, setEmail] = useState('')
    const [savedEmail, setSavedEmail] = useState('') // 저장된 이메일 (메일은 이 주소로 나간다)
    const [enabled, setEnabled] = useState(false)
    const [busy, setBusy] = useState(true) // 불러오거나 저장하거나 보내는 중
    const [message, setMessage] = useState(null) // { text, isError }

    useEffect(() => {
        let ignore = false // 화면이 사라진 뒤 도착한 응답은 무시
        getReportMailSetting()
            .then((setting) => {
                if (ignore) return
                setEmail(setting.email ?? '')
                setSavedEmail(setting.email ?? '')
                setEnabled(setting.enabled)
                setBusy(false)
            })
            .catch((err) => {
                // 불러오지 못하면 잠가 둔다 (빈칸으로 저장해서 원래 설정을 지우지 않게)
                if (!ignore) setMessage({ text: errorMessage(err), isError: true })
            })
        return () => {
            ignore = true
        }
    }, [])

    async function save(e) {
        e.preventDefault() // 새로고침 막기
        setBusy(true)
        setMessage(null)
        try {
            const saved = await saveReportMailSetting({ email, enabled })
            setEmail(saved.email ?? '')
            setSavedEmail(saved.email ?? '')
            setEnabled(saved.enabled)
            setMessage({ text: '저장했습니다.', isError: false })
        } catch (err) {
            setMessage({ text: errorMessage(err), isError: true })
        }
        setBusy(false)
    }

    async function sendNow() {
        setBusy(true)
        setMessage({ text: '보고서를 만들어 보내고 있습니다… 1분 가까이 걸릴 수 있습니다.', isError: false })
        try {
            await sendReportMail()
            setMessage({ text: `${savedEmail} 주소로 보냈습니다.`, isError: false })
        } catch (err) {
            setMessage({ text: errorMessage(err), isError: true })
        }
        setBusy(false)
    }

    return (
        // noValidate: 이메일 형식은 서버가 검사하고, 그 안내 문구를 아래에 보여 준다
        <form className="wr-mail" onSubmit={save} noValidate>
            <h3>지난주 보고서 메일</h3>
            <input
                className="input"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="받을 이메일"
                aria-label="보고서를 받을 이메일"
                maxLength={100}
                disabled={busy}
            />
            <label>
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={busy} />
                매주 월요일 오전 9시에 자동으로 보내기
            </label>
            <button type="submit" className="btn btn--sm" disabled={busy}>
                저장
            </button>
            {/* 이메일을 고치고 저장하지 않았으면 옛 주소로 나가지 않게 막는다 */}
            <button type="button" className="btn btn--sm" onClick={sendNow} disabled={busy || !savedEmail || email !== savedEmail}>
                지금 보내기
            </button>
            {message && (
                <p className={message.isError ? 'wr-error' : ''} role="status">
                    {message.text}
                </p>
            )}
        </form>
    )
}

export default ReportMailSetting
