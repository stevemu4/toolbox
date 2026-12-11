import datetime
import tempfile
import unittest
from pathlib import Path

from xhs_collector.models import CollectorRecord
from xhs_collector.parsing import records_from_payload, to_int
from xhs_collector.storage import append_jsonl, write_csv


class ParsingTests(unittest.TestCase):
    def test_records_from_nested_payload(self):
        payload = {
            "data": {
                "items": [
                    {
                        "note_id": "abc",
                        "title": "标题",
                        "url": "https://www.xiaohongshu.com/explore/abc?xsec_token=t",
                        "author": {"nickname": "作者", "id": "u1"},
                        "liked_count": "1.2万",
                    }
                ]
            }
        }

        records = records_from_payload(payload, source="test", query="q")

        self.assertEqual(len(records), 1)
        self.assertEqual(records[0].note_id, "abc")
        self.assertEqual(records[0].author, "作者")
        self.assertEqual(records[0].liked_count, 12000)

    def test_to_int(self):
        self.assertEqual(to_int("2,300"), 2300)
        self.assertEqual(to_int("3.5万"), 35000)
        self.assertEqual(to_int("1.14万"), 11400)
        self.assertIsNone(to_int("inf"))
        self.assertIsNone(to_int("nan"))
        self.assertIsNone(to_int(float("nan")))
        self.assertIsNone(to_int("未知"))

    def test_storage_handles_dates_and_neutralizes_csv_formulas(self):
        rec = CollectorRecord(
            kind="note",
            source="test",
            title="=cmd|' /C calc'!A0",
            author="+evil",
            raw={"published": datetime.date(2026, 12, 11)},
        )
        with tempfile.TemporaryDirectory() as tmp:
            jsonl = Path(tmp) / "out.jsonl"
            csv_path = Path(tmp) / "out.csv"
            self.assertEqual(append_jsonl(jsonl, [rec]), 1)
            self.assertIn("2026-12-11", jsonl.read_text(encoding="utf-8"))
            self.assertEqual(write_csv(csv_path, [rec]), 1)
            csv_text = csv_path.read_text(encoding="utf-8")
            self.assertIn("'=cmd|", csv_text)
            self.assertIn("'+evil", csv_text)


if __name__ == "__main__":
    unittest.main()

