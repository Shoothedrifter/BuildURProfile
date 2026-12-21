import json
import logging
import pytest

from buildurprofile_agent.logging_config import AgentFormatter
from buildurprofile_agent.providers import key_pool
from buildurprofile_agent.providers.key_pool import (
    DEFAULT_COOLDOWN_SECONDS, RATE_LIMIT_COOLDOWN_SECONDS, KeyPool,
    parse_api_keys, parse_cooldown_seconds, load_key_pool, reset_key_pool,
)
from buildurprofile_agent.resume_dual.provider import ModelFailure


def test_parse_api_keys_skips_blank_entries_and_dedupes():
    assert parse_api_keys("pk-test-a, ,pk-test-b pk-test-a", "") == ("pk-test-a", "pk-test-b")


def test_parse_api_keys_prefers_keys_variable_and_warns(caplog):
    with caplog.at_level(logging.WARNING):
        keys = parse_api_keys("pk-test-a", "pk-legacy")
    assert keys == ("pk-test-a",)
    assert any(getattr(r, "agent_event", None) == "resume_key_pool_key_ignored" for r in caplog.records)


def test_parse_api_keys_accepts_single_key_variable():
    assert parse_api_keys("", " pk-legacy ") == ("pk-legacy",)
    assert parse_api_keys("", "") == ()


def test_parse_cooldown_seconds_defaults_and_rejects_non_positive_or_non_numeric():
    assert parse_cooldown_seconds("") == DEFAULT_COOLDOWN_SECONDS
    assert parse_cooldown_seconds(" 600 ") == 600.0
    for raw in ("0", "-5", "abc"):
        with pytest.raises(ModelFailure, match="CONFIG_INVALID"):
            parse_cooldown_seconds(raw)


def test_acquire_prefers_first_available_key():
    pool = KeyPool(("pk-test-a", "pk-test-b", "pk-test-c"))
    assert [pool.acquire(now=0.0) for _ in range(3)] == [0, 0, 0]


def test_acquire_releases_earliest_expired_key_when_all_cooling():
    pool = KeyPool(("pk-test-a", "pk-test-b"), cooldown_seconds=100)
    pool.report_failure(0, "HTTP_402", now=0.0)
    pool.report_failure(1, "HTTP_402", now=50.0)
    # a 到期 100、b 到期 150：全冷却时放行最早到期的 a
    assert pool.acquire(now=60.0) == 0
    # b 仍在冷却，a 已到期：正常按序取 a
    assert pool.acquire(now=120.0) == 0


def test_acquire_skips_excluded_indices_even_when_all_cooling():
    pool = KeyPool(("pk-test-a", "pk-test-b"), cooldown_seconds=100)
    pool.report_failure(0, "HTTP_429", now=0.0)  # a 60 秒后到期，更早
    pool.report_failure(1, "HTTP_402", now=0.0)  # b 100 秒后到期
    # 全冷却时放行最早到期的 a；a 已试过则放行 b，而不是再给 a
    assert pool.acquire(now=10.0, exclude=(0,)) == 1
    assert pool.acquire(now=10.0, exclude=(1,)) == 0


def test_failure_cooldown_depends_on_code():
    pool = KeyPool(("pk-test-a",), cooldown_seconds=100)
    assert pool.report_failure(0, "HTTP_402", now=0.0) == 100
    assert pool.acquire(now=50.0) == 0  # 单 Key 全冷却仍放行
    assert pool.report_failure(0, "HTTP_429", now=100.0) == RATE_LIMIT_COOLDOWN_SECONDS


def test_success_clears_cooldown_and_reports_recovery_only_once():
    pool = KeyPool(("pk-test-a", "pk-test-b"), cooldown_seconds=100)
    pool.report_failure(0, "HTTP_402", now=0.0)
    assert pool.failure_codes() == ["HTTP_402", ""]
    assert pool.report_success(0, now=10.0) is True   # 冷却中放行后成功 → 恢复
    assert pool.report_success(0, now=20.0) is False  # 本来就健康
    assert pool.acquire(now=10.0) == 0
    assert pool.failure_codes() == ["", ""]


def test_load_key_pool_builds_singleton_from_env(monkeypatch, caplog):
    reset_key_pool()
    monkeypatch.setenv("SILICONFLOW_API_KEYS", "pk-test-a,pk-test-b")
    monkeypatch.setenv("SILICONFLOW_KEY_COOLDOWN_SECONDS", "60")
    monkeypatch.delenv("SILICONFLOW_API_KEY", raising=False)
    with caplog.at_level(logging.INFO):
        first = load_key_pool()
    assert first.keys == ("pk-test-a", "pk-test-b") and first.cooldown_seconds == 60.0
    assert any(getattr(r, "agent_event", None) == "resume_key_pool_ready" for r in caplog.records)
    ready = next(r for r in caplog.records if getattr(r, "agent_event", None) == "resume_key_pool_ready")
    assert json.loads(AgentFormatter().format(ready))["keys"] == 2
    assert load_key_pool() is first  # 复用单例
    reset_key_pool()


def test_load_key_pool_without_keys_raises_config_missing(monkeypatch):
    reset_key_pool()
    monkeypatch.setenv("SILICONFLOW_API_KEYS", " , ")
    monkeypatch.delenv("SILICONFLOW_API_KEY", raising=False)
    with pytest.raises(ModelFailure, match="CONFIG_MISSING"):
        load_key_pool()
