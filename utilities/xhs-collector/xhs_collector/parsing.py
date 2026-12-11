from __future__ import annotations

import json
import math
import re
from collections.abc import Iterable
from typing import Any

from .models import CollectorRecord

URL_RE = re.compile(r"https?://[^\s)'\"<>]+")


def parse_backend_output(raw: str, fmt: str) -> Any:
    text = raw.strip()
    if not text:
        return None

    if fmt == "json":
        try:
            return json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValueError(f"后端返回的 JSON 无法解析：{exc}") from exc

    if fmt == "yaml":
        try:
            import yaml  # type: ignore
        except ImportError:
            return {"raw_text": raw, "urls": URL_RE.findall(raw)}
        try:
            return yaml.safe_load(text)
        except Exception as exc:
            raise ValueError(f"后端返回的 YAML 无法解析：{exc}") from exc

    return {"raw_text": raw, "urls": URL_RE.findall(raw)}


def iter_dicts(value: Any) -> Iterable[dict[str, Any]]:
    if isinstance(value, dict):
        if looks_like_note(value):
            yield value
        for child in value.values():
            yield from iter_dicts(child)
    elif isinstance(value, list):
        for child in value:
            yield from iter_dicts(child)


def looks_like_note(value: dict[str, Any]) -> bool:
    keys = {str(key).lower() for key in value}
    has_note_identity = bool(keys & {"note_id", "noteid", "id", "url", "link", "href", "share_url"})
    has_note_text = bool(keys & {"title", "desc", "content", "display_title"})
    return has_note_identity and has_note_text


def normalize_note(raw_note: dict[str, Any], *, source: str, query: str | None = None) -> CollectorRecord:
    author = first_present(raw_note, "author", "nickname", "user_name", "username")
    if isinstance(author, dict):
        author_name = first_present(author, "nickname", "name", "username")
        author_id = first_present(author, "id", "user_id", "userId")
    else:
        author_name = stringify(author)
        author_id = first_present(raw_note, "author_id", "user_id", "userId")

    return CollectorRecord(
        kind="note",
        source=source,
        query=query,
        note_id=stringify(first_present(raw_note, "note_id", "noteId", "noteid", "id")),
        url=stringify(first_present(raw_note, "url", "link", "href", "share_url")),
        title=stringify(first_present(raw_note, "title", "display_title", "desc", "content")),
        author=stringify(author_name),
        author_id=stringify(author_id),
        liked_count=to_int(first_present(raw_note, "liked_count", "likes", "like_count")),
        comment_count=to_int(first_present(raw_note, "comment_count", "comments")),
        collected_count=to_int(first_present(raw_note, "collected_count", "collect_count", "favorites")),
        shared_count=to_int(first_present(raw_note, "shared_count", "share_count", "shares")),
        raw=raw_note,
    )


def records_from_payload(payload: Any, *, source: str, query: str | None = None) -> list[CollectorRecord]:
    if payload is None:
        return []

    records: list[CollectorRecord] = []
    seen: set[tuple[str | None, str | None]] = set()
    for item in iter_dicts(payload):
        record = normalize_note(item, source=source, query=query)
        key = (record.note_id, record.url)
        if key in seen:
            continue
        seen.add(key)
        records.append(record)
    return records


def first_present(data: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in data and data[key] not in ("", None):
            return data[key]
    return None


def stringify(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        return value.strip() or None
    return str(value)


def to_int(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return round(value) if math.isfinite(value) else None
    text = str(value).strip().replace(",", "")
    multiplier = 1
    if text.endswith("万"):
        multiplier = 10000
        text = text[:-1]
    try:
        parsed = float(text)
        if not math.isfinite(parsed):
            return None
        return round(parsed * multiplier)
    except (ValueError, OverflowError):
        return None
