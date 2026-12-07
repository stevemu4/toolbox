import unittest

from xhs_collector.parsing import records_from_payload, to_int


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
        self.assertIsNone(to_int("未知"))


if __name__ == "__main__":
    unittest.main()

