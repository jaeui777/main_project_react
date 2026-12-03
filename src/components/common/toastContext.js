import { createContext, useContext } from 'react'

export const ToastContext = createContext(() => {})

// 버튼을 눌렀을 때 화면 아래에 짧은 안내 메시지를 띄웁니다.
// const showToast = useToast();  showToast('저장했습니다.')
export function useToast() {
  return useContext(ToastContext)
}
