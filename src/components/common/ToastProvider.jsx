import { useState } from 'react'
import { ToastContext } from './toastContext.js'
import './Toast.css'

let nextId = 1

function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])

  const showToast = (message) => {
    const id = nextId++
    setToasts((list) => [...list, { id, message }])
    setTimeout(() => {
      setToasts((list) => list.filter((toast) => toast.id !== id))
    }, 2600)
  }

  return (
    <ToastContext.Provider value={showToast}>
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className="toast">
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export default ToastProvider
