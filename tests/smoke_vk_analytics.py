"""Optional end-to-end Chromium test with a mock VK API and a disposable SQLite DB."""
import argparse
import os
import sys
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "web"))
import server
import vk


def main(browser_path=None, screenshot=None):
    now = int(time.time())
    calls = []

    def fixture(method, token, **params):
        calls.append(method)
        if method == "groups.getById":
            address = params["group_id"]
            return [{"id": 11 if address == vk.DEFAULT_GROUP else 22,
                     "name": "Первая группа" if address == vk.DEFAULT_GROUP else "Вторая группа"}]
        if method == "wall.get":
            if params["domain"] == vk.DEFAULT_GROUP:
                return {"items": [{"owner_id": -11, "id": 1, "date": now-10000, "text": "Полезный разбор",
                                   "views": {"count": 2020}, "likes": {"count": 20}},
                                  {"owner_id": -11, "id": 2, "date": now-8000, "text": "Необычный вопрос",
                                   "views": {"count": 500}, "likes": {"count": 300}}]}
            return {"items": [{"owner_id": -22, "id": 1, "date": now-9500, "text": "Другой формат",
                               "views": {"count": 3500}, "likes": {"count": 14}}]}
        if method == "stats.getPostReach":
            if params["owner_id"] == -22:
                raise vk.VkError(502, "У ключа нет доступа к статистике.")
            return [{"post_id": 1, "reach_total": 95}, {"post_id": 2, "reach_total": 0}]
        raise AssertionError("Unexpected provider call " + method)

    with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, {"LOCALAPPDATA": root}), \
         patch.object(server, "windows_secret", lambda data, **kw: data), \
         patch.object(vk, "vk_request", side_effect=fixture):
        with server.settings_db() as db:
            vk.prepare(db)
            vk.add_group(db, "another_group")
            for slug in (vk.DEFAULT_GROUP, "another_group"):
                vk.configure(db, slug, {"token": "test_only_fake_key", "mode": "read"}, server.windows_secret)
        assert not any(call.startswith("stats.") for call in calls)
        with ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as http:
            thread = threading.Thread(target=http.serve_forever, daemon=True)
            thread.start()
            base = f"http://127.0.0.1:{http.server_port}/"
            try:
                with sync_playwright() as pw:
                    kwargs = {"executable_path": browser_path} if browser_path else {}
                    with pw.chromium.launch(**kwargs) as browser:
                        for width in (1440, 390):
                            page = browser.new_page(viewport={"width": width, "height": 950})
                            errors = []
                            external = []
                            page.on("pageerror", lambda error: errors.append(str(error)))
                            def prevent_external(route):
                                if route.request.url.startswith(base):
                                    route.continue_()
                                else:
                                    external.append(route.request.url)
                                    route.abort()
                            page.route("**/*", prevent_external)
                            page.goto(base)
                            expect(page.locator("#vk-heading")).to_have_text("Первая группа")
                            page.locator("#vk-analysis summary").first.click()
                            expect(page.locator("#vk-analysis-ranking li")).to_have_count(2)
                            expect(page.locator("#vk-analysis-leaders")).to_contain_text("Охват: нет данных" if width == 1440 else "Охват: 95")
                            page.locator("#vk-analysis-metric").select_option("likes")
                            expect(page.locator("#vk-analysis-ranking > li").first).to_contain_text("Необычный вопрос")
                            before = calls.count("stats.getPostReach")
                            page.locator("#vk-load-reach").click()
                            expect(page.locator("#vk-reach-feedback")).to_have_text("Охват получен для 2 из 2 постов.")
                            assert calls.count("stats.getPostReach") == before + 1
                            page.locator("#vk-analysis-metric").select_option("reach")
                            expect(page.locator("#vk-analysis-ranking > li").first).to_contain_text("Полезный разбор")
                            expect(page.locator("#vk-analysis-ranking > li").last).to_contain_text("Охват 0")
                            page.locator("#vk-analysis-ranking li details summary").first.click()
                            expect(page.locator("#vk-analysis-ranking li details").first).to_contain_text("Лайки: 20")
                            page.locator("#vk-analysis-scope").select_option("all")
                            page.locator("#vk-analysis-metric").select_option("views")
                            expect(page.locator("#vk-analysis-ranking > li").first).to_contain_text("Другой формат")
                            expect(page.locator("#vk-analysis-ranking > li")).to_have_count(3)
                            page.locator("#vk-analysis-groups summary").click()
                            expect(page.locator("#vk-analysis-group-ranking > li").first).to_contain_text("Вторая группа")
                            page.locator('[data-group="another_group"]').click()
                            expect(page.locator("#vk-heading")).to_have_text("Вторая группа")
                            page.locator("#vk-load-reach").click()
                            expect(page.locator("#vk-reach-feedback")).to_contain_text("нет доступа")
                            expect(page.locator("#vk-analysis-ranking > li").first).to_contain_text("Другой формат")
                            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
                            assert not errors, errors
                            assert not external, external
                            if screenshot and width == 390:
                                page.locator("#vk-analysis").screenshot(path=screenshot)
                            page.close()
                        assert "wall.post" not in calls
                print("Chromium: 1440px and 390px; filters, ranks, history, 0 reach and denied access OK.")
            finally:
                http.shutdown()
                thread.join(timeout=5)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--chromium")
    parser.add_argument("--screenshot")
    options = parser.parse_args()
    main(options.chromium, options.screenshot)
