"""Local read-only analysis of counters returned by the VK wall and statistics APIs."""

import json
import time
from statistics import median


WALL_METRICS = ("views", "likes", "comments", "reposts")
METRICS = (*WALL_METRICS, "reach")
PERIODS = (7, 30, 90)
DAY = 86400
RETENTION_DAYS = 90


def counter(value):
    return value if type(value) is int and 0 <= value < 2**53 else None


def prepare(db):
    # vk.prepare holds its write transaction until both the schema and the seed commit.
    db.execute("""
        CREATE TABLE IF NOT EXISTS vk_reach_window (
            group_id INTEGER NOT NULL, post_id INTEGER NOT NULL, hours INTEGER NOT NULL,
            published INTEGER NOT NULL, observed INTEGER NOT NULL, distance INTEGER NOT NULL,
            subscribers INTEGER, viral INTEGER, ads INTEGER,
            PRIMARY KEY (group_id, post_id, hours)
        )
    """)
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vk_post_sample'").fetchone():
        return
    db.execute("""
        CREATE TABLE vk_post_sample (
            group_id INTEGER NOT NULL, post_id INTEGER NOT NULL, day INTEGER NOT NULL,
            observed INTEGER NOT NULL, published INTEGER, excerpt TEXT NOT NULL,
            views INTEGER, likes INTEGER, comments INTEGER, reposts INTEGER,
            PRIMARY KEY (group_id, post_id, day)
        )
    """)
    db.execute("CREATE INDEX vk_sample_day ON vk_post_sample(day)")
    db.execute("""
        CREATE TABLE vk_post_reach (
            group_id INTEGER NOT NULL, post_id INTEGER NOT NULL,
            observed INTEGER NOT NULL, reach INTEGER NOT NULL,
            PRIMARY KEY (group_id, post_id)
        )
    """)
    for group_id, snapshot in db.execute(
        "SELECT group_id, snapshot FROM vk_community WHERE group_id IS NOT NULL AND snapshot IS NOT NULL"
    ).fetchall():
        try:
            item = json.loads(snapshot)
        except (ValueError, TypeError):
            continue
        if isinstance(item, dict):
            record_wall(db, group_id, item, prune=False)
    prune_samples(db, int(time.time()))


def prune_samples(db, now):
    db.execute("DELETE FROM vk_post_sample WHERE day < ?", (now // DAY - RETENTION_DAYS,))
    db.execute("DELETE FROM vk_post_reach WHERE observed < ?", (now - RETENTION_DAYS * DAY,))
    db.execute("DELETE FROM vk_reach_window WHERE observed < ?", (now - RETENTION_DAYS * DAY,))


def record_wall(db, group_id, snapshot, *, prune=True):
    checked = counter(snapshot.get("checked"))
    if not checked or not isinstance(snapshot.get("posts"), list):
        return
    rows = []
    for post in snapshot["posts"]:
        if not isinstance(post, dict) or not counter(post.get("id")):
            continue
        excerpt = post.get("text")
        excerpt = " ".join(excerpt.split())[:180] if isinstance(excerpt, str) else ""
        rows.append((group_id, post["id"], checked // DAY, checked, counter(post.get("date")), excerpt,
                     *(counter(post.get(metric)) for metric in WALL_METRICS)))
    db.executemany("""
        INSERT INTO vk_post_sample (group_id, post_id, day, observed, published, excerpt, views, likes, comments, reposts)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(group_id, post_id, day) DO UPDATE SET
            observed=excluded.observed, published=excluded.published, excerpt=excluded.excerpt,
            views=excluded.views, likes=excluded.likes, comments=excluded.comments, reposts=excluded.reposts
        WHERE excluded.observed >= vk_post_sample.observed
    """, rows)
    if prune:
        prune_samples(db, checked)


def parse_reach(payload, post_ids):
    """Match only requested IDs. A zero is data; an absent field is not."""
    if not isinstance(payload, list):
        return {}
    allowed = set(post_ids)
    result = {}
    for item in payload:
        if not isinstance(item, dict):
            continue
        post_id = counter(item.get("post_id"))
        if post_id not in allowed:
            continue
        reach = counter(item.get("reach_total"))
        if reach is None:
            reach = counter(item.get("reach_total_count"))
        if reach is not None:
            result[post_id] = reach
    return result


def record_reach(db, group_id, observed, counts):
    db.executemany("""
        INSERT INTO vk_post_reach (group_id, post_id, observed, reach) VALUES (?, ?, ?, ?)
        ON CONFLICT(group_id, post_id) DO UPDATE SET observed=excluded.observed, reach=excluded.reach
        WHERE excluded.observed >= vk_post_reach.observed
    """, ((group_id, post_id, observed, reach) for post_id, reach in counts.items()))
    prune_samples(db, observed)


def rankings(db, *, group_id, days, sort, now=None):
    if days not in PERIODS or sort not in METRICS:
        raise ValueError("Invalid analytics filters")
    now = int(time.time()) if now is None else now
    cutoff = now - days * DAY
    # Alias addresses must not duplicate a community. Retain the latest sample per post.
    latest = db.execute("""
        WITH current_groups AS (
            SELECT group_id, MIN(slug) AS slug
            FROM vk_community WHERE group_id IS NOT NULL GROUP BY group_id
        ), ranked AS (
            SELECT s.*, row_number() OVER (
                PARTITION BY s.group_id, s.post_id ORDER BY s.day DESC
            ) AS position
            FROM vk_post_sample s
            WHERE s.published BETWEEN ? AND ? AND (? IS NULL OR s.group_id = ?)
        )
        SELECT c.slug, coalesce(json_extract(v.snapshot, '$.name'), c.slug) AS groupName,
               r.group_id AS groupId, r.post_id AS id, r.published AS published,
               r.observed AS checked, r.excerpt, r.views, r.likes, r.comments, r.reposts,
               reach.reach, reach.observed AS reachChecked
        FROM ranked r
        JOIN current_groups c ON c.group_id = r.group_id
        JOIN vk_community v ON v.slug = c.slug
        LEFT JOIN vk_post_reach reach ON reach.group_id = r.group_id AND reach.post_id = r.post_id
        WHERE r.position = 1
        ORDER BY r.published DESC, r.post_id DESC, r.group_id
    """, (cutoff, now, group_id, group_id))

    counts = dict.fromkeys(METRICS, 0)
    leaders = dict.fromkeys(("views", "likes", "reach"))
    best = []
    groups = {}
    total = 0
    for row in latest:
        item = dict(row)
        total += 1
        for metric in METRICS:
            if item[metric] is not None:
                counts[metric] += 1
        for metric, leader in leaders.items():
            value = item[metric]
            if value is not None and (leader is None or value > leader[metric]):
                leaders[metric] = item
        if group_id is None:
            summary = groups.setdefault(item["groupId"], {
                "groupId": item["groupId"], "name": item["groupName"], "posts": 0, "measured": 0, "sum": 0,
            })
            summary["posts"] += 1
            if item[sort] is not None:
                summary["measured"] += 1
                summary["sum"] += item[sort]
        if item[sort] is not None:
            # At most eight cards; don't materialize the complete archive.
            best.append(item)
            best.sort(key=lambda p: p[sort], reverse=True)
            if len(best) > 8:
                best.pop()
    averages = []
    for group in groups.values():
        summed = group.pop("sum")
        if group["measured"]:
            group["average"] = round(summed / group["measured"], 1)
            averages.append(group)
    averages.sort(key=lambda group: (-group["average"], -group["measured"], group["groupId"]))
    return {"days": days, "metric": sort, "posts": total, "coverage": counts, "leaders": leaders,
            "top": best, "groups": averages[:8]}


def history(db, group_id, post_id):
    return [dict(row) for row in db.execute("""
        SELECT observed AS checked, views, likes, comments, reposts
        FROM vk_post_sample WHERE group_id = ? AND post_id = ?
        ORDER BY day DESC LIMIT 14
    """, (group_id, post_id))]


def record_windows(db, group_id, observed, posts, payload):
    if not isinstance(payload, list):
        return
    dates = {p["id"]: p.get("date") for p in posts}
    for item in payload:
        if not isinstance(item, dict):
            continue
        post_id = counter(item.get("post_id"))
        published = counter(dates.get(post_id))
        if not published:
            continue
        subscribers = counter(item.get("reach_subscribers"))
        if subscribers is None:
            subscribers = counter(item.get("reach_subscribers_count"))
        viral, ads = (counter(item.get(key)) for key in ("reach_viral", "reach_ads"))
        if subscribers is None and viral is None and ads is None:
            continue
        for hours in (24, 72):
            distance = abs(observed - published - hours * 3600)
            if distance > 3 * 3600:
                continue
            db.execute("""
                INSERT INTO vk_reach_window VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(group_id, post_id, hours) DO UPDATE SET
                    published=excluded.published, observed=excluded.observed, distance=excluded.distance,
                    subscribers=excluded.subscribers, viral=excluded.viral, ads=excluded.ads
                WHERE excluded.distance < vk_reach_window.distance
                   OR (excluded.distance = vk_reach_window.distance AND excluded.observed >= vk_reach_window.observed)
            """, (group_id, post_id, hours, published, observed, distance, subscribers, viral, ads))


def reach_lab(db, group_id, days, hours, offset, *, now=None):
    now = int(time.time()) if now is None else now
    windows = db.execute("""
        SELECT post_id, published, observed, subscribers, viral, ads FROM vk_reach_window
        WHERE group_id=? AND hours=? AND published BETWEEN ? AND ? AND observed<=?
    """, (group_id, hours, now-days*DAY, now, now))
    names = ("00–06", "06–12", "12–18", "18–24")
    buckets = [{"label": label, "subscribers": [], "viral": []} for label in names]
    paid = unknown = 0
    for row in windows:
        if row["ads"] is None:
            unknown += 1
            continue
        if row["ads"] > 0:
            paid += 1
            continue
        slot = (row["published"] + offset * 60) % DAY // (6 * 3600)
        for key in ("subscribers", "viral"):
            if row[key] is not None:
                buckets[slot][key].append(row[key])
    for bucket in buckets:
        for key in ("subscribers", "viral"):
            values = bucket[key]
            bucket[key] = {"posts": len(values), "median": median(values) if values else None}
    return {"buckets": buckets, "hours": hours, "paidExcluded": paid, "unknownExcluded": unknown}
