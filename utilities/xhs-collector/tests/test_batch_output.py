import csv
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from xhs_collector.cli import OpenCliError, main


class BatchOutputTests(unittest.TestCase):
    def test_partial_batch_remains_available_after_backend_error(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            keywords = root / "queries.txt"
            keywords.write_text("first\nsecond", encoding="utf-8")
            output = root / "out.jsonl"
            csv_file = root / "out.csv"
            with patch("xhs_collector.cli.OpenCliBackend") as backend:
                backend.return_value.search.side_effect = ['{"note_id":"abc","title":"saved"}', OpenCliError("paused")]
                code = main(["--format", "json", "--min-delay", "0", "--jitter", "0",
                             "batch-search", str(keywords), "--out", str(output), "--csv", str(csv_file)])
            self.assertEqual(code, 1)
            self.assertEqual(len(output.read_text().splitlines()), 1)
            with csv_file.open(encoding="utf-8", newline="") as file:
                rows = list(csv.DictReader(file))
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["query"], "first")

    def test_csv_describes_index_and_preserves_comments_in_jsonl(self):
        import io
        import json
        from contextlib import redirect_stderr

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "notes.jsonl"
            index = Path(directory) / "notes.csv"
            payload = {"comments": [{"text": "first\nsecond"}, {"text": "another"}, {"unknown": 1}]}
            notice = io.StringIO()
            with patch("xhs_collector.cli.OpenCliBackend") as backend, redirect_stderr(notice):
                backend.return_value.comments.return_value = json.dumps(payload)
                code = main(["--format", "json", "comments", "abc", "--out", str(output), "--csv", str(index)])
            self.assertEqual(code, 0)
            self.assertIn("索引", notice.getvalue())
            self.assertIn("JSONL", notice.getvalue())
            self.assertIn(str(output), notice.getvalue())
            self.assertEqual(json.loads(output.read_text())["raw"], payload)
            with index.open(encoding="utf-8", newline="") as file:
                rows = list(csv.DictReader(file))
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["note_id"], "abc")
            self.assertNotIn("another", index.read_text())
