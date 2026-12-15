import json
import re
import sqlite3
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

import vk_analytics


DEFAULT_GROUP = "aspksqlive"
GROUP_URL = "https://vk.ru/"
VK_HOSTS = {"vk.ru", "vk.com", "www.vk.ru", "www.vk.com", "m.vk.ru", "m.vk.com"}
API_URL = "https://api.vk.com/method/"
API_VERSION = "5.199"
MAX_DRAFT = 6000
WALL_PERMISSION = 8192
METHODS = {"groups.getById", "account.getAppPermissions", "wall.get", "wall.post", "stats.getPostReach"}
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


def group_address(value):
    if not isinstance(value, str):
        raise VkError(400, "Введите короткий адрес или ссылку на группу ВК.")
    value = value.strip().lower()
    if "/" in value:
        try:
            address = urlsplit(value if "://" in value else "https://" + value)
            if address.scheme not in ("http", "https") or address.netloc not in VK_HOSTS:
                raise ValueError
            value = address.path.strip("/")
        except ValueError as error:
            raise VkError(400, "Введите ссылку на сообщество на vk.ru или vk.com.") from error
    slug = value.removeprefix("@")
    if slug.isascii() and slug.isdigit():
        if len(slug) > 16 or not positive_id(int(slug)):
            raise VkError(400, "Проверьте числовой ID сообщества ВК.")
        return "club" + slug
    if not re.fullmatch(r"[a-z0-9_][a-z0-9_.]{1,63}", slug):
        raise VkError(400, "Введите короткий адрес или ссылку на группу ВК.")
    return slug


def group_profile(token, slug):
    numeric_address = re.fullmatch(r"(?:club|public|event)([0-9]+)", slug)
    identifier = numeric_address[1] if numeric_address else slug
    payload = vk_request("groups.getById", token, group_id=identifier, fields="members_count")
    groups = payload.get("groups") if isinstance(payload, dict) else payload
    if not isinstance(groups, list) or len(groups) != 1 or not isinstance(groups[0], dict):
        raise VkError(502, "ВК не подтвердил сообщество @" + slug + ".")
    group = groups[0]
    if not positive_id(group.get("id")) or not isinstance(group.get("name"), str):
        raise VkError(502, "ВК вернул неполные данные сообщества.")
    return group


def metric(object_data, name):
    value = object_data.get(name)
    if isinstance(value, dict):
        value = value.get("count")
    return value if type(value) is int and 0 <= value < 2**53 else None


def owner_posts(token, group, slug):
    owner_id = -group["id"]
    payload = vk_request("wall.get", token, domain=slug, count=20, filter="owner")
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
    db.execute("""
        CREATE TABLE IF NOT EXISTS vk_community_errors (
            slug TEXT PRIMARY KEY,
            checked INTEGER NOT NULL,
            message TEXT NOT NULL
        )
    """)
    db.execute("INSERT OR IGNORE INTO vk_community (slug, draft_id) VALUES (?, ?)", (DEFAULT_GROUP, uuid4().hex))
    vk_analytics.prepare(db)
    db.commit()


def lookup(db, slug):
    row = db.execute("""
        SELECT c.*, e.message AS connection_error, e.checked AS failed_check
        FROM vk_community c LEFT JOIN vk_community_errors e ON e.slug = c.slug
        WHERE c.slug = ?
    """, (slug,)).fetchone()
    if not row:
        raise VkError(404, "Этой группы ещё нет в списке.")
    return row


def work_status(row):
    if row["sending"]:
        return "pending"
    if row["draft"] and not row["post_id"]:
        return "draft"
    return "published" if row["last_post"] else "empty"


def group_list(db):
    rows = db.execute("""
        SELECT c.slug, c.mode, c.draft, c.sending, c.post_id, c.last_post,
            json_extract(c.snapshot, '$.name') AS name,
            json_extract(c.snapshot, '$.checked') AS received,
            json_array_length(c.snapshot, '$.posts') AS cached_posts,
            COALESCE(e.checked, json_extract(c.snapshot, '$.checked')) AS checked,
            e.message AS connection_error
        FROM vk_community c LEFT JOIN vk_community_errors e ON e.slug = c.slug
        ORDER BY c.rowid
    """)
    return [{
        "slug": row["slug"], "name": row["name"], "mode": row["mode"],
        "checked": row["checked"], "connectionError": row["connection_error"],
        "received": row["received"], "cachedPosts": row["cached_posts"],
        "work": work_status(row),
    } for row in rows]


def state(db, slug=DEFAULT_GROUP):
    row = lookup(db, slug)
    return {
        "slug": slug, "url": GROUP_URL + slug, "groupId": row["group_id"], "mode": row["mode"],
        "snapshot": json.loads(row["snapshot"]) if row["snapshot"] else None,
        "draft": row["draft"], "draftId": row["draft_id"],
        "sending": bool(row["sending"]), "postId": row["post_id"], "lastPost": row["last_post"],
        "connectionError": row["connection_error"], "failedCheck": row["failed_check"],
        "groups": group_list(db),
    }


def add_group(db, address):
    slug = group_address(address)
    with db:
        db.execute("INSERT OR IGNORE INTO vk_community (slug, draft_id) VALUES (?, ?)", (slug, uuid4().hex))
    return state(db, slug)


def record_connection_error(db, row, message):
    with db:
        db.execute("""
            INSERT INTO vk_community_errors (slug, checked, message)
            SELECT slug, ?, ? FROM vk_community WHERE slug = ? AND token IS ?
            ON CONFLICT(slug) DO UPDATE SET checked = excluded.checked, message = excluded.message
        """, (int(time.time()), message, row["slug"], row["token"]))


def clear_connection_error(db, slug):
    db.execute("DELETE FROM vk_community_errors WHERE slug = ?", (slug,))


def configure(db, slug, body, crypt):
    row = lookup(db, slug)
    token = body.get("token")
    mode = body.get("mode")
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9._~-]{16,4096}", token.strip()):
        raise VkError(400, "Вставьте ключ VK API в поле подключения.")
    if mode not in ("read", "write"):
        raise VkError(400, "Выберите режим подключения ВК.")
    token = token.strip()
    try:
        group = group_profile(token, slug)
        if mode == "write":
            require_admin(group)
            permissions = vk_request("account.getAppPermissions", token)
            if type(permissions) is not int or not permissions & WALL_PERMISSION:
                raise VkError(403, "Пользовательскому ключу требуется доступ wall.")
        snapshot = owner_posts(token, group, slug)
    except VkError as error:
        if row["token"] is None:
            record_connection_error(db, row, str(error))
        raise
    protected = crypt(token.encode("ascii"), encrypt=True)
    with db:
        result = db.execute("""
            UPDATE vk_community SET group_id = ?, token = ?, mode = ?, snapshot = ?
            WHERE slug = ? AND (group_id IS NULL OR group_id = ?) AND token IS ?
        """, (group["id"], protected, mode, json.dumps(snapshot), slug, group["id"], row["token"]))
        if result.rowcount != 1:
            raise VkError(409, "ID сообщества или ключ подключения изменились. Обновите панель ВК.")
        vk_analytics.record_wall(db, group["id"], snapshot)
        clear_connection_error(db, slug)
    return state(db, slug)


def credentials(row, crypt):
    if not row["token"] or not row["group_id"]:
        raise VkError(400, "Сначала подключите ВК.")
    return crypt(row["token"], encrypt=False).decode("ascii")


def verify_identity(token, row):
    group = group_profile(token, row["slug"])
    if group["id"] != row["group_id"]:
        raise VkError(409, "Числовой ID сообщества изменился. Проверьте адрес во ВКонтакте.")
    return group


def refresh(db, slug, crypt):
    row = lookup(db, slug)
    token = credentials(row, crypt)
    try:
        snapshot = owner_posts(token, verify_identity(token, row), slug)
    except VkError as error:
        record_connection_error(db, row, str(error))
        raise
    with db:
        result = db.execute("""
            UPDATE vk_community SET snapshot = ? WHERE slug = ? AND token = ?
        """, (json.dumps(snapshot), slug, row["token"]))
        if result.rowcount != 1:
            raise VkError(409, "Подключение изменилось. Обновите панель ВК.")
        vk_analytics.record_wall(db, row["group_id"], snapshot)
        clear_connection_error(db, slug)
    return state(db, slug)


def refresh_reach(db, slug, crypt):
    row = lookup(db, slug)
    token = credentials(row, crypt)
    snapshot = json.loads(row["snapshot"]) if row["snapshot"] else {}
    ids = list(dict.fromkeys(post["id"] for post in snapshot.get("posts", []) if positive_id(post.get("id"))))[:20]
    if not ids:
        raise VkError(400, "Сначала обновите стену группы. Нужен хотя бы один пост.")
    verify_identity(token, row)
    payload = vk_request("stats.getPostReach", token, owner_id=-row["group_id"],
                         post_ids=",".join(map(str, ids)))
    counts = vk_analytics.parse_reach(payload, ids)
    if not counts:
        raise VkError(400, "ВК не вернул охват этих постов. Просмотры и лайки остаются доступны.")
    now = int(time.time())
    with db:
        # Acquire the write lock and reject a result for a connection replaced in flight.
        current = db.execute("""
            UPDATE vk_community SET group_id = group_id
            WHERE slug = ? AND group_id = ? AND token IS ?
        """, (slug, row["group_id"], row["token"]))
        if current.rowcount != 1:
            raise VkError(409, "Подключение изменилось. Обновите панель ВК.")
        vk_analytics.record_reach(db, row["group_id"], now, counts)
        vk_analytics.record_windows(db, row["group_id"], now,
                                    [p for p in snapshot["posts"] if p.get("id") in ids], payload)
    return {"measured": len(counts), "requested": len(ids), "checked": now}


def analytics(db, query):
    slug = query.get("group", [""])[0]
    group_id = lookup(db, group_address(slug))["group_id"] if slug else None
    post = query.get("post", [""])[0]
    if post:
        if not slug or not post.isascii() or not post.isdecimal() or len(post) > 16 or not positive_id(int(post)):
            raise VkError(400, "Укажите группу и ID поста.")
        return {"samples": vk_analytics.history(db, group_id, int(post))}
    days = query.get("days", ["30"])[0]
    sort = query.get("metric", ["views"])[0]
    if days not in ("7", "30", "90") or sort not in vk_analytics.METRICS:
        raise VkError(400, "Выберите период и показатель из списка.")
    lab = query.get("lab", [""])[0]
    if lab:
        offset = query.get("offset", ["0"])[0]
        if (not slug or lab not in ("24", "72") or len(offset) > 5
                or not offset.removeprefix("-").isascii() or not offset.removeprefix("-").isdecimal()
                or not -720 <= int(offset) <= 840):
            raise VkError(400, "Выберите группу, время замера и часовой пояс.")
        return vk_analytics.reach_lab(db, group_id, int(days), int(lab), int(offset))
    # An unconnected selected group is empty, rather than a request for all groups.
    return vk_analytics.rankings(db, group_id=group_id if not slug or group_id else 0,
                                 days=int(days), sort=sort)


def disconnect(db, slug):
    lookup(db, slug)
    with db:
        db.execute("UPDATE vk_community SET token = NULL, mode = NULL WHERE slug = ?", (slug,))
        clear_connection_error(db, slug)
    return state(db, slug)


def save_draft(db, slug, body):
    draft, revision = body.get("draft"), body.get("draftId")
    if not isinstance(draft, str) or "\0" in draft or len(draft) > MAX_DRAFT:
        raise VkError(400, "Введите текст длиной до 6000 символов.")
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = lookup(db, slug)
        if revision != row["draft_id"]:
            raise VkError(409, "Черновик изменился в другой вкладке. Откройте панель ВК заново.")
        if draft.strip() != row["draft"]:
            db.execute("""
                UPDATE vk_community SET draft = ?, draft_id = ?, sending = 0, post_id = NULL WHERE slug = ?
            """, (draft.strip(), uuid4().hex, slug))
    return state(db, slug)


def publish(db, slug, body, crypt):
    if body.get("confirmed") is not True:
        raise VkError(400, "Подтвердите публикацию записи во ВКонтакте.")
    row = lookup(db, slug)
    if body.get("draftId") != row["draft_id"] or not row["draft"]:
        raise VkError(409, "Сохраните актуальный черновик перед публикацией.")
    if row["post_id"]:
        return state(db, slug)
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
        """, (slug, row["draft_id"], row["token"]))
        if result.rowcount != 1:
            raise VkError(409, "Подключение или черновик изменились. Проверьте панель ВК.")
    try:
        payload = vk_request("wall.post", token, owner_id=-row["group_id"], from_group=1,
                             message=row["draft"], guid=row["draft_id"])
    except VkError as error:
        if error.rejected:
            with db:
                db.execute("UPDATE vk_community SET sending = 0 WHERE slug = ? AND draft_id = ?",
                           (slug, row["draft_id"]))
            raise
        raise VkError(502, "Результат публикации неизвестен. Откройте стену ВК и проверьте её перед повтором.") from error
    post_id = payload.get("post_id") if isinstance(payload, dict) else None
    if not positive_id(post_id):
        raise VkError(502, "ВК не вернул номер поста. Проверьте публикацию на стене сообщества.")
    with db:
        db.execute("UPDATE vk_community SET last_post = ? WHERE slug = ?", (post_id, slug))
        db.execute("UPDATE vk_community SET sending = 0, post_id = ? WHERE slug = ? AND draft_id = ?",
                   (post_id, slug, row["draft_id"]))
    return state(db, slug)
