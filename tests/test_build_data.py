import copy, os, sys, unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import build_data as b

WEEK = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


def cal(sid, days, start="20261222", end="20270122"):
    return {"service_id": sid, "start_date": start, "end_date": end, **{d: str(n) for d, n in zip(WEEK, days)}}


class Services(unittest.TestCase):
    def test_exceptions_are_kept(self):
        s = b.build_services({"calendar": [cal("wk", [1, 1, 1, 1, 1, 0, 0])], "calendar_dates": [
            {"service_id": "wk", "date": "20261225", "exception_type": "2"},
            {"service_id": "extra", "date": "20261225", "exception_type": "1"}]})
        self.assertEqual(s["wk"]["removed"], ["20261225"])
        self.assertEqual(s["extra"], {"days": [0] * 7, "start": "20261225", "end": "20261225", "added": ["20261225"]})

    def test_only_a_later_start_date_is_not_a_change(self):
        old = {"services": {"wk": {"days": [1], "start": "20261221", "end": "20270122"}}, "patterns": [1]}
        new = copy.deepcopy(old)
        new["services"]["wk"]["start"] = "20261222"
        self.assertTrue(b.same_timetable(old, new))
        self.assertFalse(b.same_timetable(new, old))
        new["patterns"] = [2]
        self.assertFalse(b.same_timetable(old, new))


if __name__ == "__main__":
    unittest.main()
