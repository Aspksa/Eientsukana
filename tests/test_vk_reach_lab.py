import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "web"))
import vk
import vk_analytics as analytics


class ReachLabTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        vk.prepare(self.db)
        self.published = 20_000 * analytics.DAY + 3 * 3600

    def capture(self, post_id, *, age=24, subscribers=10, viral=20, ads=0, group=44):
        analytics.record_windows(self.db, group, self.published + age * 3600,
                                 [{"id": post_id, "date": self.published}],
                                 [{"post_id": post_id, "reach_subscribers": subscribers,
                                   "reach_viral": viral, "reach_ads": ads}])

    def report(self, hours=24):
        return analytics.reach_lab(self.db, 44, 30, hours, 600, now=self.published + 4*analytics.DAY)

    def test_equal_age_selects_closest_and_keeps_true_zero(self):
        self.capture(1, age=25, subscribers=99)
        self.capture(1, age=24, subscribers=0)
        self.capture(1, age=27, subscribers=9999)
        self.capture(2, subscribers=12, viral=None)
        self.capture(1, age=72, subscribers=80)
        self.capture(3, age=28, subscribers=9000)
        bucket = self.report()["buckets"][2]  # 03 UTC + 10 = 13 local
        self.assertEqual(bucket["subscribers"], {"posts": 2, "median": 6})
        self.assertEqual(bucket["viral"], {"posts": 1, "median": 20})
        self.assertEqual(self.report(72)["buckets"][2]["subscribers"]["median"], 80)

    def test_excludes_paid_unknown_and_other_groups(self):
        self.capture(1, ads=1)
        self.capture(2, ads=None)
        self.capture(3, group=45)
        self.capture(4, subscribers=None, viral=9)
        result = self.report()
        self.assertEqual((result["paidExcluded"], result["unknownExcluded"]), (1, 1))
        self.assertEqual(result["buckets"][2]["subscribers"], {"posts": 0, "median": None})
        self.assertEqual(result["buckets"][2]["viral"], {"posts": 1, "median": 9})

    def test_database_restart_and_disconnected_group(self):
        self.capture(1)
        vk.add_group(self.db, "disconnected")
        vk.prepare(self.db)
        self.assertEqual(self.report()["buckets"][2]["subscribers"]["posts"], 1)
        result = vk.analytics(self.db, {"group": ["disconnected"], "lab": ["24"], "offset": ["600"]})
        self.assertFalse(any(b["viral"]["posts"] for b in result["buckets"]))
        for query in ({"lab": ["24"]}, {"group": ["disconnected"], "lab": ["48"]},
                      {"group": ["disconnected"], "lab": ["24"], "offset": ["841"]}):
            with self.assertRaises(vk.VkError):
                vk.analytics(self.db, query)
