import ctypes
import json
import os
import sqlite3
import time
import webbrowser
from contextlib import closing
from ctypes import wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

import vk


ROOT = Path(__file__).resolve().parent
HOST, PORT = "127.0.0.1", 8765
CLOUD_URL = "https://foundation-models.api.cloud.ru/v1"
MAX_BODY = 128 * 1024
ASSETS = {
    "/": ("index.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    "/app.js": ("app.js", "text/javascript"),
    "/atlas.js": ("atlas.js", "text/javascript"),
    "/vk.js": ("vk.js", "text/javascript"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
}
MEMORY_CATEGORIES = {
    "Личность", "Знания", "Навыки", "Опыт", "Документы",
    "Цели", "Эмоции", "Логика", "Воспоминания",
}
VK_ACTIONS = {
    "/api/vk/groups", "/api/vk/connect", "/api/vk/disconnect", "/api/vk/refresh", "/api/vk/reach", "/api/vk/draft", "/api/vk/publish",
}


class AppError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class DataBlob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.c_void_p)]


def windows_secret(data, *, encrypt):
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    transform = crypt32.CryptProtectData if encrypt else crypt32.CryptUnprotectData
    transform.argtypes = [ctypes.POINTER(DataBlob), *([ctypes.c_void_p] * 4),
                          wintypes.DWORD, ctypes.POINTER(DataBlob)]
    transform.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    buffer = ctypes.create_string_buffer(data)
    source = DataBlob(len(data), ctypes.addressof(buffer))
    result = DataBlob()
    if not transform(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise AppError(500, "Windows не удалось прочитать или сохранить ключ. Введите его заново.")
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        kernel32.LocalFree(result.data)


def settings_db():
    directory = Path(os.environ["LOCALAPPDATA"]) / "Eientsukana"
    directory.mkdir(parents=True, exist_ok=True)
    return sqlite3.connect(directory / "settings.sqlite3")


def load_settings():
    with closing(settings_db()) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS cloud_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            secret BLOB NOT NULL,
            model TEXT NOT NULL
        )""")
        return db.execute("SELECT secret, model FROM cloud_settings WHERE id = 1").fetchone()


def save_settings(secret, model):
    protected = windows_secret(secret.encode("ascii"), encrypt=True)
    with closing(settings_db()) as db, db:
        db.execute(
            """INSERT INTO cloud_settings (id, secret, model) VALUES (1, ?, ?)
               ON CONFLICT(id) DO UPDATE SET secret = excluded.secret, model = excluded.model""",
            (protected, model),
        )


def prepare_memory(db):
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS memory_records (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            category TEXT NOT NULL,
            folder TEXT NOT NULL,
            created INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS memory_links (
            source INTEGER NOT NULL REFERENCES memory_records(id),
            target INTEGER NOT NULL REFERENCES memory_records(id),
            CHECK (source < target),
            PRIMARY KEY (source, target)
        );
    """)


def load_memory():
    with closing(settings_db()) as db, db:
        prepare_memory(db)
        db.execute("BEGIN")
        records = [dict(row) for row in db.execute("SELECT * FROM memory_records ORDER BY id DESC")]
        links = [dict(row) for row in db.execute("SELECT * FROM memory_links ORDER BY source, target")]
    return {"records": records, "links": links}


def add_memory_record(body):
    fields = {name: body.get(name, "") for name in ("title", "category", "folder")}
    if any(not isinstance(value, str) or "\0" in value for value in fields.values()):
        raise AppError(400, "Проверьте поля записи.")
    record = {name: value.strip() for name, value in fields.items()}
    if not 1 <= len(record["title"]) <= 160 or len(record["folder"]) > 120:
        raise AppError(400, "Введите название до 160 символов и папку до 120 символов.")
    if record["category"] not in MEMORY_CATEGORIES:
        raise AppError(400, "Выберите категорию записи.")
    record["created"] = int(time.time())
    with closing(settings_db()) as db, db:
        prepare_memory(db)
        result = db.execute(
            """INSERT INTO memory_records (title, category, folder, created)
               VALUES (:title, :category, :folder, :created)""",
            record,
        )
        record["id"] = result.lastrowid
    return {"record": record}


def add_memory_link(body):
    ids = (body.get("source"), body.get("target"))
    if any(type(value) is not int or not 1 <= value < 2**63 for value in ids) or ids[0] == ids[1]:
        raise AppError(400, "Выберите две разные записи.")
    source, target = sorted(ids)
    with closing(settings_db()) as db, db:
        prepare_memory(db)
        try:
            result = db.execute(
                """INSERT INTO memory_links (source, target) VALUES (?, ?)
                   ON CONFLICT(source, target) DO NOTHING""",
                (source, target),
            )
        except sqlite3.IntegrityError as error:
            raise AppError(400, "Обе записи должны существовать.") from error
    return {"link": {"source": source, "target": target}, "added": result.rowcount == 1}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def cloud_request(path, secret, payload=None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = Request(CLOUD_URL + path, data=data, headers={
        "Authorization": "Bearer " + secret,
        "Content-Type": "application/json",
        "Accept": "application/json",
    })
    try:
        with build_opener(NoRedirect()).open(request, timeout=90) as response:
            return json.load(response)
    except HTTPError as error:
        with error:
            status = error.code
        messages = {
            401: "Cloud.ru отклонил API-ключ. Проверьте Key Secret в настройках.",
            402: "Cloud.ru требует оплату. Проверьте баланс проекта.",
            403: "У ключа нет доступа. Проверьте права в Cloud.ru.",
            404: "Модель недоступна. Обновите список в настройках.",
            429: "Cloud.ru ограничил число запросов. Попробуйте чуть позже.",
        }
        raise AppError(502, messages.get(status, f"Cloud.ru вернул ошибку HTTP {status}.")) from error
    except (URLError, TimeoutError, ValueError) as error:
        raise AppError(502, "Не удалось получить ответ от Cloud.ru. Попробуйте ещё раз.") from error


def available_models(secret):
    result = cloud_request("/models", secret)
    rows = result.get("data") if isinstance(result, dict) else None
    if not isinstance(rows, list):
        raise AppError(502, "Cloud.ru вернул неверный список моделей.")
    return sorted({row["id"] for row in rows
                   if isinstance(row, dict) and isinstance(row.get("id"), str) and row["id"]})


def get_secret(body, settings):
    candidate = body.get("apiKey", "")
    if not isinstance(candidate, str):
        raise AppError(400, "Введите API-ключ Cloud.ru.")
    candidate = candidate.strip()
    if candidate:
        if len(candidate) > 4096 or any(not 33 <= ord(char) <= 126 for char in candidate):
            raise AppError(400, "API-ключ содержит недопустимые символы.")
        return candidate
    if settings:
        return windows_secret(settings[0], encrypt=False).decode("ascii")
    raise AppError(400, "Введите API-ключ Cloud.ru в настройках.")


def chat_reply(body, settings):
    if not settings:
        raise AppError(400, "Подключите Cloud.ru и выберите модель в настройках.")
    messages = body.get("messages")
    if not isinstance(messages, list) or not 1 <= len(messages) <= 31:
        raise AppError(400, "Введите сообщение.")
    for index, message in enumerate(messages):
        expected_role = "assistant" if index % 2 else "user"
        if (not isinstance(message, dict) or set(message) != {"role", "content"}
                or message["role"] != expected_role
                or not isinstance(message["content"], str) or not message["content"].strip()):
            raise AppError(400, "Проверьте содержимое сообщения.")
    if messages[-1]["role"] != "user":
        raise AppError(400, "Введите новое сообщение.")
    response = cloud_request("/chat/completions", get_secret({}, settings), {
        "model": settings[1],
        "messages": messages,
        "max_tokens": 2048,
    })
    try:
        content = response["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        content = None
    if not isinstance(content, str) or not content.strip():
        raise AppError(502, "Модель не вернула текст. Повторите запрос или выберите другую модель.")
    return {"reply": content}


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def verify_host(self):
        if self.headers.get("Host") != f"{HOST}:{self.server.server_port}":
            raise AppError(403, "Откройте приложение по локальному адресу.")

    def respond(self, status, data, mime="application/json"):
        if mime == "application/json":
            data = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", f"{mime}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        try:
            self.verify_host()
            if self.path in ASSETS:
                filename, mime = ASSETS[self.path]
                self.respond(200, (ROOT / filename).read_bytes(), mime)
            elif self.path == "/api/settings":
                settings = load_settings()
                self.respond(200, {"model": settings[1] if settings else ""})
            elif self.path == "/api/memory":
                self.respond(200, load_memory())
            elif self.path == "/api/vk/overview":
                with closing(settings_db()) as db:
                    vk.prepare(db)
                    self.respond(200, {"groups": vk.group_list(db)})
            elif self.path == "/api/vk/analytics" or self.path.startswith("/api/vk/analytics?"):
                query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
                with closing(settings_db()) as db:
                    vk.prepare(db)
                    self.respond(200, vk.analytics(db, query))
            elif self.path == "/api/vk" or self.path.startswith("/api/vk?"):
                query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
                slug = vk.group_address(query.get("group", [vk.DEFAULT_GROUP])[0])
                with closing(settings_db()) as db:
                    vk.prepare(db)
                    self.respond(200, vk.state(db, slug))
            else:
                raise AppError(404, "Страница не найдена.")
        except (AppError, vk.VkError) as error:
            self.respond(error.status, {"error": str(error)})
        except (OSError, sqlite3.Error):
            self.respond(500, {"error": "Не удалось прочитать данные приложения."})

    def do_POST(self):
        try:
            self.verify_host()
            origin = f"http://{HOST}:{self.server.server_port}"
            if self.headers.get("Origin") != origin:
                raise AppError(403, "Запрос доступен только из приложения.")
            if self.path not in {"/api/models", "/api/settings", "/api/chat", "/api/memory", "/api/memory/links"} | VK_ACTIONS:
                raise AppError(404, "Страница не найдена.")
            if self.headers.get_content_type() != "application/json":
                raise AppError(415, "Ожидается запрос в формате JSON.")
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_BODY:
                raise AppError(413, "Слишком большой запрос. Начните новый чат или сократите сообщение.")
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise AppError(400, "Неверный формат запроса.")
            if self.path in VK_ACTIONS:
                self.respond(200, self.vk_action(body))
                return
            if self.path == "/api/memory":
                self.respond(201, add_memory_record(body))
                return
            if self.path == "/api/memory/links":
                link = add_memory_link(body)
                self.respond(201 if link["added"] else 200, link)
                return
            settings = load_settings()
            if self.path == "/api/chat":
                self.respond(200, chat_reply(body, settings))
                return
            secret = get_secret(body, settings)
            models = available_models(secret)
            if self.path == "/api/models":
                self.respond(200, {"models": models})
                return
            model = body.get("model")
            if model not in models:
                raise AppError(400, "Выберите доступную модель Cloud.ru.")
            save_settings(secret, model)
            self.respond(200, {"model": model})
        except (AppError, vk.VkError) as error:
            self.respond(error.status, {"error": str(error)})
        except (ValueError, UnicodeError):
            self.respond(400, {"error": "Неверный формат запроса."})
        except (OSError, sqlite3.Error):
            self.respond(500, {"error": "Не удалось обработать запрос. Проверьте доступ к локальным настройкам."})

    def vk_action(self, body):
        with closing(settings_db()) as db:
            vk.prepare(db)
            if self.path == "/api/vk/groups":
                return vk.add_group(db, body.get("address"))
            slug = vk.group_address(body.get("group", vk.DEFAULT_GROUP))
            if self.path == "/api/vk/connect":
                return vk.configure(db, slug, body, windows_secret)
            if self.path == "/api/vk/disconnect":
                return vk.disconnect(db, slug)
            if self.path == "/api/vk/refresh":
                return vk.refresh(db, slug, windows_secret)
            if self.path == "/api/vk/reach":
                return vk.refresh_reach(db, slug, windows_secret)
            if self.path == "/api/vk/draft":
                return vk.save_draft(db, slug, body)
            return vk.publish(db, slug, body, windows_secret)


def main():
    if os.name != "nt":
        raise SystemExit("Для хранения ключа в этой версии требуется Windows.")
    try:
        load_settings()
        server = ThreadingHTTPServer((HOST, PORT), Handler)
    except (OSError, sqlite3.Error):
        raise SystemExit("Не удалось запустить Eientsukana. Проверьте доступ к настройкам и порт 8765.")
    with server:
        url = f"http://{HOST}:{PORT}/"
        print(f"Eientsukana: {url}", flush=True)
        webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
