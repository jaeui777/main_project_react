"""Run with python tests/vehicle_match_browser.py.

Install the browser test dependencies with python -m pip install playwright
and python -m playwright install chromium. Install the app's npm dependencies
before running the test. Set PLAYWRIGHT_CHANNEL=chrome to use installed Chrome.
"""

import json
import os
import subprocess
from contextlib import contextmanager
from email import policy
from email.parser import BytesParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Lock, Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
ANALYZE_PATH = "/api/vehicle-match/analyze"
PAGE_PATH = "/admin/vehicle-match"
TOKEN = "mock-admin-jwt"
ERROR_RESPONSES = [
    (
        422,
        {"message": "두 영상의 촬영 시각을 확인해 주세요."},
        "두 영상의 촬영 시각을 확인해 주세요.",
    ),
    (
        422,
        {"detail": "번호판을 처리할 수 없습니다"},
        "번호판을 처리할 수 없습니다",
    ),
    (
        503,
        {"detail": ["parking analysis unavailable"]},
        '[\n  "parking analysis unavailable"\n]',
    ),
]
RESULT = {
    "session_id": "mock-session",
    "scan": {
        "scan_results": [
            {"plate": "12가3456", "error": None},
            {"plate": None, "error": "번호판 인식 실패"},
        ],
    },
    "parking": {
        "matches": [{"plate": "12가3456", "vehicle_id": 1}],
        "vehicles": [{"id": 1}, {"id": 2, "unmatched": True}],
        "remaining_plates": ["34나5678"],
        "unmatched": [{"vehicle_id": 2}],
    },
}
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


@contextmanager
def serve_mock_spring(dist):
    uploads = []
    uploads_lock = Lock()
    first_upload_received = Event()
    release_success = Event()

    class Handler(SimpleHTTPRequestHandler):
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
            if path in ADMIN_RESPONSES:
                return self.send_json(200, ADMIN_RESPONSES[path])
            if path == "/subscribe_notification":
                return self.send_json(403, {})
            if path in {"/login", "/settings", PAGE_PATH}:
                self.path = "/index.html"
            return super().do_GET()

        def do_POST(self):
            if self.path != ANALYZE_PATH:
                return self.send_json(404, {"message": "요청 경로를 찾을 수 없습니다."})

            upload = (
                self.headers.get("Authorization"),
                self.headers["Content-Type"],
                self.rfile.read(int(self.headers["Content-Length"])),
            )
            with uploads_lock:
                uploads.append(upload)
                upload_number = len(uploads)

            if 2 <= upload_number <= len(ERROR_RESPONSES) + 1:
                status, response, _ = ERROR_RESPONSES[upload_number - 2]
                return self.send_json(status, response)
            if upload_number != 1:
                return self.send_json(500, {"message": "예상하지 않은 추가 요청"})

            first_upload_received.set()
            if release_success.wait(timeout=15):
                return self.send_json(200, {"result": RESULT})
            return self.send_json(500, {"message": "테스트 응답 제한 시간 초과"})

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            origin = f"http://127.0.0.1:{server.server_port}"
            yield origin, uploads, first_upload_received, release_success
        finally:
            release_success.set()
            server.shutdown()
            thread.join()


def assert_upload(upload):
    authorization, content_type, body = upload
    assert authorization == f"Bearer {TOKEN}", authorization
    assert content_type.startswith("multipart/form-data; boundary="), content_type
    multipart = BytesParser(policy=policy.default).parsebytes(
        f"Content-Type: {content_type}\r\n\r\n".encode() + body,
    )
    assert multipart.is_multipart() and not multipart.defects, multipart.defects

    parts = [
        (
            part.get_param("name", header="Content-Disposition"),
            part.get_filename(),
            part.get_content_type(),
            part.get_payload(decode=True),
        )
        for part in multipart.iter_parts()
    ]
    expected = [
        (field, file["name"], file["mimeType"], file["buffer"])
        for field, file in FILES.items()
    ]
    assert sorted(parts) == sorted(expected), parts


def test_vehicle_match(page, origin, uploads, first_upload_received, release_success):
    page.goto(origin + PAGE_PATH)
    expect(page).to_have_url(origin + "/login")
    expect(page.get_by_role("heading", name="번호판 매칭")).to_have_count(0)

    page.evaluate("(token) => localStorage.setItem('token', token)", TOKEN)
    page.goto(origin + "/settings")
    sidebar = page.get_by_role("complementary")
    expect(sidebar.get_by_text("테스트 관리자", exact=True)).to_be_visible()
    link = sidebar.get_by_role("link", name="번호판 매칭", exact=True)
    link.click()
    expect(page).to_have_url(origin + PAGE_PATH)
    expect(link).to_have_attribute("aria-current", "page")
    expect(link).to_contain_class("is-active")

    main = page.get_by_role("main")
    expect(main.get_by_role("heading", name="번호판 매칭", exact=True)).to_be_visible()
    analyze = main.get_by_role("button", name="매칭 분석", exact=True)
    expect(analyze).to_be_disabled()

    main.get_by_label("번호판 영상", exact=True).set_input_files(FILES["plateVideo"])
    expect(main.get_by_text("plate.mp4", exact=True)).to_be_visible()
    expect(analyze).to_be_disabled()

    main.get_by_label("주차 영상", exact=True).set_input_files(FILES["parkingVideo"])
    expect(main.get_by_text("parking.mp4", exact=True)).to_be_visible()
    expect(analyze).to_be_enabled()

    # Exercise two submit events within the same browser turn.
    analyze.evaluate("(button) => { button.click(); button.form.requestSubmit(); }")
    pending = main.get_by_role("button", name="분석 중", exact=True)
    expect(pending).to_be_disabled()
    assert first_upload_received.wait(timeout=5), "Spring did not receive the upload."
    pending.evaluate("(button) => button.form.requestSubmit()")

    release_success.set()
    expect(main.get_by_role("heading", name="결과값", exact=True)).to_be_visible()
    assert main.locator("pre").text_content() == json.dumps(RESULT, ensure_ascii=False, indent=2)
    expect(analyze).to_be_enabled()
    assert len(uploads) == 1, f"Expected one analysis POST, received {len(uploads)}."
    assert_upload(uploads[0])

    for count, (_, _, error_message) in enumerate(ERROR_RESPONSES, start=2):
        analyze.click()
        expect(main.get_by_role("alert")).to_have_text(error_message)
        expect(analyze).to_be_enabled()
        assert len(uploads) == count, f"Expected {count} analysis POSTs, received {len(uploads)}."
        assert_upload(uploads[count - 1])


def main():
    with TemporaryDirectory(prefix="vehicle-match-") as dist:
        with serve_mock_spring(dist) as (origin, uploads, received, release):
            subprocess.run(
                ["node", str(ROOT / "node_modules/vite/bin/vite.js"), "build", "--outDir", dist],
                cwd=ROOT,
                env={**os.environ, "VITE_API_URL": origin},
                check=True,
            )

            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL"))
                try:
                    page = browser.new_page()
                    page.route(
                        "**/*",
                        lambda route: (
                            route.continue_()
                            if route.request.url.startswith(f"{origin}/")
                            else route.abort()
                        ),
                    )
                    test_vehicle_match(page, origin, uploads, received, release)
                finally:
                    browser.close()

    print("Vehicle match browser test passed.")


if __name__ == "__main__":
    main()
