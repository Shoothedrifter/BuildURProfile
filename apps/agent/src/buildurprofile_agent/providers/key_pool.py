"""硅基流动 Key 主备池：按序候选、按错误码冷却、全部冷却时放行最早到期的 Key。"""

import logging
import math
import os
import re
import time

from buildurprofile_agent.logging_config import event
from buildurprofile_agent.resume_dual.provider import ModelFailure

log = logging.getLogger(__name__)

DEFAULT_COOLDOWN_SECONDS = 86400.0
RATE_LIMIT_COOLDOWN_SECONDS = 60.0
# 只有这些失败换 Key 才有意义；超时、5xx、输出问题与 Key 无关，不切换
KEY_SWITCH_CODES = frozenset({"HTTP_401", "HTTP_402", "HTTP_403", "HTTP_429"})


def now() -> float:
    return time.monotonic()


def parse_api_keys(raw_keys: str, raw_key: str) -> tuple[str, ...]:
    """解析 Key 列表：KEYS 变量优先，逗号或空白分隔，去空、去重保序；空元组表示没配。"""
    if raw_keys.strip():
        if raw_key.strip():
            event(log, logging.WARNING, "resume_key_pool_key_ignored")
        source = raw_keys
    else:
        source = raw_key
    keys: list[str] = []
    for item in re.split(r"[,\s]+", source.strip()):
        if item and item not in keys:
            keys.append(item)
    return tuple(keys)


def parse_cooldown_seconds(raw: str) -> float:
    """冷却秒数：留空用默认值，非正数或非数字视为配置错误。"""
    raw = raw.strip()
    if not raw:
        return DEFAULT_COOLDOWN_SECONDS
    try:
        value = float(raw)
    except ValueError:
        raise ModelFailure("CONFIG_INVALID") from None
    if not math.isfinite(value) or value <= 0:
        raise ModelFailure("CONFIG_INVALID")
    return value


class KeyPool:
    def __init__(self, keys, cooldown_seconds: float = DEFAULT_COOLDOWN_SECONDS):
        self.keys = tuple(keys)
        self.cooldown_seconds = cooldown_seconds
        self._disabled_until: dict[int, float] = {}
        self._failure_codes: dict[int, str] = {}

    def __len__(self) -> int:
        return len(self.keys)

    def _remaining(self, index: int, now: float) -> float:
        return max(0.0, self._disabled_until.get(index, 0.0) - now)

    def acquire(self, now: float, exclude=()) -> int:
        """按序取第一个未冷却且不在 exclude 里的；都不行时放行 exclude 之外最早到期的，绝不空手拒绝。"""
        candidates = [index for index in range(len(self.keys)) if index not in exclude]
        for index in candidates:
            if self._remaining(index, now) <= 0:
                return index
        if not candidates:
            candidates = list(range(len(self.keys)))  # 全部排除时退回普通规则；调用方应在此之前停止
        return min(candidates, key=lambda index: self._disabled_until.get(index, 0.0))

    def report_success(self, index: int, now: float) -> bool:
        """清除冷却；仅当此前仍在冷却中（放行后成功）才返回 True，供记录恢复事件。"""
        recovered = self._remaining(index, now) > 0
        self._disabled_until.pop(index, None)
        self._failure_codes.pop(index, None)
        return recovered

    def report_failure(self, index: int, code: str, now: float) -> float:
        """按错误码冷却：429 限速短暂冷却，其余按配置时长；重复失败取更晚的到期时刻。"""
        seconds = RATE_LIMIT_COOLDOWN_SECONDS if code == "HTTP_429" else self.cooldown_seconds
        self._disabled_until[index] = max(self._disabled_until.get(index, 0.0), now + seconds)
        self._failure_codes[index] = code
        return seconds

    def failure_codes(self) -> list[str]:
        return [self._failure_codes.get(index, "") for index in range(len(self.keys))]


_pool: KeyPool | None = None


def reset_key_pool() -> None:
    global _pool
    _pool = None


def load_key_pool() -> KeyPool:
    """按环境变量建池并缓存为进程级单例；重启 Agent 归零。没配任何 Key 时报告配置缺失。"""
    global _pool
    if _pool is not None:
        return _pool
    keys = parse_api_keys(os.getenv("SILICONFLOW_API_KEYS", ""), os.getenv("SILICONFLOW_API_KEY", ""))
    if not keys:
        raise ModelFailure("CONFIG_MISSING")
    _pool = KeyPool(keys, parse_cooldown_seconds(os.getenv("SILICONFLOW_KEY_COOLDOWN_SECONDS", "")))
    event(log, logging.INFO, "resume_key_pool_ready", keys=len(_pool))
    return _pool
