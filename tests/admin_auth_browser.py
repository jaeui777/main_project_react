"""Cookie authentication regression with separate web/API ports and no real DB."""

import json
import os
import subprocess
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
TOKEN = "test-admin-cookie"


@contextmanager
def serve(dist):
    state = {"valid": True, "role": "ROLE_ADMIN", "status": 200, "logout_status": 204}
    requests = []
    origins = {}

    class Api(SimpleHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def reply(self, status, data=None, cookie=None):
            body = json.dumps(data).encode() if data is not None else b""
            self.send_response(status)
            self.send_header("Access-Control-Allow-Origin", origins["web"])
            self.send_header("Access-Control-Allow-Credentials", "true")
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            if cookie:
                self.send_header("Set-Cookie", cookie)
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", origins["web"])
            self.send_header("Access-Control-Allow-Credentials", "true")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH")
            self.end_headers()

        def record(self):
            path = urlsplit(self.path).path
            requests.append((self.command, path, self.headers.get("Cookie"),
                             self.headers.get("Authorization")))
            return path

        def do_GET(self):
            path = self.record()
            if path == "/auth/user" and state["status"] != 200:
                return self.reply(state["status"], {"message": "서버 점검 중"})
            if not state["valid"] or self.headers.get("Cookie") != f"access_token={TOKEN}":
                return self.reply(401, {"message": "로그인 필요"})
            responses = {
                "/auth/user": {"id": 1, "role": state["role"]},
                "/get_admin": {"adminId": 1, "name": "쿠키 관리자", "loginId": "admin", "branchId": 1},
                "/get_branch": {"name": "테스트 지점"},
                "/get_registerPendingCount": 0,
                "/get_notificationAll": {"unreadCount": 0, "notifications": []},
            }
            return self.reply(200, responses[path]) if path in responses else self.reply(403, {})

        def do_POST(self):
            path = self.record()
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            if path == "/login_admin":
                data = json.loads(raw)
                if data != {"loginId": "admin", "password": "correct"}:
                    return self.reply(401, {"message": "아이디 또는 비밀번호가 올바르지 않습니다."})
                state["valid"] = True
                state["role"] = "ROLE_ADMIN"
                return self.reply(200, {"id": 1, "role": "ROLE_ADMIN"},
                                  f"access_token={TOKEN}; HttpOnly; Path=/; SameSite=Lax")
            if path == "/logout_admin":
                if state["logout_status"] != 204:
                    return self.reply(state["logout_status"], {"message": "로그아웃 처리 실패"})
                return self.reply(204, cookie="access_token=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0")
            return self.reply(404, {})

    class Web(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=dist, **kwargs)

        def log_message(self, *_args):
            pass

        def do_GET(self):
            if not urlsplit(self.path).path.startswith(("/assets/", "/favicon", "/vite.svg")):
                self.path = "/index.html"
            super().do_GET()

    with ThreadingHTTPServer(("127.0.0.1", 0), Api) as api, \
            ThreadingHTTPServer(("127.0.0.1", 0), Web) as web:
        origins.update(api=f"http://127.0.0.1:{api.server_port}", web=f"http://127.0.0.1:{web.server_port}")
        threads = [Thread(target=server.serve_forever, daemon=True) for server in (api, web)]
        for thread in threads:
            thread.start()
        try:
            yield origins, state, requests
        finally:
            api.shutdown()
            web.shutdown()
            for thread in threads:
                thread.join()


def run(page, origins, state, requests):
    origin = origins["web"]
    page.goto(origin + "/settings")
    expect(page).to_have_url(origin + "/login")
    submit = page.get_by_role("button", name="로그인", exact=True)
    expect(submit).to_be_enabled()

    # A legacy value must not grant access or become a Bearer header.
    page.evaluate("localStorage.setItem('token', 'undefined')")
    page.reload()
    expect(submit).to_be_enabled()
    assert page.evaluate("localStorage.getItem('token')") is None
    fields = page.get_by_role("textbox")
    fields.first.fill("admin")
    page.locator("input[type=password]").fill("wrong")
    submit.click()
    expect(page.get_by_role("alert")).to_contain_text("아이디 또는 비밀번호")
    expect(page).to_have_url(origin + "/login")

    page.locator("input[type=password]").fill("correct")
    # Navigate to a lightweight protected page after the real login flow.
    page.route("**/get_*", lambda route: route.continue_())
    submit.click()
    expect(page).to_have_url(origin + "/dashboard")
    page.goto(origin + "/settings")
    expect(page.get_by_text("쿠키 관리자", exact=True)).to_be_visible()
    assert "access_token" not in page.evaluate("document.cookie")
    assert page.evaluate("localStorage.getItem('token')") is None
    assert any(cookie["name"] == "access_token" and cookie["httpOnly"]
               for cookie in page.context.cookies())
    page.reload()
    expect(page.get_by_text("쿠키 관리자", exact=True)).to_be_visible()
    page.goto(origin + "/login")
    expect(page).to_have_url(origin + "/dashboard")
    page.goto(origin + "/settings")
    expect(page.get_by_text("쿠키 관리자", exact=True)).to_be_visible()

    state["logout_status"] = 503
    page.get_by_role("button", name="로그아웃", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("로그아웃 처리 실패")
    expect(page).to_have_url(origin + "/settings")
    state["logout_status"] = 204
    page.get_by_role("button", name="로그아웃", exact=True).click()
    expect(page).to_have_url(origin + "/login")
    expect(submit).to_be_enabled()
    assert not any(cookie["name"] == "access_token" for cookie in page.context.cookies())
    page.goto(origin + "/settings")
    expect(page).to_have_url(origin + "/login")

    # Distinguish server errors from an expired session and allow retry.
    state["status"] = 503
    page.goto(origin + "/settings")
    expect(page.get_by_role("alert")).to_have_text("서버 점검 중")
    expect(page).to_have_url(origin + "/settings")
    state["status"] = 200
    page.get_by_role("button", name="다시 시도", exact=True).click()
    expect(page).to_have_url(origin + "/login")

    page.context.add_cookies([{"name": "access_token", "value": TOKEN, "url": origins["api"],
                              "httpOnly": True, "sameSite": "Lax"}])
    state["role"] = "ROLE_MEMBER"
    page.goto(origin + "/settings")
    expect(page.get_by_role("alert")).to_have_text("관리자 계정으로 로그인해 주세요.")
    expect(page.get_by_role("complementary")).to_have_count(0)
    state["role"] = "ROLE_ADMIN"
    page.get_by_role("button", name="다시 시도", exact=True).click()
    expect(page.get_by_text("쿠키 관리자", exact=True)).to_be_visible()

    # An expired cookie must end the authenticated screen after refresh.
    state["valid"] = False
    page.reload()
    expect(page).to_have_url(origin + "/login")
    assert requests and all(authorization is None for _, _, _, authorization in requests)
    for method, path in [("POST", "/logout_admin"), ("GET", "/get_admin"),
                         ("GET", "/subscribe_notification")]:
        assert any((verb, url) == (method, path) and cookie == f"access_token={TOKEN}"
                   for verb, url, cookie, _ in requests), (method, path)


def main():
    with TemporaryDirectory(prefix="admin-cookie-") as dist, serve(dist) as (origins, state, requests):
        subprocess.run(["node", str(ROOT / "node_modules/vite/bin/vite.js"), "build", "--outDir", dist],
                       cwd=ROOT, env={**os.environ, "VITE_API_URL": origins["api"]}, check=True)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL"), timeout=15000)
            try:
                page = browser.new_page()
                page.set_default_timeout(10000)
                page.route(lambda url: not url.startswith((origins["api"] + "/", origins["web"] + "/")),
                           lambda route: route.abort())
                run(page, origins, state, requests)
            finally:
                browser.close()
    print("Admin cookie authentication browser test passed.")


if __name__ == "__main__":
    main()
