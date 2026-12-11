from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass


class OpenCliError(RuntimeError):
    pass


@dataclass
class OpenCliBackend:
    fmt: str = "yaml"
    timeout: int = 120

    def available(self) -> bool:
        return shutil.which("opencli") is not None

    def doctor(self) -> str:
        if not self.available():
            return (
                "opencli 未安装或不在 PATH 中。\n"
                "请安装 OpenCLI、打开 Chrome 并登录小红书后再运行采集命令。"
            )
        return "opencli 已在 PATH 中。请确保 Chrome 已打开并登录小红书。"

    def search(self, query: str) -> str:
        return self._run(["opencli", "xiaohongshu", "search", "-f", self.fmt, "--", query])

    def note(self, note_url: str) -> str:
        return self._run(["opencli", "xiaohongshu", "note", "-f", self.fmt, "--", note_url])

    def comments(self, note_id: str) -> str:
        return self._run(["opencli", "xiaohongshu", "comments", "-f", self.fmt, "--", note_id])

    def feed(self) -> str:
        return self._run(["opencli", "xiaohongshu", "feed", "-f", self.fmt])

    def user(self, user_id: str) -> str:
        return self._run(["opencli", "xiaohongshu", "user", "-f", self.fmt, "--", user_id])

    def _run(self, args: list[str]) -> str:
        if not self.available():
            raise OpenCliError("opencli 未安装或不在 PATH 中。")

        try:
            proc = subprocess.run(
                args,
                check=False,
                capture_output=True,
                text=True,
                timeout=self.timeout,
            )
        except subprocess.TimeoutExpired as exc:
            raise OpenCliError(f"后端命令超时：{' '.join(args[:3])}") from exc

        if proc.returncode != 0:
            stderr = (proc.stderr or "").strip()
            stdout = (proc.stdout or "").strip()
            message = stderr or stdout or f"opencli 退出码：{proc.returncode}"
            if "AUTH_REQUIRED" in message or "login" in message.lower():
                message += "\n请在 Chrome 中登录小红书后重试。"
            raise OpenCliError(message)

        return proc.stdout

