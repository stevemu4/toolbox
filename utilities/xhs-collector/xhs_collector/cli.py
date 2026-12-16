from __future__ import annotations

import argparse
import random
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterator
from uuid import uuid4

from .backends import OpenCliBackend, OpenCliError
from .models import CollectorRecord
from .parsing import parse_backend_output, records_from_payload
from .storage import append_jsonl, write_csv


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="xhs-collector",
        description="只读小红书采集器，默认使用 OpenCLI 浏览器登录态后端。",
    )
    parser.add_argument("--format", choices=["yaml", "json"], default="yaml", help="后端输出格式")
    parser.add_argument("--timeout", type=int, default=120, help="单次后端命令超时时间，单位秒")
    parser.add_argument("--min-delay", type=float, default=3.0, help="连续请求之间的最小间隔")
    parser.add_argument("--jitter", type=float, default=1.0, help="额外随机等待秒数上限")

    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("doctor", help="检查本机后端是否可用")

    search = sub.add_parser("search", help="搜索笔记")
    search.add_argument("query")
    search.add_argument("--limit", type=int, default=20)
    search.add_argument("--with-detail", action="store_true", help="用搜索结果中的完整 URL 继续读取详情")
    add_output_args(search)

    note = sub.add_parser("note", help="读取笔记详情，建议传入含 xsec_token 的完整 URL")
    note.add_argument("url")
    add_output_args(note)

    comments = sub.add_parser("comments", help="读取公开评论")
    comments.add_argument("note_id")
    add_output_args(comments)

    feed = sub.add_parser("feed", help="读取首页推荐")
    add_output_args(feed)

    user = sub.add_parser("user", help="读取用户主页公开笔记")
    user.add_argument("user_id")
    add_output_args(user)

    batch = sub.add_parser("batch-search", help="从文本文件逐行读取关键词并搜索")
    batch.add_argument("keyword_file", type=Path)
    batch.add_argument("--per-keyword", type=int, default=10)
    add_output_args(batch)

    return parser


def add_output_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--out", type=Path, default=Path("data/xhs_records.jsonl"), help="JSONL 输出路径")
    parser.add_argument("--csv", type=Path, help="本次运行的 CSV 索引（覆盖写入，不展开评论和详情正文）")
    parser.add_argument("--raw-dir", type=Path, help="保存后端原始输出的目录")


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    backend = OpenCliBackend(fmt=args.format, timeout=args.timeout)

    if args.command == "doctor":
        print(backend.doctor())
        return 0 if backend.available() else 2

    if args.timeout <= 0:
        print("--timeout 必须大于 0。", file=sys.stderr)
        return 2
    if getattr(args, "limit", 1) < 0 or getattr(args, "per_keyword", 1) < 0:
        print("--limit 与 --per-keyword 不能为负数。", file=sys.stderr)
        return 2
    if args.csv and args.csv.resolve() == args.out.resolve():
        print("JSONL 和 CSV 需要不同的输出文件。", file=sys.stderr)
        return 2
    if args.csv:
        print(
            f"CSV 仅含本次运行的记录索引，会覆盖 {args.csv}。"
            f"评论与详情不逐条展开，原始内容请查看 JSONL 的 raw 字段（追加到 {args.out}）。",
            file=sys.stderr,
        )
    total = 0
    csv_rows: list[CollectorRecord] = []
    try:
        batches = command_batches(args, backend)
        for records in batches:
            total += append_jsonl(args.out, records)
            if args.csv:
                csv_rows.extend(records)
    except (OpenCliError, OSError, ValueError) as exc:
        print(f"采集未完成：{exc}。已写入 {total} 条记录到 {args.out}", file=sys.stderr)
        if args.csv and csv_rows:
            try:
                write_csv(args.csv, csv_rows)
            except OSError as csv_error:
                print(f"CSV 写入失败：{csv_error}", file=sys.stderr)
        return 1
    if args.csv:
        try:
            write_csv(args.csv, csv_rows)
        except OSError as exc:
            print(f"JSONL 已保存，CSV 写入失败：{exc}", file=sys.stderr)
            return 1
    print(f"完成：写入 {total} 条记录到 {args.out}")
    return 0


def command_batches(args: argparse.Namespace, backend: OpenCliBackend) -> Iterator[list[CollectorRecord]]:
    if args.command == "batch-search":
        yield from keyword_batches(args, backend)
        return
    if args.command == "search" and args.with_detail:
        now = iso_now()
        records = collect_payload(
            call=lambda: backend.search(args.query),
            fmt=args.format,
            source="opencli.search",
            query=args.query,
            raw_dir=args.raw_dir,
            raw_name=safe_name(f"search-{args.query}"),
        )[: args.limit]
        stamp(records, now)
        yield records
        for detail in iter_details(records, args, backend):
            yield [detail]
        return
    yield run_command(args, backend)


def keyword_batches(args: argparse.Namespace, backend: OpenCliBackend) -> Iterator[list[CollectorRecord]]:
    for index, keyword in enumerate(read_keywords(args.keyword_file)):
        if index:
            polite_sleep(args.min_delay, args.jitter)
        records = collect_payload(
            call=lambda: backend.search(keyword),
            fmt=args.format,
            source="opencli.search",
            query=keyword,
            raw_dir=args.raw_dir,
            raw_name=safe_name(f"search-{keyword}"),
        )[: args.per_keyword]
        stamp(records, iso_now())
        yield records


def run_command(args: argparse.Namespace, backend: OpenCliBackend) -> list[CollectorRecord]:
    now = iso_now()

    if args.command == "search":
        records = collect_payload(
            call=lambda: backend.search(args.query),
            fmt=args.format,
            source="opencli.search",
            query=args.query,
            raw_dir=args.raw_dir,
            raw_name=safe_name(f"search-{args.query}"),
        )[: args.limit]
        stamp(records, now)
        if args.with_detail:
            detail_records = collect_details(records, args, backend)
            records.extend(detail_records)
        return records

    if args.command == "batch-search":
        return [record for batch in keyword_batches(args, backend) for record in batch]

    if args.command == "note":
        record = collect_raw_record(
            call=lambda: backend.note(args.url),
            fmt=args.format,
            source="opencli.note",
            kind="note_detail",
            raw_dir=args.raw_dir,
            raw_name=safe_name("note-detail"),
        )
        record.url = args.url
        record.crawled_at = now
        return [record]

    if args.command == "comments":
        record = collect_raw_record(
            call=lambda: backend.comments(args.note_id),
            fmt=args.format,
            source="opencli.comments",
            kind="comments",
            raw_dir=args.raw_dir,
            raw_name=safe_name(f"comments-{args.note_id}"),
        )
        record.note_id = args.note_id
        record.crawled_at = now
        return [record]

    if args.command == "feed":
        records = collect_payload(
            call=backend.feed,
            fmt=args.format,
            source="opencli.feed",
            query=None,
            raw_dir=args.raw_dir,
            raw_name="feed",
        )
        stamp(records, now)
        return records

    if args.command == "user":
        records = collect_payload(
            call=lambda: backend.user(args.user_id),
            fmt=args.format,
            source="opencli.user",
            query=args.user_id,
            raw_dir=args.raw_dir,
            raw_name=safe_name(f"user-{args.user_id}"),
        )
        stamp(records, now)
        return records

    raise OpenCliError(f"未知命令：{args.command}")


def collect_payload(
    *,
    call: Callable[[], str],
    fmt: str,
    source: str,
    query: str | None,
    raw_dir: Path | None,
    raw_name: str,
) -> list[CollectorRecord]:
    raw = call()
    save_raw(raw_dir, raw_name, raw)
    payload = parse_backend_output(raw, fmt)
    records = records_from_payload(payload, source=source, query=query)
    if records:
        return records
    return [CollectorRecord(kind="raw", source=source, query=query, raw=payload)]


def collect_raw_record(
    *,
    call: Callable[[], str],
    fmt: str,
    source: str,
    kind: str,
    raw_dir: Path | None,
    raw_name: str,
) -> CollectorRecord:
    raw = call()
    save_raw(raw_dir, raw_name, raw)
    payload = parse_backend_output(raw, fmt)
    return CollectorRecord(kind=kind, source=source, raw=payload)


def iter_details(
    records: list[CollectorRecord],
    args: argparse.Namespace,
    backend: OpenCliBackend,
) -> Iterator[CollectorRecord]:
    count = 0
    for record in records:
        if not record.url:
            continue
        polite_sleep(args.min_delay, args.jitter)
        detail = collect_raw_record(
            call=lambda url=record.url: backend.note(url),
            fmt=args.format,
            source="opencli.note",
            kind="note_detail",
            raw_dir=args.raw_dir,
            raw_name=safe_name(f"detail-{record.note_id or count}"),
        )
        detail.note_id = record.note_id
        detail.url = record.url
        detail.query = record.query
        detail.crawled_at = iso_now()
        count += 1
        yield detail


def collect_details(
    records: list[CollectorRecord],
    args: argparse.Namespace,
    backend: OpenCliBackend,
) -> list[CollectorRecord]:
    return list(iter_details(records, args, backend))


def polite_sleep(min_delay: float, jitter: float) -> None:
    delay = max(0.0, min_delay) + random.uniform(0.0, max(0.0, jitter))
    time.sleep(delay)


def stamp(records: list[CollectorRecord], crawled_at: str) -> None:
    for record in records:
        record.crawled_at = crawled_at


def read_keywords(path: Path) -> list[str]:
    return [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def save_raw(raw_dir: Path | None, name: str, raw: str) -> None:
    if not raw_dir:
        return
    raw_dir.mkdir(parents=True, exist_ok=True)
    path = raw_dir / f"{name}-{time.time_ns()}-{uuid4().hex[:8]}.txt"
    path.write_text(raw, encoding="utf-8")


def safe_name(value: str) -> str:
    allowed = [ch if ch.isalnum() or ch in ("-", "_") else "-" for ch in value.strip()]
    return "".join(allowed).strip("-")[:80] or "xhs"


def iso_now() -> str:
    return datetime.now(timezone.utc).isoformat()


if __name__ == "__main__":
    raise SystemExit(main())

