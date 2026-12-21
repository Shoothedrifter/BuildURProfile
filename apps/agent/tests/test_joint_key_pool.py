import asyncio
import json
import logging

import httpx
import pytest

from buildurprofile_agent.logging_config import AgentFormatter
from buildurprofile_agent.providers import key_pool
from buildurprofile_agent.providers.key_pool import KeyPool, reset_key_pool
from buildurprofile_agent.resume_dual.provider import ModelFailure
from buildurprofile_agent.resume_joint import provider
from buildurprofile_agent.resume_joint.provider import JointResumeModel

OK = {"choices": [{"message": {"content": "{\"ok\": true}"}, "finish_reason": "stop"}]}


def status_response(status):
    return httpx.Response(status, json={"error": "synthetic"})


def ok_response():
    return httpx.Response(200, json=OK)


def batch_of(model):
    return model.batch((1,), {}, {1: "a"})


def model_with(handler, keys=("pk-test-a", "pk-test-b")):
    client = httpx.AsyncClient(base_url="https://example.test/v1/", transport=httpx.MockTransport(handler))
    return JointResumeModel(client, "fixture", pool=KeyPool(keys))


class InterleavedTransport(httpx.MockTransport):
    """请求先让出一次事件循环，让并发请求像真实网络那样交错发出。"""

    async def handle_async_request(self, request):
        await asyncio.sleep(0)
        return await super().handle_async_request(request)


def formatted_rows(caplog):
    """按生产 formatter 渲染捕获的记录：白名单外的字段在这一步才会被丢掉。"""
    formatter = AgentFormatter()
    return [json.loads(formatter.format(record)) for record in caplog.records]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 402, 403, 429])
async def test_request_switches_key_on_provider_rejection(status):
    seen = []

    def send(request):
        seen.append(request.headers["Authorization"])
        return status_response(status) if len(seen) == 1 else ok_response()

    model = model_with(send)
    async with model.client:
        assert await model.request(batch_of(model)) == {"ok": True}
    assert seen == ["Bearer pk-test-a", "Bearer pk-test-b"]
    assert model.pool.failure_codes()[0] == f"HTTP_{status}"


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [400, 404, 500, 503])
async def test_request_does_not_switch_key_for_request_or_server_errors(status, caplog):
    seen = []

    def send(request):
        seen.append(request.headers["Authorization"])
        return status_response(status)

    model = model_with(send)
    with caplog.at_level(logging.WARNING):
        async with model.client:
            with pytest.raises(ModelFailure, match=f"HTTP_{status}"):
                await model.request(batch_of(model))
    assert seen == ["Bearer pk-test-a"]
    assert not any(getattr(r, "agent_event", None) == "resume_key_switched" for r in caplog.records)


@pytest.mark.asyncio
async def test_request_exhausts_pool_and_raises_last_error(caplog):
    seen = []

    def send(request):
        seen.append(request.headers["Authorization"])
        return status_response(402 if len(seen) == 1 else 401)

    model = model_with(send)
    with caplog.at_level(logging.INFO):
        async with model.client:
            with pytest.raises(ModelFailure, match="HTTP_401"):
                await model.request(batch_of(model))
    assert seen == ["Bearer pk-test-a", "Bearer pk-test-b"]
    names = [getattr(r, "agent_event", None) for r in caplog.records]
    assert "resume_key_switched" in names and "resume_key_exhausted" in names
    # 日志里只能出现索引，不能出现任何 Key 值
    assert "pk-test" not in " ".join(str(r.__dict__) for r in caplog.records)


@pytest.mark.asyncio
async def test_request_starts_from_first_available_key():
    pool = KeyPool(("pk-test-a", "pk-test-b"))
    pool.report_failure(0, "HTTP_402", now=key_pool.now())
    seen = []

    def send(request):
        seen.append(request.headers["Authorization"])
        return ok_response()

    model = model_with(send)
    model.pool = pool
    # pk-test-a 冷却中、pk-test-b 可用：直接用 b，只请求一次
    async with model.client:
        await model.request(batch_of(model))
    assert seen == ["Bearer pk-test-b"]


@pytest.mark.asyncio
async def test_request_releases_earliest_cooled_key_and_logs_recovery(caplog):
    base = key_pool.now()
    pool = KeyPool(("pk-test-a", "pk-test-b"), cooldown_seconds=100)
    pool.report_failure(0, "HTTP_402", now=base)
    pool.report_failure(1, "HTTP_402", now=base + 50)  # a 更早到期
    seen = []

    def send(request):
        seen.append(request.headers["Authorization"])
        return ok_response()

    model = model_with(send)
    model.pool = pool
    with caplog.at_level(logging.INFO):
        async with model.client:
            await model.request(batch_of(model))
    # 全冷却放行最早到期的 a；成功后记恢复
    assert seen == ["Bearer pk-test-a"]
    recovered = [r for r in caplog.records if getattr(r, "agent_event", None) == "resume_key_recovered"]
    assert len(recovered) == 1 and recovered[0].agent_fields["key_index"] == 0


@pytest.mark.asyncio
async def test_parallel_batches_both_fail_over():
    seen = []

    def send(request):
        authorization = request.headers["Authorization"]
        seen.append(authorization)
        # 主 Key 额度用尽，备 Key 正常
        return status_response(402) if authorization == "Bearer pk-test-a" else ok_response()

    client = httpx.AsyncClient(base_url="https://example.test/v1/", transport=InterleavedTransport(send))
    model = JointResumeModel(client, "fixture", pool=KeyPool(("pk-test-a", "pk-test-b")))
    async with model.client:
        results = await asyncio.gather(model.request(batch_of(model)), model.request(batch_of(model)))
    assert results == [{"ok": True}, {"ok": True}]
    # 两批都在主 Key 被标记冷却前发出，所以各自经历一次 a → b
    assert seen.count("Bearer pk-test-a") == 2 and seen.count("Bearer pk-test-b") == 2


@pytest.mark.asyncio
async def test_request_without_pool_keeps_client_authorization():
    seen = []

    def send(request):
        seen.append(request.headers["Authorization"])
        return status_response(429)

    # pool=None：沿用旧路径，429 也只请求一次（与现有 test_provider_status_does_not_retry 一致）
    client = httpx.AsyncClient(base_url="https://example.test/v1/", transport=httpx.MockTransport(send),
                               headers={"Authorization": "Bearer pk-test-legacy"})
    model = JointResumeModel(client, "fixture")
    async with client:
        with pytest.raises(ModelFailure, match="HTTP_429"):
            await model.request(batch_of(model))
    assert seen == ["Bearer pk-test-legacy"]


@pytest.mark.asyncio
async def test_connect_builds_pool_from_env_without_client_authorization(monkeypatch):
    reset_key_pool()
    monkeypatch.setenv("SILICONFLOW_API_KEYS", "pk-test-a,pk-test-b")
    monkeypatch.delenv("SILICONFLOW_API_KEY", raising=False)
    monkeypatch.delenv("SILICONFLOW_KEY_COOLDOWN_SECONDS", raising=False)
    model = provider.JointResumeModel.connect()
    try:
        assert "Authorization" not in model.client.headers
        assert model.pool.keys == ("pk-test-a", "pk-test-b")
    finally:
        await model.close()
        reset_key_pool()


@pytest.mark.asyncio
async def test_connect_rejects_invalid_cooldown(monkeypatch):
    reset_key_pool()
    monkeypatch.setenv("SILICONFLOW_API_KEYS", "pk-test-a")
    monkeypatch.setenv("SILICONFLOW_KEY_COOLDOWN_SECONDS", "0")
    with pytest.raises(ModelFailure, match="CONFIG_INVALID"):
        provider.JointResumeModel.connect()
    reset_key_pool()


@pytest.mark.asyncio
async def test_request_tries_the_other_key_instead_of_retrying_a_rate_limited_one():
    pool = KeyPool(("pk-test-a", "pk-test-b"))
    pool.report_failure(1, "HTTP_402", now=key_pool.now())  # b 在长冷却中
    seen = []

    def send(request):
        authorization = request.headers["Authorization"]
        seen.append(authorization)
        # a 被限速；b 其实已充值可用
        return status_response(429) if authorization == "Bearer pk-test-a" else ok_response()

    model = model_with(send)
    model.pool = pool
    async with model.client:
        assert await model.request(batch_of(model)) == {"ok": True}
    # a 的 429 只冷却 60 秒、最早到期，但已试过：换未试过的 b，而不是再发一次 a
    assert seen == ["Bearer pk-test-a", "Bearer pk-test-b"]


@pytest.mark.asyncio
async def test_switched_and_exhausted_events_keep_indices_through_the_log_formatter(caplog):
    def send(request):
        return status_response(402 if request.headers["Authorization"] == "Bearer pk-test-a" else 401)

    model = model_with(send)
    with caplog.at_level(logging.INFO):
        async with model.client:
            with pytest.raises(ModelFailure, match="HTTP_401"):
                await model.request(batch_of(model))
    rows = {row["event"]: row for row in formatted_rows(caplog)}
    switched = rows["resume_key_switched"]
    assert (switched["from_index"], switched["to_index"], switched["code"]) == (0, 1, "HTTP_402")
    assert switched["cooldown_seconds"] == 86400
    assert rows["resume_key_exhausted"]["codes"] == ["HTTP_402", "HTTP_401"]


@pytest.mark.asyncio
async def test_recovered_event_keeps_key_index_through_the_log_formatter(caplog):
    base = key_pool.now()
    pool = KeyPool(("pk-test-a", "pk-test-b"), cooldown_seconds=100)
    pool.report_failure(0, "HTTP_402", now=base)
    pool.report_failure(1, "HTTP_402", now=base + 50)  # a 更早到期，放行 a
    model = model_with(lambda request: ok_response())
    model.pool = pool
    with caplog.at_level(logging.INFO):
        async with model.client:
            await model.request(batch_of(model))
    recovered = [row for row in formatted_rows(caplog) if row["event"] == "resume_key_recovered"]
    assert [row["key_index"] for row in recovered] == [0]
