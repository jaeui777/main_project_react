# 관리자 “분석하기 > 출차 번호판 인식” React 연결 가이드

출차 번호판 인식(`/admin/nagagi`)은 앱 라우터, 사이드바의 **분석하기 > 출차 번호판 인식**, 로그아웃 스토어 초기화에 연결되어 있습니다. 아래 diff는 적용된 연결 내역입니다.

기존 **실시간 출차 분석**은 주차면 이탈 감지를, **출차 번호판 인식**은 출구 영상 OCR 및 최종 출차 처리를 담당합니다.

---

## 신규 추가된 파일 목록

- `src/api/nagagiApi.js` — `/api/admin/nagagi/v1` API 클라이언트, NDJSON 스트림 파서, 상태·요금 표시 유틸
- `src/stores/nagagiStoreCore.js` — 페이지 수명과 분리된 상태·스트림·재연결·복구·폴링 코어
- `src/stores/nagagiStore.js` — 모듈 수준 singleton `nagagiStore` 및 `resetNagagiStore`
- `src/pages/NagagiPage.jsx` — 나가기 메인 페이지, 원본 영상 플레이어, 차량별 결과 테이블
- `src/pages/NagagiPage.css` — `.ngg` 스코프로 격리된 전용 스타일
- `tests/nagagi.test.js` — API 계약, 스토어 수명·재연결·출차 규칙, SSR 렌더링 검증 테스트

---

## 1. 라우트 등록 (`src/App.jsx`)

- import 추가 위치: `src/App.jsx` 28행 (`WookExitPage` import 바로 아래)
- Route 추가 위치: `src/App.jsx` 50행 (`admin/wook-exit` 라우트 바로 아래, `<Route element={<AdminLayout />}>` 내부)

```diff
--- a/src/App.jsx
+++ b/src/App.jsx
@@ -26,6 +26,7 @@ import WookLiveAnalysisPage from './pages/WookLiveAnalysisPage.jsx'
 import WookParkingHistoryPage from './pages/WookParkingHistoryPage.jsx'
 import WookParkingOnlyPage from './pages/WookParkingOnlyPage.jsx'
 import WookExitPage from './pages/WookExitPage.jsx'
+import NagagiPage from './pages/NagagiPage.jsx'
 
 // 관리자 웹 라우트. 메뉴 목록은 components/layout/Sidebar.jsx에 있습니다.
 function App() {
@@ -48,6 +49,7 @@ function App() {
           <Route path="admin/wook-parking-history" element={<WookParkingHistoryPage />} />
           <Route path="admin/wook-live-analysis" element={<WookLiveAnalysisPage />} />
           <Route path="admin/wook-exit" element={<WookExitPage />} />
+          <Route path="admin/nagagi" element={<NagagiPage />} />
           <Route path="violations" element={<ViolationPage />} />
           <Route path="zones" element={<ZonePage />} />
           <Route path="parking" element={<ParkingManagePage />} />
```

---

## 2. 사이드바 메뉴 등록 (`src/utils/sidebarNavigation.js`)

- 추가 위치: `src/utils/sidebarNavigation.js` 64~69행 (`분석하기` 그룹의 `children` 배열, `실시간 출차 분석`과 `주차 현황 확인` 사이 또는 팀 합의 위치)

```diff
--- a/src/utils/sidebarNavigation.js
+++ b/src/utils/sidebarNavigation.js
@@ -64,6 +64,7 @@ export function buildSidebarNavigation(floors = []) {
         { to: '/admin/wook-analysis/v2', label: '입차, 주차하기' },
         { to: '/admin/wook-live-analysis', label: '실시간 입차 분석' },
         { to: '/admin/wook-exit', label: '실시간 출차 분석' },
+        { to: '/admin/nagagi', label: '출차 번호판 인식' },
         { to: '/admin/wook-parking-history', label: '주차 현황 확인' },
       ],
     },
```

`tests/sidebarNavigation.test.js`의 메뉴 목록 및 `/admin/nagagi` 활성 상태 검증도 함께 반영되어 있습니다.

---

## 3. 로그아웃 시 스토어 초기화 연결 (`src/api/adminApi.js`)

- 추가 위치: `src/api/adminApi.js` 5행 및 19행 (`logoutAdmin` 내부)
- 계정 전환 시 `nagagiStore`의 `adminId:branchId` 스코프를 격리하며, 로그아웃 시 인메모리 스트림과 `sessionStorage` 복구 키를 즉시 정리합니다.

```diff
--- a/src/api/adminApi.js
+++ b/src/api/adminApi.js
@@ -3,6 +3,7 @@ import { resetWookAnalysisStore } from '../stores/wookAnalysisStoreV2.js'
 import { resetWookParkingOnlyStore } from '../stores/wookParkingOnlyStore.js'
 import { resetWookLiveAnalysisStore } from '../stores/wookLiveAnalysisStore.js'
 import { resetWookExitStore } from '../stores/wookExitStore.js'
+import { resetNagagiStore } from '../stores/nagagiStore.js'
 
 // 토큰 주인 확인: { id, role }
 export async function getLoginUser() {
@@ -17,6 +18,7 @@ export async function logoutAdmin() {
   resetWookParkingOnlyStore()
   resetWookLiveAnalysisStore()
   resetWookExitStore()
+  resetNagagiStore()
 }
 
 // 관리자 1명 조회 (같은 지점 관리자만 가능)
```

---

## 4. 백엔드 연동 확인 사항 (`/api/admin/nagagi/v1`)

Python은 기본 `python AppStart.py`로 `/nagagi/v1/plate/stream`을 제공합니다. Spring의 기존 앱 결제 흐름 연결 여부는 `chagok_java/docs/nagagi-spring-integration.md`를 참고하세요.

1. `POST /api/admin/nagagi/v1/sessions` (`multipart/form-data`: `file`, `requestId` → `202 { sessionId, analysisStatus, lastSeq, mediaUrl }`)
2. `GET /api/admin/nagagi/v1/sessions/latest` (없으면 `204`)
3. `GET /api/admin/nagagi/v1/sessions/{sessionId}` (`{ sessionId, analysisStatus, progress, lastSeq, mediaUrl, detections }`)
4. `GET /api/admin/nagagi/v1/sessions/{sessionId}/events?afterSeq=0` (`application/x-ndjson`, `{ schemaVersion: 1, sessionId, seq, type, data }`)
5. `GET /api/admin/nagagi/v1/sessions/{sessionId}/media` (Range 요청 지원)
6. `POST /api/admin/nagagi/v1/sessions/{sessionId}/detections/{detectionId}/exit` (`{ requestId }` → 최신 `detection`, 출차 중이 아니면 `409`)
7. `POST /api/admin/nagagi/v1/sessions/{sessionId}/cancel` (사용자 명시적 중단 시에만 호출)
