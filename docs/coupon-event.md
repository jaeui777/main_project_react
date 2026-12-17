# 선착순 테스트 쿠폰 이벤트

## 실행과 확인

1. PostgreSQL과 Spring을 기존 방법으로 실행합니다. Spring 기본 주소는 `http://localhost:8080`입니다.
2. React의 기존 `.env`에서 `VITE_API_URL`이 Spring 주소인지 확인하고 `npm run dev`로 실행합니다. 주소를 바꾸면 개발 서버를 재시작합니다.
3. **관리자 로그인 → 설정 → 선착순 쿠폰 이벤트**에서 이름과 수량을 입력하고 시작합니다.
4. Flutter에서 **회원 로그인 → 알림 → 이벤트 카드 → 쿠폰 신청하기**로 참여합니다.
5. 관리자 화면에서 전체·발급·잔여 수량과 대기 인원을 확인합니다. 약 2초마다 조회하며, 수량 소진 시 종료 상태로 바뀝니다.
6. 수동 종료는 새 신청을 막고 대기 중인 신청을 종료합니다. 이미 발급된 결과는 유지됩니다. 새 이벤트를 시작하면 이전 회차의 테스트 결과는 초기화됩니다.

## 연결 구조

- `src/api/eventApi.js`: 기존 Axios client를 재사용합니다. 관리자 JWT가 든 HttpOnly 쿠키를 함께 전송합니다.
- `src/components/event/EventManagementCard.jsx`: 시작·종료 폼, 수량 현황, 자동 종료 표시와 주기적 조회를 담당합니다.
- `src/pages/SettingsPage.jsx`: 설정 메뉴(`/settings`)에 관리 카드를 표시합니다.

| 동작 | API |
| --- | --- |
| 현황 조회 | `GET /api/admin/event` |
| 시작 | `POST /api/admin/event/start` · `{ "name": "이벤트명", "totalQuantity": 100 }` |
| 종료 | `POST /api/admin/event/end` |

조회 응답이 시작·종료 결과를 덮어쓰지 않도록 버전을 비교하고, 화면을 벗어나면 조회 요청과 타이머를 정리합니다. 진행 중에는 이름·수량 변경과 재시작을 막습니다.

## 발급 수량과 대기열 설정

수량 입력만 바꾸면 React의 폼 상태만 변경됩니다. **이벤트 시작**을 누르면 `totalQuantity`가 Spring에 전달되고, 해당 회차의 메모리 필드 `totalQuantity`에 저장됩니다. 시작 요청의 수량이 설정 파일의 기본 수량보다 우선합니다.

`EventProperties.defaultQuantity`나 `application.properties` 파일은 변경되지 않습니다. `queueCapacity`로 서버 시작 시 만든 대기열의 최대 용량, 한 번에 발급할 인원, 발급 주기도 그대로입니다. 예를 들어 대기열 용량이 100명일 때 쿠폰 수량을 10장으로 시작하면 발급 한도는 10장, 대기열 용량은 계속 100명입니다.

진행 중에는 수량을 수정할 수 없습니다. 종료한 뒤 새 이벤트를 시작할 때 새로운 수량을 입력합니다.

## 시연 시 참고

- 전체 지점에 공통으로 적용되는 **하나의 메모리 이벤트**입니다. Spring 재시작 시 내역이 사라집니다.
- 쿠폰 코드는 테스트용이며 실제 정산·할인과 연결하지 않았습니다.
- 발급 인원과 주기는 Spring `application.properties`의 `app.event.process-batch-size`, `app.event.process-interval-ms`를 따릅니다. 발급 수량 입력으로 이 설정이 변경되지는 않습니다. 혼자 신청하면 다음 워커 실행 시 바로 발급될 수 있습니다.
- 대기 과정을 천천히 시연하려면 Spring `application.properties`의 `app.event.process-batch-size=1`, `app.event.process-interval-ms=3000`으로 조정한 뒤 재시작할 수 있습니다. 수량은 시작 폼에서 설정합니다.
- 서로 다른 회원으로 동시에 신청해야 여러 대기 순번이 생깁니다. 같은 회원의 중복 신청은 하나로 처리됩니다.

## 검증

`npm run lint`, `npm test`, `npm run build`를 실행합니다. 관리자 화면의 시작·수동 종료·재시작·품절 상태 표시는 별도의 로컬 테스트 API로 브라우저에서 확인했습니다. 실제 Spring/DB와의 통합 시연은 위 순서로 확인하면 됩니다.
