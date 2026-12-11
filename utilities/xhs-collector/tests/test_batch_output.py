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
