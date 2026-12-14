import json
import sqlite3
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "web"))
import vk
import vk_analytics as analytics


_NOW = 1_800_000_000


def post(post_id, *, views=None, likes=None, published=_NOW - 3 * analytics.DAY):
    return {"id": post_id, "date": published, "text": "Тестовый пост", "views": views, "likes": likes}


def save(db, slug, group_id, posts, now=_NOW):
    # Simulate the app's local wall snapshot and the corresponding capture.
    snapshot = {"name": slug.title(), "posts": posts, "checked": now}
    vk.add_group(db, slug)
    with db:
        db.execute("UPDATE vk_community SET group_id=?, snapshot=? WHERE slug=?",
                   (group_id, json.dumps(snapshot), slug))
        analytics.record_wall(db, group_id, snapshot)


class LocalAnalyticsTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        vk.prepare(self.db)

    def test_compare_posts_and_groups_keep_metrics_separate(self):
        save(self.db, "first", 11, [post(1, views=100, likes=3), post(2, views=20, likes=None)])
        save(self.db, "second", 22, [post(1, views=40, likes=20), post(3, views=1, likes=0)])
        analytics.record_reach(self.db, 11, _NOW, {2: 80})
        analytics.record_reach(self.db, 22, _NOW, {1: 0})
        r = analytics.rankings(self.db, group_id=None, days=30, sort="likes", now=_NOW)
        self.assertEqual(r["posts"], 4)
        self.assertEqual(r["coverage"], {"views": 4, "likes": 3, "comments": 0, "reposts": 0, "reach": 2})
        self.assertEqual([(x["groupId"], x["id"]) for x in r["top"]], [(22, 1), (11, 1), (22, 3)])
        self.assertEqual(r["leaders"]["views"]["groupId"], 11)
        self.assertEqual(r["leaders"]["likes"]["groupId"], 22)
        self.assertEqual(r["leaders"]["reach"]["id"], 2)
        self.assertEqual(r["groups"][0], {"groupId": 22, "name": "Second", "posts": 2,
                                          "measured": 2, "average": 10.0})
        ranked_reach = analytics.rankings(self.db, group_id=None, days=30, sort="reach", now=_NOW)
        self.assertEqual([x["reach"] for x in ranked_reach["top"]], [80, 0])

    def test_period_alias_and_unconnected_do_not_bloat_rankings(self):
        save(self.db, "first", 11, [post(1, views=5), post(2, views=99, published=_NOW - 20 * analytics.DAY)])
        save(self.db, "alias", 11, [post(1, views=6)])
        save(self.db, "second", 22, [post(1, views=10)])
        r = analytics.rankings(self.db, group_id=None, days=7, sort="views", now=_NOW)
        self.assertEqual(r["posts"], 2)
        self.assertEqual([x["views"] for x in r["top"]], [10, 6])
        r = analytics.rankings(self.db, group_id=11, days=30, sort="views", now=_NOW)
        self.assertEqual([x["views"] for x in r["top"]], [99, 6])
        self.assertEqual(vk.analytics(self.db, {"group": [vk.DEFAULT_GROUP]})["posts"], 0)

    def test_newest_per_day_preserves_history_and_missing_value(self):
        save(self.db, "first", 11, [post(1, views=17, likes=2)], _NOW - analytics.DAY)
        save(self.db, "first", 11, [post(1, views=20, likes=2)], _NOW)
        save(self.db, "first", 11, [post(1, views=22, likes=None)], _NOW + 5)
        save(self.db, "first", 11, [post(1, views=0, likes=2000)], _NOW + 3)
        vk.prepare(self.db)
        r = analytics.rankings(self.db, group_id=11, days=7, sort="views", now=_NOW + 5)
        self.assertEqual(r["top"][0]["views"], 22)
        self.assertIsNone(r["top"][0]["likes"])
        self.assertEqual([s["views"] for s in analytics.history(self.db, 11, 1)], [22, 17])

    def test_seed_original_snapshot_and_keep_after_reopen(self):
        now = int(time.time())
        save(self.db, "first", 11, [post(1, views=10, published=now-30)], now)
        with self.db:
            self.db.execute("DROP TABLE vk_post_sample")
            self.db.execute("DROP TABLE vk_post_reach")
        vk.prepare(self.db)
        clone = sqlite3.connect(":memory:")
        self.addCleanup(clone.close)
        self.db.backup(clone)
        vk.prepare(clone)
        result = vk.analytics(clone, {"group": ["first"], "metric": ["views"]})
        self.assertEqual(result["top"][0]["views"], 10)
        self.assertEqual(len(analytics.history(clone, 11, 1)), 1)

    def test_samples_pruned_while_recent_stats_preserved(self):
        save(self.db, "first", 11, [post(1, views=5)], _NOW - 91 * analytics.DAY)
        analytics.record_reach(self.db, 11, _NOW - 91 * analytics.DAY, {1: 10})
        save(self.db, "first", 11, [post(1, views=19)])
        r = analytics.rankings(self.db, group_id=11, days=30, sort="views", now=_NOW)
        self.assertEqual(r["top"][0]["views"], 19)
        self.assertIsNone(r["top"][0]["reach"])
        self.assertEqual(len(analytics.history(self.db, 11, 1)), 1)

    def test_compare_fifty_communities_without_duplicate_post_ids(self):
        for i in range(1, 51):
            save(self.db, f"group{i}", i, [post(j, views=i*j, likes=j) for j in range(1, 21)])
        data = analytics.rankings(self.db, group_id=None, days=30, sort="views", now=_NOW)
        self.assertEqual(data["posts"], 1000)
        self.assertEqual(len(data["groups"]), 8)
        self.assertEqual((data["top"][0]["groupId"], data["top"][0]["id"]), (50, 20))

    def test_id_bounds_and_injection_rejected(self):
        for query in [{"metric": ["COUNT(*)"]}, {"days": ["999"]},
                      {"post": ["1"]}, {"group": [vk.DEFAULT_GROUP], "post": ["0"]}]:
            with self.assertRaises(vk.VkError):
                vk.analytics(self.db, query)

    def test_refresh_wall_is_not_a_stats_or_publish_request(self):
        now = int(time.time())
        def fixture(method, token, **params):
            if method == "groups.getById":
                return [{"id": 11, "name": "Проверка"}]
            if method == "wall.get":
                return {"items": [{"owner_id": -11, **post(1, views=73, likes=3, published=now-20)}]}
            raise AssertionError(method)
        with patch.object(vk, "vk_request", side_effect=fixture) as request:
            vk.configure(self.db, vk.DEFAULT_GROUP, {"mode": "read", "token": "test_only_fake_key"}, lambda d, **kw: d)
            vk.refresh(self.db, vk.DEFAULT_GROUP, lambda d, **kw: d)
        self.assertEqual([c.args[0] for c in request.call_args_list],
                         ["groups.getById", "wall.get", "groups.getById", "wall.get"])
        self.assertEqual(vk.analytics(self.db, {})["top"][0]["views"], 73)

    def test_operator_can_fetch_reach_without_giving_publish_rights(self):
        now = int(time.time())
        save(self.db, "first", 11, [post(1, views=10, published=now-20), post(2, views=30, published=now-10)], now)
        with self.db:
            self.db.execute("UPDATE vk_community SET mode='read',token=? WHERE slug='first'", (b"test_only",))
        arguments = []
        def fixture(method, token, **params):
            arguments.append((method, params))
            if method == "groups.getById":
                return [{"id": 11, "name": "Проверка"}]
            self.assertEqual(method, "stats.getPostReach")
            return [{"post_id": 1, "reach_total": 0}, {"post_id": 2, "reach_total_count": 45},
                    {"post_id": 333, "reach_total": 9000}, {"post_id": True, "reach_total": 88}]
        with patch.object(vk, "vk_request", side_effect=fixture):
            out = vk.refresh_reach(self.db, "first", lambda d, **kw: d)
        self.assertEqual((out["measured"], out["requested"]), (2, 2))
        self.assertEqual(arguments[-1], ("stats.getPostReach", {"owner_id": -11, "post_ids": "1,2"}))
        with patch.object(vk, "vk_request", side_effect=vk.VkError(502, "Нет доступа.")):
            with self.assertRaises(vk.VkError):
                vk.refresh_reach(self.db, "first", lambda d, **kw: d)
        r = vk.analytics(self.db, {"group": ["first"], "metric": ["reach"]})
        self.assertEqual([p["reach"] for p in r["top"]], [45, 0])
        self.assertNotIn("test_only", json.dumps(r))

    def test_refresh_reach_drops_result_if_key_changes(self):
        now = int(time.time())
        save(self.db, "first", 11, [post(1, views=10, published=now-20)], now)
        self.db.execute("UPDATE vk_community SET mode='read', token=? WHERE slug='first'", (b"old",))
        self.db.commit()
        def fixture(method, token, **params):
            if method == "groups.getById":
                return [{"id": 11, "name": "Проверка"}]
            with self.db:
                self.db.execute("UPDATE vk_community SET token=? WHERE slug='first'", (b"new",))
            return [{"post_id": 1, "reach_total": 7}]
        with patch.object(vk, "vk_request", side_effect=fixture):
            with self.assertRaisesRegex(vk.VkError, "Подключение изменилось"):
                vk.refresh_reach(self.db, "first", lambda d, **kw: d)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM vk_post_reach").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
