"""Run with python tests/vehicle_match_browser.py (Playwright and Chromium required)."""

import json
import os
import subprocess
from contextlib import contextmanager
from email import policy
from email.parser import BytesParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Queue
from tempfile import TemporaryDirectory
from threading import Event, Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
ANALYZE_PATH = "/api/vehicle-match/analyze/stream"
PAGE_PATH = "/admin/vehicle-match"
TOKEN = "mock-admin-jwt"
COOKIE = f"access_token={TOKEN}"
SESSION = "mock-session"
FILES = {
    "plateVideo": {"name": "plate.mp4", "mimeType": "video/mp4", "buffer": b"plate clip"},
    "parkingVideo": {"name": "parking.mp4", "mimeType": "video/mp4", "buffer": b"parking clip"},
}
ADMIN_RESPONSES = {
    "/auth/user": {"id": 1, "role": "ADMIN"},
    "/get_admin": {"name": "테스트 관리자", "loginId": "test-admin", "branchId": 1},
    "/get_branch": {"name": "테스트 지점"},
    "/get_registerPendingCount": 0,
}
FIRST_SCAN = {
    "order": 1, "plate": "12가3456", "ocr_candidate": "12가3456", "ocr_status": "OK",
    "votes": 3, "frames_read": 10, "first_seen_sec": 1.5, "last_read_sec": 2.5,
}
FINAL_SCAN = {
    "order": 3, "plate": "56다7890", "ocr_status": "OK", "votes": 7, "frames_read": 12,
}
FIRST_PARKING = {
    "vehicle_id": 31, "entry_order": 1, "plate": "34나5678", "scan_order": 2,
    "first_frame": 5, "last_frame": 60, "first_seen_sec": 0.25, "last_seen_sec": 4,
    "match_status": "MATCHED", "parking_status": "NOT_PARKED", "parking_space_ids": ["A-01"],
    "stationary_sec": 1.2, "tracking_status": "TRACKED", "track_id": 101, "track_ids": [101],
    "identity_uncertain": False, "parking_result": "주차 안됨",
}
SECOND_PARKING = {
    "vehicle_id": 32, "entry_order": 2, "match_status": "QUEUE_EMPTY",
    "parking_status": "NOT_PARKED", "first_seen_sec": 1, "last_seen_sec": 2,
}
RESULT = {
    "session_id": SESSION,
    "scan": {"session_id": SESSION, "scan_results": {"3": "56다7890"}, "vehicles": [FINAL_SCAN]},
    "parking": {
        "session_id": SESSION,
        "matches": {"1": "56다7890"},
        "vehicles": [{**FIRST_PARKING, "entry_order": 1, "plate": "56다7890", "parking_status": "PARKED",
                      "parking_space_ids": ["B-03"], "parking_result": "주차됨"}],
        "remaining_plates": {},
        "available_space_ids": ["B-04"],
        "parking_space_polygons": {
            "B-03": [[5, 20], [90, 20], [90, 80], [5, 80]],
            "B-04": [[110, 20], [190, 20], [190, 80], [110, 80]],
        },
    },
    "extra": {"retained": "원본 JSON"},
}


def line(event_type, data, session=SESSION):
    envelope = {"type": event_type, "data": data}
    if session is not None:
        envelope["session_id"] = session
    return (json.dumps(envelope, ensure_ascii=False) + "\n").encode()


def scan(vehicle=FIRST_SCAN, *, session=SESSION, result=None, **extra):
    return line("scan_vehicle", {"vehicle": vehicle, "result": result or vehicle.get("plate") or "error", **extra}, session)


def parking(vehicle, *, result=None, **extra):
    return line("parking_vehicle", {"vehicle": vehicle, "result": result or vehicle.get("plate", "unmatched"), **extra})


def complete(result=RESULT, *, session=SESSION):
    return line("complete", {"result": result}, session)


@contextmanager
def serve_mock_spring(dist):
    uploads = []
    responses = Queue()

    class Handler(SimpleHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=dist, **kwargs)

        def log_message(self, *_args):
            pass

        def send_json(self, status, data):
            body = json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == "/auth/user" and self.headers.get("Cookie") != COOKIE:
                return self.send_json(401, {"message": "로그인 필요"})
            if path in ADMIN_RESPONSES:
                return self.send_json(200, ADMIN_RESPONSES[path])
            if path == "/subscribe_notification":
                return self.send_json(403, {})
            if path in {"/login", "/parking", "/settings", PAGE_PATH}:
                self.path = "/index.html"
            return super().do_GET()

        def do_POST(self):
            if self.path != ANALYZE_PATH:
                return self.send_json(404, {"message": "요청 경로를 찾을 수 없습니다."})

            uploads.append((
                self.headers.get("Cookie"),
                self.headers.get("Accept"),
                self.headers["Content-Type"],
                self.rfile.read(int(self.headers["Content-Length"])),
            ))
            status, body = responses.get_nowait() if not responses.empty() else (500, {"message": "예상하지 않은 요청"})
            if status != 200 or isinstance(body, dict):
                return self.send_json(status, body)

            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=UTF-8")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            try:
                for part in body:
                    if isinstance(part, Event):
                        if not part.wait(timeout=20):
                            return self.close_connection_now()
                    else:
                        self.wfile.write(f"{len(part):x}\r\n".encode() + part + b"\r\n")
                        self.wfile.flush()
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.close_connection_now()

        def close_connection_now(self):
            self.close_connection = True

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        def release_pending():
            while not responses.empty():
                _, body = responses.get_nowait()
                if isinstance(body, list):
                    for part in body:
                        if isinstance(part, Event):
                            part.set()

        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", uploads, responses
        finally:
            release_pending()
            server.shutdown()
            thread.join()


def assert_upload(upload):
    cookie, accept, content_type, body = upload
    assert cookie == COOKIE, cookie
    assert accept == "application/x-ndjson", accept
    assert content_type.startswith("multipart/form-data; boundary="), content_type
    multipart = BytesParser(policy=policy.default).parsebytes(
        f"Content-Type: {content_type}\r\n\r\n".encode() + body,
    )
    assert multipart.is_multipart() and not multipart.defects, multipart.defects
    parts = [
        (part.get_param("name", header="Content-Disposition"), part.get_filename(),
         part.get_content_type(), part.get_payload(decode=True))
        for part in multipart.iter_parts()
    ]
    expected = [(field, file["name"], file["mimeType"], file["buffer"]) for field, file in FILES.items()]
    assert sorted(parts) == sorted(expected), parts


def pick_videos(page):
    main = page.get_by_role("main")
    analyze = main.get_by_role("button", name="매칭 분석", exact=True)
    expect(analyze).to_be_disabled()
    main.get_by_label("번호판 영상", exact=True).set_input_files(FILES["plateVideo"])
    expect(main.get_by_text("plate.mp4", exact=True)).to_be_visible()
    expect(analyze).to_be_disabled()
    main.get_by_label("주차 영상", exact=True).set_input_files(FILES["parkingVideo"])
    expect(main.get_by_text("parking.mp4", exact=True)).to_be_visible()
    expect(analyze).to_be_enabled()
    return analyze


def test_success(page, analyze, uploads, responses):
    continue_utf8, continue_scan, continue_parking, send_update, finish = (Event() for _ in range(5))
    first_line = scan()
    split = first_line.index("가".encode()) + 1
    page.evaluate("""() => {
        window.vehicleMatchChunkSizes = [];
        const read = ReadableStreamDefaultReader.prototype.read;
        ReadableStreamDefaultReader.prototype.read = async function (...args) {
            const chunk = await read.apply(this, args);
            if (chunk.value) window.vehicleMatchChunkSizes.push(chunk.value.byteLength);
            return chunk;
        };
    }""")
    ocr_failure = {"order": 9, "plate": None, "ocr_candidate": "99오9999", "ocr_status": "FAIL", "votes": 1}
    corrected_scan = {**FIRST_SCAN, "order": 2, "plate": "34나5678", "ocr_candidate": "34나5678"}
    report = {"session_id": SESSION, "vehicles": [corrected_scan], "scan_results": {"2": "34나5678"},
              "ai_service_status": "CONNECTED"}
    updated = {
        "vehicle_id": 31, "entry_order": 3, "parking_status": "PARKED", "parking_space_ids": ["B-02"],
        "parking_result": "주차됨", "stationary_sec": 4.5, "last_seen_sec": 6, "tracking_status": "RECOVERED",
        "tracking_gaps": [{"last_seen_sec": 2, "duration_sec": 0.5, "recovered": True, "exceeded_grace": True}],
    }
    update = parking(updated, result="34나5678", version=2)
    duplicate = parking({**updated, "entry_order": 0, "parking_status": "NOT_PARKED"}, result="34나5678", version=1)
    responses.put((200, [
        first_line[:split], continue_utf8, first_line[split:],
        continue_scan, scan(ocr_failure) + line("scan_complete", report),
        continue_parking, parking(FIRST_PARKING, version=1) + parking(SECOND_PARKING),
        send_update, update[:37], update[37:] + duplicate, finish, complete(),
    ]))

    phase = page.locator("#vm-phase")
    scan_table = page.get_by_role("table", name="번호판 OCR 상세 결과")
    rows = page.locator("[data-vehicle-id]")
    try:
        # Both events occur in the same browser turn, before React can disable the button.
        analyze.evaluate("(button) => { button.click(); button.form.requestSubmit(); }")
        pending = page.get_by_role("button", name="분석 중", exact=True)
        expect(pending).to_be_disabled()
        pending.evaluate("(button) => button.form.requestSubmit()")
        expect(phase).to_have_text("번호판 스캔 중")
        page.wait_for_function("length => window.vehicleMatchChunkSizes.includes(length)", arg=split)
        expect(scan_table).to_have_count(0)
        continue_utf8.set()
        expect(scan_table.get_by_text("12가3456", exact=True).first).to_be_visible()
        expect(scan_table.get_by_text("3회", exact=True)).to_be_visible()
        expect(page.get_by_role("heading", name="결과값", exact=True)).to_have_count(0)
        expect(page.get_by_role("term").filter(has_text="마지막 갱신").locator("..").locator("time")).to_have_count(1)
        assert len(uploads) == 1

        continue_scan.set()
        expect(phase).to_have_text("주차 분석 중")
        expect(scan_table.get_by_text("12가3456", exact=True)).to_have_count(0)
        expect(scan_table.get_by_text("34나5678", exact=True).first).to_be_visible()
        expect(page.locator("[data-scan-order]")).to_have_count(1)
        expect(page.get_by_role("term").filter(has_text="AI 서비스 연결").locator("..")).to_contain_text("연결됨")

        continue_parking.set()
        expect(rows).to_have_count(2)
        expect(rows.first).to_have_attribute("data-vehicle-id", "31")
        expect(rows.first).to_contain_text("잠정 결과")
        expect(page.get_by_role("button", name="A-01", exact=False)).to_be_visible()
        page.get_by_role("button", name="A-01", exact=False).click()
        dialog = page.get_by_role("dialog")
        expect(dialog).to_contain_text("A-01")

        send_update.set()
        expect(dialog).to_contain_text("B-02")
        expect(dialog).to_contain_text("A-01")
        expect(dialog).to_contain_text("4.5초")
        expect(dialog).to_contain_text("추적 복구")
        dialog.get_by_role("button", name="닫기").click()
        expect(rows).to_have_count(2)
        expect(rows.first).to_have_attribute("data-vehicle-id", "32")
        expect(rows.last).to_have_attribute("data-vehicle-id", "31")
        expect(rows.last).to_contain_text("매칭 성공")
        expect(rows.last).to_contain_text("주차 완료")
        expect(rows.last).to_contain_text("34나5678")
        expect(page.get_by_role("button", name="A-01", exact=False)).to_have_count(0)
        expect(page.get_by_role("button", name="B-02", exact=False)).to_be_visible()
        expect(page.locator(".vm-events").get_by_text("번호판 인식 성공", exact=True)).to_have_count(2)
        expect(page.locator(".vm-events").get_by_text("추적 복구", exact=True)).to_have_count(1)
        expect(page.locator(".vm-timeline__marker")).to_have_count(1)

        query = page.get_by_role("searchbox", name="차량 검색")
        query.fill("31")
        page.get_by_role("group", name="차량 필터").get_by_role("button", name="주차 완료", exact=True).click()
        sort = page.get_by_role("combobox", name="차량 정렬", exact=True)
        sort.select_option("stationary")

        finish.set()
        expect(phase).to_have_text("완료")
        expect(page.get_by_role("heading", name="결과값", exact=True)).to_be_visible()
        assert page.locator(".vehicle-match__result").text_content() == json.dumps(RESULT, ensure_ascii=False, indent=2)
        expect(scan_table.get_by_text("56다7890", exact=True)).to_be_visible()
        expect(scan_table.get_by_text("34나5678", exact=True)).to_have_count(0)
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text("B-03")
        expect(rows.first).to_contain_text("56다7890")
        expect(rows.first).not_to_contain_text("잠정 결과")
        expect(page.get_by_role("button", name="B-04", exact=False)).to_contain_text("주차 가능")
        expect(page.get_by_role("progressbar", name="주차 완료율")).to_have_attribute("value", "1")
        expect(page.get_by_role("progressbar", name="번호판 매칭률")).to_have_attribute("max", "1")
        expect(query).to_have_value("31")
        expect(sort).to_have_value("stationary")
        expect(page.get_by_role("group", name="차량 필터").get_by_role("button", name="주차 완료", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(analyze).to_be_enabled()
        assert len(uploads) == 1
        query.clear()
        page.get_by_role("group", name="차량 필터").get_by_role("button", name="전체", exact=True).click()
    finally:
        for gate in (continue_utf8, continue_scan, continue_parking, send_update, finish):
            gate.set()


def test_failures(page, analyze, uploads, responses):
    failures = [
        (422, {"message": "두 영상의 촬영 시각을 확인해 주세요.", "detail": "message 우선"}, "두 영상의 촬영 시각을 확인해 주세요.", False),
        (422, {"detail": "번호판을 처리할 수 없습니다"}, "번호판을 처리할 수 없습니다", False),
        (503, {"detail": ["parking analysis unavailable"]}, '[\n  "parking analysis unavailable"\n]', False),
        (200, [scan(), parking(FIRST_PARKING), line("error", {"stage": "parking", "status": 502, "message": "주차 분석에 실패했습니다.", "detail": "AI 연결 종료"})],
         "주차 분석에 실패했습니다.", True),
        (200, [scan(), parking(FIRST_PARKING), complete()[:-1]], "완료 이벤트를 받기 전에", True),
        (200, [scan()], "완료 이벤트를 받기 전에", True),
        (200, {"result": RESULT}, "NDJSON 스트림이 필요합니다.", False),
        (200, [b"{wrong json}\n"], "JSON을 읽을 수 없습니다.", False),
        (200, [line("parking_vehicle", {"result": "error", "vehicle": {}})], "이벤트 형식이 올바르지 않습니다.", False),
        (200, [scan(session=None)], "세션 ID가 올바르지 않습니다.", False),
        (200, [scan() + scan(session="other")], "세션 ID가 올바르지 않습니다.", True),
        (200, [scan(), complete({**RESULT, "session_id": "other"})], "세션 ID가 올바르지 않습니다.", True),
    ]
    for index, (status, body, expected, partial) in enumerate(failures, start=2):
        responses.put((status, body))
        analyze.click()
        expect(page.locator("#vm-phase")).to_have_text("오류")
        alert = page.get_by_role("alert")
        expect(alert).to_contain_text(expected)
        if expected == "주차 분석에 실패했습니다.":
            expect(alert).to_contain_text("주차 분석 오류 (502)")
            expect(alert).to_contain_text("AI 연결 종료")
            expect(page.locator("[data-vehicle-id='31']")).to_contain_text("미완료")
        if partial:
            expect(page.locator("[data-scan-order='1']")).to_contain_text("미완료")
            expect(page.locator("[data-scan-order='1']")).to_contain_text("12가3456")
        else:
            expect(page.locator("[data-scan-order]")).to_have_count(0)
        expect(page.get_by_role("heading", name="결과값", exact=True)).to_have_count(0)
        expect(analyze).to_be_enabled()
        assert len(uploads) == index, (expected, len(uploads))


def test_abort_and_new_session(page, origin, analyze, uploads, responses):
    release_old = Event()
    other = {"session_id": "new-session", "scan": {"vehicles": []}, "parking": {"vehicles": []}}
    count = len(uploads)
    responses.put((200, [scan(), release_old, complete()]))
    try:
        analyze.click()
        expect(page.locator("[data-scan-order='1']")).to_be_visible()
        with page.expect_event("requestfailed", predicate=lambda request: request.url.endswith(ANALYZE_PATH)) as failed:
            page.get_by_role("navigation", name="주 메뉴").get_by_role("link", name="설정", exact=True).click()
        assert failed.value.failure, "Navigating away did not abort the active stream."
        expect(page).to_have_url(origin + "/parking")
        navigation = page.get_by_role("navigation", name="주 메뉴")
        navigation.get_by_role("button", name="CCTV 인식 하위 메뉴").click()
        navigation.get_by_role("link", name="번호판 매칭", exact=True).click()
        analyze = pick_videos(page)
        responses.put((200, [complete(other, session="new-session")]))
        analyze.click()
        expect(page.locator("#vm-phase")).to_have_text("완료")
        release_old.set()
        expect(page.locator(".vehicle-match__result")).to_contain_text("new-session")
        expect(page.locator("[data-scan-order]")).to_have_count(0)
        assert len(uploads) == count + 2
    finally:
        release_old.set()

    responses.put((401, {"message": "관리자 토큰이 만료되었습니다."}))
    analyze.click()
    expect(page).to_have_url(origin + "/login")
    assert len(uploads) == count + 3


def test_vehicle_match(page, origin, uploads, responses):
    page.goto(origin + PAGE_PATH)
    expect(page).to_have_url(origin + "/login")
    page.context.add_cookies([{"name": "access_token", "value": TOKEN, "url": origin, "httpOnly": True}])
    page.goto(origin + "/settings")
    page.get_by_role("button", name="내 계정").click()
    expect(page.get_by_text("테스트 관리자", exact=True)).to_be_visible()
    navigation = page.get_by_role("navigation", name="주 메뉴")
    settings = navigation.get_by_role("button", name="설정 하위 메뉴")
    settings.click()
    expect(navigation.get_by_role("link", name="주차장·구역·주차면 관리", exact=True)).to_have_attribute("href", "/parking")
    expect(navigation.get_by_role("link", name="이벤트 관리", exact=True)).to_have_attribute("href", "/settings")
    navigation.get_by_role("button", name="CCTV 인식 하위 메뉴").click()
    navigation.get_by_role("link", name="번호판 매칭", exact=True).click()
    expect(page).to_have_url(origin + PAGE_PATH)
    expect(navigation.locator('a[href="/admin/vehicle-match"]')).to_have_attribute("aria-current", "page")
    heading = page.get_by_role("heading", name="AI 실시간 주차 관제", exact=True)
    expect(heading.locator("..")).to_have_css("position", "absolute")

    page.set_viewport_size({"width": 390, "height": 840})
    assert page.evaluate("document.documentElement.scrollWidth") == 390
    page.set_viewport_size({"width": 1280, "height": 900})

    analyze = pick_videos(page)
    test_success(page, analyze, uploads, responses)
    test_failures(page, analyze, uploads, responses)
    test_abort_and_new_session(page, origin, analyze, uploads, responses)
    for upload in uploads:
        assert_upload(upload)


def main():
    with TemporaryDirectory(prefix="vehicle-match-") as dist:
        with serve_mock_spring(dist) as (origin, uploads, responses):
            subprocess.run(
                ["node", str(ROOT / "node_modules/vite/bin/vite.js"), "build", "--outDir", dist],
                cwd=ROOT,
                env={**os.environ, "VITE_API_URL": origin},
                check=True,
            )

            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL"), timeout=15000)
                try:
                    page = browser.new_page()
                    page.set_default_timeout(10000)
                    # Block external assets without routing the mock stream through Playwright.
                    page.route(
                        lambda url: not url.startswith(f"{origin}/"),
                        lambda route: route.abort(),
                    )
                    test_vehicle_match(page, origin, uploads, responses)
                finally:
                    browser.close()

    print("Vehicle match browser test passed.")


if __name__ == "__main__":
    main()
