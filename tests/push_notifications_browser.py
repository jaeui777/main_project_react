"""Run with python tests/push_notifications_browser.py (Playwright/Chromium required)."""

import json
import os
import subprocess
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Empty, Queue
from tempfile import TemporaryDirectory
from threading import Event, Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PAGE_PATH = "/notifications/send"
TARGETS_PATH = "/api/admin/push/test/targets"
SEND_PATH = "/api/admin/push/test"
TOKEN = "mock-push-admin-cookie"
FIRST_ID = "550e8400-e29b-41d4-a716-446655440001"
SECOND_ID = "550e8400-e29b-41d4-a716-446655440002"
FIRST = {"installationId": FIRST_ID, "memberId": 1, "platform": "ANDROID"}
SECOND = {"installationId": SECOND_ID, "memberId": 2, "platform": "WEB"}
ADMIN_RESPONSES = {
    "/auth/user": {"id": 1, "role": "ROLE_ADMIN"},
    "/get_admin": {"adminId": 1, "name": "발송 관리자", "loginId": "test-admin", "branchId": 1},
    "/get_branch": {"name": "테스트 지점"},
    "/get_registerPendingCount": 0,
    "/get_notificationAll": {"unreadCount": 0, "notifications": []},
    "/get_dashboard": {"branchName": "테스트 지점", "floors": [], "entries": 0,
                       "seat": {"occupied": 0, "total": 0, "empty": 0}},
}


@contextmanager
def serve_mock_spring(dist):
    state = {"installations": [FIRST], "targets_status": 200, "send_status": 204,
             "streams": [], "subscriptions": 0, "requests": [], "sent": [],
             "target_delays": Queue()}
    stopped = Event()

    class Handler(SimpleHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=dist, **kwargs)

        def log_message(self, *_args):
            pass

        def reply(self, status, data=None):
            body = json.dumps(data).encode() if data is not None else b""
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=UTF-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def record(self):
            path = urlsplit(self.path).path
            state["requests"].append((self.command, path, self.headers.get("Cookie"),
                                      self.headers.get("Authorization")))
            return path

        def authenticated(self):
            return self.headers.get("Cookie") == f"access_token={TOKEN}"

        def do_GET(self):
            path = self.record()
            if path in ADMIN_RESPONSES or path in {TARGETS_PATH, "/subscribe_notification"}:
                if not self.authenticated():
                    return self.reply(401, {"message": "관리자 로그인 필요"})
            if path in ADMIN_RESPONSES:
                return self.reply(200, ADMIN_RESPONSES[path])
            if path == TARGETS_PATH:
                if state["targets_status"] != 200:
                    return self.reply(state["targets_status"], {"message": "기기 조회 일시 실패"})
                installations = state["installations"]
                try:
                    started, release, completed = state["target_delays"].get_nowait()
                except Empty:
                    return self.targets(installations)
                started.set()
                release.wait(timeout=10)
                try:
                    return self.targets(installations)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    self.close_connection = True
                    return
                finally:
                    completed.set()
            if path == "/subscribe_notification":
                return self.stream()
            if path in {PAGE_PATH, "/settings", "/dashboard", "/login"}:
                self.path = "/index.html"
            return super().do_GET()

        def targets(self, installations):
            return self.reply(200, {"firebaseEnabled": True, "defaultInstallationId": None,
                                    "installations": installations})

        def do_POST(self):
            path = self.record()
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            if not self.authenticated():
                return self.reply(401, {"message": "관리자 로그인 필요"})
            if path != SEND_PATH:
                return self.reply(404, {"message": "알 수 없는 요청"})
            state["sent"].append(json.loads(raw))
            if state["send_status"] != 204:
                return self.reply(state["send_status"], {"message": "연결이 해제된 기기입니다."})
            return self.reply(204)

        def stream(self):
            events = Queue()
            state["streams"].append(events)
            state["subscriptions"] += 1
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=UTF-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()

            def chunk(data):
                self.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")
                self.wfile.flush()

            try:
                chunk(b"event: connect\ndata: connected\n\n")
                while not stopped.is_set():
                    try:
                        event = events.get(timeout=0.2)
                    except Empty:
                        chunk(b": heartbeat\n\n")
                        continue
                    if event is None:
                        self.wfile.write(b"0\r\n\r\n")
                        self.wfile.flush()
                        return
                    chunk(f"event: {event}\ndata: changed\n\n".encode())
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.close_connection = True
            finally:
                state["streams"].remove(events)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", state
        finally:
            stopped.set()
            server.shutdown()
            thread.join()


def broadcast(state, event="push-installations-changed"):
    for events in list(state["streams"]):
        events.put(event)


def run(page, origin, state):
    page.context.add_cookies([{"name": "access_token", "value": TOKEN, "url": origin,
                              "httpOnly": True, "sameSite": "Lax"}])
    page.goto(origin + "/settings")
    link = page.get_by_role("complementary").get_by_role("link", name="공지사항 보내기", exact=True)
    expect(link).to_be_visible()
    link.click()
    expect(page).to_have_url(origin + PAGE_PATH)
    expect(link).to_have_attribute("aria-current", "page")
    expect(page.get_by_role("heading", name="공지사항 보내기", exact=True)).to_be_visible()
    expect(page.get_by_role("heading", name="앱 테스트 알림", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="닫기", exact=True)).to_have_count(0)

    target = page.get_by_label("수신 기기", exact=True)
    refresh = page.get_by_role("button", name="기기 목록 새로고침", exact=True)
    send = page.get_by_role("button", name="선택 기기로 발송", exact=True)
    expect(target).to_have_value(FIRST_ID)
    expect(send).to_be_enabled()

    # A current selection survives refresh, but deletion cannot silently select another member.
    state["installations"] = [FIRST, SECOND]
    refresh.click()
    expect(target.locator("option")).to_have_count(3)
    expect(target).to_have_value(FIRST_ID)
    state["installations"] = [SECOND]
    refresh.click()
    expect(target.locator(f'option[value="{FIRST_ID}"]')).to_have_count(0)
    expect(target).to_have_value("")
    expect(send).to_be_disabled()
    target.select_option(SECOND_ID)
    send.click()
    expect(page.get_by_text("Firebase가 발송 요청을 수락했습니다.", exact=False)).to_be_visible()
    assert state["sent"] == [{"installationId": SECOND_ID}]

    # Exercise the real SSE parser and provider, rather than dispatching its browser event directly.
    state["installations"] = []
    broadcast(state)
    expect(target.locator("option")).to_have_count(1)
    expect(target).to_have_value("")
    expect(send).to_be_disabled()
    state["installations"] = [FIRST, SECOND]
    broadcast(state)
    expect(target.locator("option")).to_have_count(3)
    expect(target).to_have_value("")
    target.select_option(FIRST_ID)

    # An unavailable API preserves the last list while disabling sends until a fresh read succeeds.
    state["targets_status"] = 503
    refresh.click()
    expect(page.get_by_text("기기 조회 일시 실패", exact=True)).to_be_visible()
    expect(target.locator("option")).to_have_count(3)
    expect(target).to_have_value(FIRST_ID)
    expect(send).to_be_disabled()
    state["targets_status"] = 200
    refresh.click()
    expect(page.get_by_text("기기 조회 일시 실패", exact=True)).to_have_count(0)
    expect(target).to_have_value(FIRST_ID)
    expect(send).to_be_enabled()

    # If a disconnect occurs just before sending, the rejected send also reconciles the list.
    state["installations"] = [SECOND]
    state["send_status"] = 404
    send.click()
    expect(target.locator(f'option[value="{FIRST_ID}"]')).to_have_count(0)
    expect(target).to_have_value("")
    expect(send).to_be_disabled()
    assert state["sent"][-1] == {"installationId": FIRST_ID}
    state["send_status"] = 204
    target.select_option(SECOND_ID)

    # Changes made while disconnected must appear after the server reconnects the same SSE stream.
    subscriptions = state["subscriptions"]
    state["installations"] = [FIRST]
    broadcast(state, None)
    expect(target.locator(f'option[value="{SECOND_ID}"]')).to_have_count(0)
    expect(target).to_have_value("")
    assert state["subscriptions"] > subscriptions
    target.select_option(FIRST_ID)

    # Returning to the tab also reads current state when an event was missed.
    state["installations"] = [SECOND]
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(target.locator(f'option[value="{FIRST_ID}"]')).to_have_count(0)
    expect(target).to_have_value("")

    # A delayed read from before the disconnect must not restore a deleted target.
    state["installations"] = [FIRST, SECOND]
    refresh.click()
    expect(target.locator("option")).to_have_count(3)
    target.select_option(SECOND_ID)
    started, release, completed = Event(), Event(), Event()
    state["target_delays"].put((started, release, completed))
    refresh.click()
    assert started.wait(timeout=5), "The delayed target query did not start."
    state["installations"] = [FIRST]
    broadcast(state)
    expect(target.locator(f'option[value="{SECOND_ID}"]')).to_have_count(0)
    expect(target).to_have_value("")
    release.set()
    assert completed.wait(timeout=5), "The obsolete target query did not finish."
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    expect(target.locator(f'option[value="{SECOND_ID}"]')).to_have_count(0)
    expect(target).to_have_value("")

    # Route refresh retains the page and loads the server's current single target.
    page.reload()
    expect(page).to_have_url(origin + PAGE_PATH)
    expect(target).to_have_value(FIRST_ID)
    page.get_by_role("link", name="대시보드", exact=True).click()
    expect(page).to_have_url(origin + "/dashboard")
    expect(page.get_by_role("button", name="메시지 보내기", exact=True)).to_have_count(0)
    expect(page.get_by_role("heading", name="앱 테스트 알림", exact=True)).to_have_count(0)

    for method, path, cookie, authorization in state["requests"]:
        if path in {TARGETS_PATH, SEND_PATH, "/subscribe_notification"}:
            assert cookie == f"access_token={TOKEN}", (method, path, cookie)
            assert authorization is None, (method, path, authorization)


def main():
    with TemporaryDirectory(prefix="push-notifications-") as dist, \
            serve_mock_spring(dist) as (origin, state):
        subprocess.run(["node", str(ROOT / "node_modules/vite/bin/vite.js"), "build", "--outDir", dist],
                       cwd=ROOT, env={**os.environ, "VITE_API_URL": origin}, check=True)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL"), timeout=15000)
            try:
                page = browser.new_page()
                page.set_default_timeout(10000)
                page.route(lambda url: not url.startswith(origin + "/"), lambda route: route.abort())
                run(page, origin, state)
            finally:
                browser.close()
    print("Push notification target synchronization browser test passed.")


if __name__ == "__main__":
    main()
