from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Iterable

from .models import CollectorRecord

CSV_FIELDS = [
    "kind",
    "source",
    "query",
    "note_id",
    "url",
    "title",
    "author",
    "author_id",
    "liked_count",
    "comment_count",
    "collected_count",
    "shared_count",
    "crawled_at",
]


def append_jsonl(path: Path, records: Iterable[CollectorRecord]) -> int:
    ensure_parent(path)
    count = 0
    with path.open("a", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record.to_dict(), ensure_ascii=False, sort_keys=True))
            handle.write("\n")
            count += 1
    return count


def write_csv(path: Path, records: Iterable[CollectorRecord]) -> int:
    ensure_parent(path)
    rows = [record.to_dict() for record in records]
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_FIELDS, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow(row)
    return len(rows)


def ensure_parent(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)

