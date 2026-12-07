from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass(slots=True)
class CollectorRecord:
    kind: str
    source: str
    query: str | None = None
    note_id: str | None = None
    url: str | None = None
    title: str | None = None
    author: str | None = None
    author_id: str | None = None
    liked_count: int | None = None
    comment_count: int | None = None
    collected_count: int | None = None
    shared_count: int | None = None
    crawled_at: str | None = None
    raw: Any = field(default=None)

    def to_dict(self) -> dict[str, Any]:
        return {key: value for key, value in asdict(self).items() if value is not None}

