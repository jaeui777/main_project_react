# 차곡 관리자 웹

## Android·웹 회원 앱 푸시 테스트

사이드바의 **공지사항 보내기**(`/notifications/send`)에서 등록 기기를 조회·선택하고 **선택 기기로 발송**을 누릅니다.
서버 `.env`의 `TEST_PUSH_INSTALLATION_ID`는 선택 발송에 필요하지 않습니다.
기기 목록이 비어 있으면 Android 또는 Flutter 웹 회원 앱의 알림 탭에서 등록 상태를 확인한 뒤 다시 조회하세요.
**기기 목록 새로고침**은 서버의 현재 등록 상태를 다시 읽습니다. 앱에서 연결을 끊으면 Spring의
`push-installations-changed` SSE 신호로 목록을 자동 갱신하고, 삭제된 기기의 선택도 해제합니다.
SSE 재연결 및 화면으로 돌아올 때도 다시 조회하며, 조회 실패 중에는 마지막 목록을 표시하고 발송을 막습니다.
발송 실패 시 서버가 반환한 구체적인 오류를 화면에 표시합니다.
목록 새로고침 실패 시 마지막 목록을 유지하고 조회 실패 상태를 표시하며, 새로고침 성공 전까지 발송을 막습니다.
조회 오류를 기기 등록 삭제와 구분하기 위한 처리입니다.
로컬의 `local` 프로필에서는 기존처럼 사용할 수 있습니다. 배포 서버에서는 `/etc/chagok/spring.env`에
`PUSH_ADMIN_TOOLS_ENABLED=true`를 설정하고 수정된 Spring을 배포합니다. 전체 서버를 `local` 프로필로 전환할 필요는 없습니다.
`FCM_PROJECT_ID`와 `GOOGLE_APPLICATION_CREDENTIALS`는 별도의 실제 Firebase 발송 설정입니다.
서비스 계정 JSON은 서버에만 보관하고, Flutter Web CD의 `FLUTTER_FIREBASE_PUSH_CONFIG_JS`에는 웹 공개 설정과 VAPID 공개키만 넣습니다.
실제 수신 여부는 선택한 Android 기기 또는 웹 브라우저에서 확인합니다.
자세한 설정과 상태 코드별 조치는 [FCM 구현 안내](../FCM_IMPLEMENTATION.md)를 참고하세요.
`localhost:64017` 회원 웹 앱의 Firebase 설정은 [웹 FCM 로컬 안내](../chagok_app/docs/FCM_WEB_LOCAL.md)를 참고하세요.

## 관리자 인증

- `POST /login_admin`은 `{ id, role }`과 HttpOnly `access_token` 쿠키를 반환합니다. 응답에 `token`은 없습니다.
- Axios는 `withCredentials: true`, 직접 호출하는 fetch는 `credentials: 'include'`로 쿠키를 전송합니다. 토큰을 localStorage에 저장하거나 Authorization 헤더를 만들지 않습니다.
- 로그인 화면과 보호된 경로는 `GET /auth/user`로 `ROLE_ADMIN`을 확인합니다. 서버 연결 오류는 재시도할 수 있으며, 세션 만료로 인한 401은 로그인 화면으로 이동합니다.
- 로그아웃은 `POST /logout_admin`으로 서버에 쿠키 삭제를 요청한 뒤 이동합니다.
- 로컬에서는 웹과 API의 호스트를 맞추세요. 예: `http://localhost:5173` + `.env`의 `VITE_API_URL=http://localhost:8080`. localhost와 127.0.0.1을 섞지 않습니다.
- 서버 CORS에 실제 웹 Origin을 허용하고 credentials를 활성화해야 합니다. 현재 Java 서버는 localhost 개발 Origin을 허용합니다. 배포 시에도 쿠키의 SameSite와 Secure 설정을 웹/API 주소와 HTTPS 구성에 맞게 확인하세요.

검증: `npm test`, `npm run build`. Playwright와 Chromium이 설치되어 있으면 `python tests/admin_auth_browser.py`, `python tests/vehicle_match_browser.py`로 쿠키 로그인과 영상 분석을 검증합니다. 브라우저 테스트는 가짜 API를 사용하며 실제 DB를 변경하지 않습니다.

## Vite 개발 환경

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is enabled on this template. See [this documentation](https://react.dev/learn/react-compiler) for more information.

Note: This will impact Vite dev & build performances.
You can also try [the experimental native React Compiler support in plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react/README.md#rust-react-compiler) by using `compiler: true` in the plugin options instead of using the Babel plugin.

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
