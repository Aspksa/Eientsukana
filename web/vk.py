import json
import re
import sqlite3
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4


SLUG = "aspksqlive"
URL = "https://vk.ru/" + SLUG
API_URL = "https://api.vk.com/method/"
API_VERSION = "5.199"
MAX_DRAFT = 6000
WALL_PERMISSION = 8192
METHODS = {"groups.getById", "account.getAppPermissions", "wall.get", "wall.post"}
REFUSALS = {
    5: "VK не принял ключ. Проверьте его тип и срок действия.",
    6: "ВК ограничил частоту запросов. Повторите чуть позже.",
    7: "У ключа нет доступа к этому методу ВК.",
    9: "ВК ограничил частоту действий. Повторите позже.",
    14: "ВК запросил проверку аккаунта. Откройте ВК в браузере.",
    15: "ВК отказал в доступе. Проверьте права ключа и роль в сообществе.",
    17: "ВК запросил подтверждение аккаунта в браузере.",
    20: "Тип приложения не имеет доступа к этому методу ВК.",
    27: "Этот метод требует ключ пользователя или сервисный ключ приложения.",
    28: "ВК не принял сервисный ключ приложения.",
    29: "Лимит запросов ВК исчерпан. Дождитесь его обновления.",
    100: "ВК отклонил параметры запроса.",
    203: "ВК ограничил доступ к сообществу.",
    214: "ВК отказал в публикации. Проверьте роль и доступ к wall.post.",
    1051: "Тип ключа не поддерживает этот метод VK API. Для публикации нужен пользовательский ключ с доступом к wall.post.",
}


class VkError(Exception):
    def __init__(self, status, message, rejected=False):
        super().__init__(message)
        self.status = status
        self.rejected = rejected


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def vk_request(method, token, **params):
    if method not in METHODS:
        raise ValueError("Unsupported VK method")
    data = urlencode({**params, "v": API_VERSION, "access_token": token}).encode("ascii")
    request = Request(API_URL + method, data=data,
                      headers={"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"})
    try:
        with build_opener(NoRedirect()).open(request, timeout=16) as response:
            payload = json.loads(response.read(2 * 1024 * 1024 + 1))
    except HTTPError as error:
        with error:
            if error.code in (401, 403, 429):
                raise VkError(502, "ВК отклонил запрос. Проверьте ключ и лимиты приложения.", rejected=True) from error
        raise VkError(502, "ВК временно недоступен.") from error
    except (OSError, ValueError) as error:
        raise VkError(502, "Нет ответа от VK API.") from error
    if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
        code = payload["error"].get("error_code")
        if type(code) is int and code in REFUSALS:
            raise VkError(502, REFUSALS[code], rejected=True)
        raise VkError(502, "VK API вернул ошибку." + (f" Код {code}." if type(code) is int else ""))
    if not isinstance(payload, dict) or "response" not in payload:
        raise VkError(502, "VK API вернул неполный ответ.")
    return payload["response"]


def positive_id(value):
    return type(value) is int and 0 < value < 2**53


def group_profile(token):
    payload = vk_request("groups.getById", token, group_id=SLUG, fields="members_count")
    groups = payload.get("groups") if isinstance(payload, dict) else payload
    if not isinstance(groups, list) or len(groups) != 1 or not isinstance(groups[0], dict):
        raise VkError(502, "ВК не подтвердил сообщество @" + SLUG + ".")
    group = groups[0]
    if not positive_id(group.get("id")) or not isinstance(group.get("name"), str):
        raise VkError(502, "ВК вернул неполные данные сообщества.")
    return group


def metric(object_data, name):
    value = object_data.get(name)
    if isinstance(value, dict):
        value = value.get("count")
    return value if type(value) is int and 0 <= value < 2**53 else None


def owner_posts(token, group):
    owner_id = -group["id"]
    payload = vk_request("wall.get", token, domain=SLUG, count=20, filter="owner")
    if not isinstance(payload, dict) or not isinstance(payload.get("items"), list):
        raise VkError(502, "ВК вернул неполный список записей.")
    posts = []
    for item in payload["items"][:20]:
        if not isinstance(item, dict) or item.get("owner_id") != owner_id or not positive_id(item.get("id")):
            continue
        text = item.get("text")
        posts.append({
            "id": item["id"],
            "date": metric(item, "date"),
            "text": text[:MAX_DRAFT] if isinstance(text, str) else "",
            **{name: metric(item, name) for name in ("views", "likes", "comments", "reposts")},
        })
    return {
        "name": group["name"][:200], "members": metric(group, "members_count"),
        "posts": posts, "checked": int(time.time()),
    }


def require_admin(group):
    if group.get("is_admin") != 1 or group.get("admin_level") not in (2, 3):
        raise VkError(403, "ВК не подтвердил права редактора или администратора у этого аккаунта.")


def prepare(db):
    db.row_factory = sqlite3.Row
    db.execute("""
        CREATE TABLE IF NOT EXISTS vk_community (
            slug TEXT PRIMARY KEY,
            group_id INTEGER,
            token BLOB,
            mode TEXT,
            snapshot TEXT,
            draft TEXT NOT NULL DEFAULT '',
            draft_id TEXT NOT NULL,
            sending INTEGER NOT NULL DEFAULT 0,
            post_id INTEGER,
            last_post INTEGER
        )
    """)
    db.execute("INSERT OR IGNORE INTO vk_community (slug, draft_id) VALUES (?, ?)", (SLUG, uuid4().hex))
    db.commit()


def lookup(db):
    return db.execute("SELECT * FROM vk_community WHERE slug = ?", (SLUG,)).fetchone()


def state(db):
    row = lookup(db)
    return {
        "slug": SLUG, "url": URL, "groupId": row["group_id"], "mode": row["mode"],
        "snapshot": json.loads(row["snapshot"]) if row["snapshot"] else None,
        "draft": row["draft"], "draftId": row["draft_id"],
        "sending": bool(row["sending"]), "postId": row["post_id"], "lastPost": row["last_post"],
    }


def configure(db, body, crypt):
    token = body.get("token")
    mode = body.get("mode")
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9._~-]{16,4096}", token.strip()):
        raise VkError(400, "Вставьте ключ VK API в поле подключения.")
    if mode not in ("read", "write"):
        raise VkError(400, "Выберите режим подключения ВК.")
    token = token.strip()
    group = group_profile(token)
    if mode == "write":
        require_admin(group)
        permissions = vk_request("account.getAppPermissions", token)
        if type(permissions) is not int or not permissions & WALL_PERMISSION:
            raise VkError(403, "Пользовательскому ключу требуется доступ wall.")
    snapshot = owner_posts(token, group)
    protected = crypt(token.encode("ascii"), encrypt=True)
    with db:
        result = db.execute("""
            UPDATE vk_community SET group_id = ?, token = ?, mode = ?, snapshot = ?
            WHERE slug = ? AND (group_id IS NULL OR group_id = ?)
        """, (group["id"], protected, mode, json.dumps(snapshot), SLUG, group["id"]))
        if result.rowcount != 1:
            raise VkError(409, "Числовой ID сообщества изменился. Проверьте адрес во ВКонтакте.")
    return state(db)


def credentials(row, crypt):
    if not row["token"] or not row["group_id"]:
        raise VkError(400, "Сначала подключите ВК.")
    return crypt(row["token"], encrypt=False).decode("ascii")


def verify_identity(token, row):
    group = group_profile(token)
    if group["id"] != row["group_id"]:
        raise VkError(409, "Числовой ID сообщества изменился. Проверьте адрес во ВКонтакте.")
    return group


def refresh(db, crypt):
    row = lookup(db)
    token = credentials(row, crypt)
    snapshot = owner_posts(token, verify_identity(token, row))
    with db:
        result = db.execute("""
            UPDATE vk_community SET snapshot = ? WHERE slug = ? AND token = ?
        """, (json.dumps(snapshot), SLUG, row["token"]))
        if result.rowcount != 1:
            raise VkError(409, "Подключение изменилось. Обновите панель ВК.")
    return state(db)


def disconnect(db):
    with db:
        db.execute("UPDATE vk_community SET token = NULL, mode = NULL WHERE slug = ?", (SLUG,))
    return state(db)


def save_draft(db, body):
    draft, revision = body.get("draft"), body.get("draftId")
    if not isinstance(draft, str) or "\0" in draft or len(draft) > MAX_DRAFT:
        raise VkError(400, "Введите текст длиной до 6000 символов.")
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = lookup(db)
        if revision != row["draft_id"]:
            raise VkError(409, "Черновик изменился в другой вкладке. Откройте панель ВК заново.")
        if draft.strip() != row["draft"]:
            db.execute("""
                UPDATE vk_community SET draft = ?, draft_id = ?, sending = 0, post_id = NULL WHERE slug = ?
            """, (draft.strip(), uuid4().hex, SLUG))
    return state(db)


def publish(db, body, crypt):
    if body.get("confirmed") is not True:
        raise VkError(400, "Подтвердите публикацию записи во ВКонтакте.")
    row = lookup(db)
    if body.get("draftId") != row["draft_id"] or not row["draft"]:
        raise VkError(409, "Сохраните актуальный черновик перед публикацией.")
    if row["post_id"]:
        return state(db)
    if row["sending"]:
        raise VkError(409, "Проверьте стену ВК. Для этого черновика уже была отправлена публикация.")
    if row["mode"] != "write":
        raise VkError(403, "Для публикации подключите пользовательский ключ с доступом wall.")
    token = credentials(row, crypt)
    require_admin(verify_identity(token, row))
    with db:
        result = db.execute("""
            UPDATE vk_community SET sending = 1
            WHERE slug = ? AND draft_id = ? AND token = ? AND post_id IS NULL AND sending = 0
        """, (SLUG, row["draft_id"], row["token"]))
        if result.rowcount != 1:
            raise VkError(409, "Подключение или черновик изменились. Проверьте панель ВК.")
    try:
        payload = vk_request("wall.post", token, owner_id=-row["group_id"], from_group=1,
                             message=row["draft"], guid=row["draft_id"])
    except VkError as error:
        if error.rejected:
            with db:
                db.execute("UPDATE vk_community SET sending = 0 WHERE slug = ? AND draft_id = ?",
                           (SLUG, row["draft_id"]))
            raise
        raise VkError(502, "Результат публикации неизвестен. Откройте стену ВК и проверьте её перед повтором.") from error
    post_id = payload.get("post_id") if isinstance(payload, dict) else None
    if not positive_id(post_id):
        raise VkError(502, "ВК не вернул номер поста. Проверьте публикацию на стене сообщества.")
    with db:
        db.execute("UPDATE vk_community SET last_post = ? WHERE slug = ?", (post_id, SLUG))
        db.execute("UPDATE vk_community SET sending = 0, post_id = ? WHERE slug = ? AND draft_id = ?",
                   (post_id, SLUG, row["draft_id"]))
    return state(db)
