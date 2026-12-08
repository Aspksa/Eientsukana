import ctypes
import json
import os
import sqlite3
import webbrowser
from contextlib import closing
from ctypes import wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener


ROOT = Path(__file__).resolve().parent
HOST, PORT = "127.0.0.1", 8765
CLOUD_URL = "https://foundation-models.api.cloud.ru/v1"
MAX_BODY = 128 * 1024
ASSETS = {
    "/": ("index.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    "/app.js": ("app.js", "text/javascript"),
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
            else:
                raise AppError(404, "Страница не найдена.")
        except AppError as error:
            self.respond(error.status, {"error": str(error)})
        except (OSError, sqlite3.Error):
            self.respond(500, {"error": "Не удалось прочитать данные приложения."})

    def do_POST(self):
        try:
            self.verify_host()
            origin = f"http://{HOST}:{self.server.server_port}"
            if self.headers.get("Origin") != origin:
                raise AppError(403, "Запрос доступен только из приложения.")
            if self.path not in {"/api/models", "/api/settings", "/api/chat"}:
                raise AppError(404, "Страница не найдена.")
            if self.headers.get_content_type() != "application/json":
                raise AppError(415, "Ожидается запрос в формате JSON.")
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_BODY:
                raise AppError(413, "Слишком большой запрос. Начните новый чат или сократите сообщение.")
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise AppError(400, "Неверный формат запроса.")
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
        except AppError as error:
            self.respond(error.status, {"error": str(error)})
        except (ValueError, UnicodeError):
            self.respond(400, {"error": "Неверный формат запроса."})
        except (OSError, sqlite3.Error):
            self.respond(500, {"error": "Не удалось обработать запрос. Проверьте доступ к локальным настройкам."})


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
