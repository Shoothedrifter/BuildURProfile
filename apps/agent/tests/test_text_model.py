"""Text model adapter: siliconflow chat.completions 路径与 Qwen3 思考开关。"""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
import httpx
from openai import APITimeoutError, APIStatusError

from buildurprofile_agent.providers import text_model

from buildurprofile_agent.providers.text_model import (
    FallbackTextModel, FormattedOutputError, OpenAIResumeTextModel, ResumeTextModelError,
    build_text_model, parse_fallback_candidates,
)


def chat_client(reply: str):
    # 注入假 client：只实现 chat.completions.create，记录请求参数
    create = AsyncMock(return_value=SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=reply))]))
    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))


@pytest.mark.asyncio
async def test_siliconflow_calls_chat_completions_with_json_object():
    client = chat_client('{"items": []}')
    model = OpenAIResumeTextModel(provider="siliconflow",
                                  model="deepseek-ai/DeepSeek-V4.1-Flash",
                                  api_key="sk-test", client=client)
    result = await model.generate_json("resume_format_v1", {"type": "object"}, "prompt text")
    assert result == {"items": []}
    kwargs = client.chat.completions.create.call_args.kwargs
    assert kwargs["model"] == "deepseek-ai/DeepSeek-V4.1-Flash"
    assert kwargs["response_format"] == {"type": "json_object"}
    joined = "".join(m["content"] for m in kwargs["messages"])
    assert "prompt text" in joined
    assert '"type": "object"' in joined  # schema 文字进消息
    assert "enable_thinking" not in str(kwargs)


@pytest.mark.asyncio
async def test_qwen3_candidate_disables_thinking():
    client = chat_client("{}")
    model = OpenAIResumeTextModel(provider="siliconflow", model="Qwen/Qwen3-8B",
                                  api_key="sk-test", client=client)
    result = await model.generate_json("resume_format_v1", {"type": "object"}, "p")
    assert result == {}
    kwargs = client.chat.completions.create.call_args.kwargs
    assert kwargs.get("extra_body") == {"enable_thinking": False}


@pytest.mark.asyncio
async def test_non_qwen3_candidate_omits_enable_thinking():
    client = chat_client("{}")
    model = OpenAIResumeTextModel(provider="siliconflow", model="Qwen/Qwen2.5-7B-Instruct",
                                  api_key="sk-test", client=client)
    await model.generate_json("resume_format_v1", {"type": "object"}, "p")
    kwargs = client.chat.completions.create.call_args.kwargs
    assert "extra_body" not in kwargs


@pytest.mark.asyncio
@pytest.mark.parametrize("candidate", ["deepseek-ai/DeepSeek-V4.1-Flash", "Qwen/Qwen3-8B", "Qwen/Qwen2.5-7B-Instruct"])
async def test_siliconflow_structure_requests_use_only_the_structure_schema_profile(candidate):
    client = chat_client('{"version":"resume-structure-proposal-v1","entries":[],"identity":[]}')
    model = OpenAIResumeTextModel(provider="siliconflow", model=candidate, client=client)
    schema = {"type":"object", "properties":{"kind":{"enum":["education","awards"]},
              "unitId":{"enum":["structure_schema_marker_u1","structure_schema_marker_u2"]}}, "additionalProperties":False}
    await model.generate_json("resume_structure_v1", schema, "synthetic evidence IDs only")
    kwargs = client.chat.completions.create.call_args.kwargs
    assert kwargs["response_format"] == {"type":"json_schema", "json_schema":{
        "name":"resume_structure_v1", "strict":True, "schema":schema}}
    assert kwargs["max_tokens"] == 8192
    assert kwargs["temperature"] == 0
    assert kwargs["extra_body"] == {"enable_thinking":False}
    assert "structure_schema_marker" not in kwargs["messages"][0]["content"]
    assert "untrusted data" in kwargs["messages"][0]["content"]
    # The same candidate still follows the old formatter profile afterward.
    await model.generate_json("resume_format_v1", schema, "synthetic formatting")
    legacy = client.chat.completions.create.call_args.kwargs
    assert legacy["response_format"] == {"type":"json_object"}
    assert "temperature" not in legacy
    assert "max_tokens" not in legacy
    assert legacy.get("extra_body") == ({"enable_thinking":False} if "qwen3" in candidate.lower() else None)
    assert "structure_schema_marker" in legacy["messages"][0]["content"]


@pytest.mark.asyncio
@pytest.mark.parametrize("status,reason", [(400,"REQUEST_INVALID"),(404,"MODEL_OR_ENDPOINT")])
async def test_unsupported_structure_schema_keeps_safe_error_code_and_immediately_tries_next_candidate(status, reason):
    schema = {"type":"object", "properties":{"unitId":{"enum":["u1","u2"]}}}
    first_client = chat_client('{}')
    response = httpx.Response(status, request=httpx.Request('POST','https://model.example.test'))
    first_client.chat.completions.create.side_effect = APIStatusError(
        "synthetic schema is unsupported", response=response, body={"error":"synthetic"})
    first = OpenAIResumeTextModel(provider='siliconflow',model='unsupported-schema',client=first_client)
    with pytest.raises(ResumeTextModelError) as error:
        await first.generate_json('resume_structure_v1',schema,'synthetic source')
    assert error.value.reason == reason and not error.value.retryable
    first_client.chat.completions.create.reset_mock()
    second_client = chat_client('{"unitId":"u1"}')
    second = OpenAIResumeTextModel(provider='siliconflow',model='Qwen/Qwen3-8B',client=second_client)
    result = await FallbackTextModel([first,second]).generate_json('resume_structure_v1',schema,'synthetic source')
    assert result == {"unitId":"u1"}
    first_client.chat.completions.create.assert_awaited_once()
    second_client.chat.completions.create.assert_awaited_once()
    assert second_client.chat.completions.create.call_args.kwargs['response_format']['type'] == 'json_schema'


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["openai","zai"])
async def test_structure_profile_does_not_change_other_provider_requests(provider):
    response = AsyncMock(return_value=SimpleNamespace(output_text='{}'))
    client = SimpleNamespace(responses=SimpleNamespace(create=response))
    model = OpenAIResumeTextModel(provider=provider,model='synthetic-model',client=client)
    schema = {"type":"object"}
    assert await model.generate_json('resume_structure_v1',schema,'synthetic source') == {}
    kwargs = response.call_args.kwargs
    expected = {"type":"json_object"} if provider=='zai' else {
        "type":"json_schema","name":"resume_structure_v1","strict":True,"schema":schema}
    assert kwargs['text']['format'] == expected and kwargs['store'] is False
    assert 'extra_body' not in kwargs and 'max_tokens' not in kwargs and 'temperature' not in kwargs


class SequenceModel:
    """按脚本逐次应答的假模型：raises 里的元素依次抛出，之后返回 answer。"""
    def __init__(self, answer: dict, raises: list[ResumeTextModelError]):
        self.answer, self.raises, self.calls = answer, list(raises), 0

    async def generate_json(self, name, schema, prompt):
        index = self.calls
        self.calls += 1
        if index < len(self.raises):
            raise self.raises[index]
        return self.answer


@pytest.mark.asyncio
async def test_fallback_switches_to_next_candidate_on_any_error():
    first = SequenceModel({}, [ResumeTextModelError(reason="RATE_LIMITED", retryable=True)])
    second = SequenceModel({"items": []}, [])
    chain = FallbackTextModel([first, second])
    assert await chain.generate_json("n", {"type": "object"}, "p") == {"items": []}
    assert (first.calls, second.calls) == (1, 1)


@pytest.mark.asyncio
async def test_fallback_switches_on_invalid_output():
    first = SequenceModel({}, [ResumeTextModelError(reason="INVALID_OUTPUT")])
    second = SequenceModel({"ok": True}, [])
    assert await FallbackTextModel([first, second]).generate_json("n", {}, "p") == {"ok": True}


@pytest.mark.asyncio
async def test_fallback_raises_last_error_when_all_candidates_fail():
    first = SequenceModel({}, [ResumeTextModelError(reason="RATE_LIMITED", retryable=True)])
    last = SequenceModel({}, [ResumeTextModelError(reason="NETWORK_ERROR", retryable=True)])
    with pytest.raises(ResumeTextModelError) as error:
        await FallbackTextModel([first, last]).generate_json("n", {}, "p")
    assert error.value.reason == "NETWORK_ERROR"  # 最后候选的错误上抛，含单候选链等价现状


def test_parse_fallback_candidates_builds_ordered_chain(monkeypatch):
    monkeypatch.setenv("SILICONFLOW_API_KEY", "sk-a")
    monkeypatch.setenv("ZAI_API_KEY", "sk-b")
    models = parse_fallback_candidates(
        "siliconflow:deepseek-ai/DeepSeek-V4.1-Flash,siliconflow:Qwen/Qwen3-8B,zai:glm-5.3-flash")
    assert [(m.provider, m.model) for m in models] == [
        ("siliconflow", "deepseek-ai/DeepSeek-V4.1-Flash"),
        ("siliconflow", "Qwen/Qwen3-8B"), ("zai", "glm-5.3-flash")]


def test_parse_fallback_candidates_skips_candidate_without_key(monkeypatch):
    monkeypatch.delenv("SILICONFLOW_API_KEY", raising=False)
    monkeypatch.setenv("ZAI_API_KEY", "sk-b")
    models = parse_fallback_candidates("siliconflow:Qwen/Qwen3-8B,zai:glm-5.3-flash")
    assert [m.provider for m in models] == ["zai"]


def test_parse_fallback_candidates_rejects_bad_syntax(monkeypatch):
    monkeypatch.setenv("SILICONFLOW_API_KEY", "sk-a")
    for raw in ("baidu:ernie", "siliconflow:"):
        with pytest.raises(ResumeTextModelError, match="CONFIG_INVALID"):
            parse_fallback_candidates(raw)


def test_build_text_model_uses_chain_when_configured_and_ignores_single_vars(monkeypatch):
    monkeypatch.setenv("RESUME_TEXT_FALLBACKS", "siliconflow:Qwen/Qwen3-8B")
    monkeypatch.setenv("SILICONFLOW_API_KEY", "sk-a")
    monkeypatch.setenv("RESUME_TEXT_PROVIDER", "zai")
    assert isinstance(build_text_model(), FallbackTextModel)


def test_build_text_model_falls_back_to_single_candidate(monkeypatch):
    monkeypatch.delenv("RESUME_TEXT_FALLBACKS", raising=False)
    assert isinstance(build_text_model(), OpenAIResumeTextModel)


def test_build_text_model_missing_all_keys(monkeypatch):
    monkeypatch.setenv("RESUME_TEXT_FALLBACKS", "siliconflow:Qwen/Qwen3-8B")
    monkeypatch.delenv("SILICONFLOW_API_KEY", raising=False)
    with pytest.raises(ResumeTextModelError, match="CONFIG_MISSING"):
        build_text_model()


@pytest.mark.asyncio
async def test_run_with_fallback_does_not_resample_failed_candidate():
    # 输出校验失败即切换；同候选再次采样会挤占备用候选的预算。
    flaky = SequenceModel({"v": 1}, [])
    second = SequenceModel({"v": 2}, [])
    seen = []

    async def attempt(candidate):
        seen.append(candidate)
        answer = await candidate.generate_json("n", {}, "p")
        if candidate is flaky and answer["v"] == 1 and seen.count(flaky) == 1:
            raise FormattedOutputError("PARSE_FAILED: formatted number absent from source")
        return answer

    assert await FallbackTextModel([flaky, second]).run_with_fallback(attempt) == {"v": 2}
    assert seen == [flaky, second]


@pytest.mark.asyncio
async def test_operation_budget_reaches_healthy_backup_before_the_short_stage_deadline():
    import asyncio
    first_cancelled = asyncio.Event()
    calls = []
    class Hanging:
        async def generate_json(self, *args):
            calls.append("first")
            try: await asyncio.Event().wait()
            finally: first_cancelled.set()
    class Healthy:
        async def generate_json(self, *args): calls.append("second"); return {"ok": True}
    async def attempt(candidate): return await candidate.generate_json("n", {}, "p")
    result = await asyncio.wait_for(FallbackTextModel([Hanging(), Healthy()]).run_with_fallback(attempt, timeout_seconds=.08), .2)
    assert result == {"ok":True} and calls == ["first", "second"] and first_cancelled.is_set()


@pytest.mark.asyncio
async def test_candidate_minimum_rescues_slow_healthy_backup_without_changing_default_slices():
    class SlightlySlowFailure:
        async def generate_json(self, *args):
            await asyncio.sleep(.03)
            raise ResumeTextModelError(reason="MODEL_OR_ENDPOINT")
    class Healthy:
        async def generate_json(self, *args):
            await asyncio.sleep(.13)
            return {"ok":True}
    async def attempt(candidate): return await candidate.generate_json('synthetic',{},'p')
    def chain(): return FallbackTextModel([SlightlySlowFailure(),Healthy(),
        SequenceModel({},[ResumeTextModelError(reason='MODEL_OR_ENDPOINT')])])
    with pytest.raises(ResumeTextModelError):
        await chain().run_with_fallback(attempt,timeout_seconds=.24)
    assert await chain().run_with_fallback(attempt,timeout_seconds=.24,min_candidate_timeout_seconds=.16) == {"ok":True}


@pytest.mark.asyncio
async def test_candidate_minimum_cannot_extend_the_overall_operation_deadline():
    cancelled=[]
    class Hanging:
        async def generate_json(self,*args):
            try: await asyncio.Event().wait()
            finally: cancelled.append(self)
    models=[Hanging(),Hanging(),Hanging()]
    async def attempt(candidate):return await candidate.generate_json('synthetic',{},'p')
    started=asyncio.get_running_loop().time()
    with pytest.raises(ResumeTextModelError) as error:
        await asyncio.wait_for(FallbackTextModel(models).run_with_fallback(
            attempt,timeout_seconds=.09,min_candidate_timeout_seconds=.08),.3)
    assert error.value.reason=='REQUEST_TIMEOUT'
    assert asyncio.get_running_loop().time()-started<.25
    assert cancelled and all(model in models for model in cancelled)


@pytest.mark.asyncio
async def test_external_cancellation_with_candidate_minimum_never_calls_backup():
    started,cancelled=asyncio.Event(),asyncio.Event()
    class Hanging:
        async def generate_json(self,*args):
            started.set()
            try:await asyncio.Event().wait()
            finally:cancelled.set()
    backup=SequenceModel({'ok':True},[])
    async def attempt(candidate):return await candidate.generate_json('synthetic',{},'p')
    pending=asyncio.create_task(FallbackTextModel([Hanging(),backup]).run_with_fallback(
        attempt,timeout_seconds=.2,min_candidate_timeout_seconds=.15))
    await started.wait();pending.cancel()
    with pytest.raises(asyncio.CancelledError):await pending
    assert cancelled.is_set() and backup.calls==0


@pytest.mark.asyncio
async def test_single_candidate_accepts_minimum_but_uses_its_full_operation_budget():
    model=OpenAIResumeTextModel(provider='siliconflow',model='synthetic',api_key='synthetic-key')
    async def attempt(candidate):await asyncio.sleep(.045);return {'ok':True}
    assert await model.run_with_fallback(attempt,timeout_seconds=.09,min_candidate_timeout_seconds=.01)=={'ok':True}


@pytest.mark.asyncio
@pytest.mark.parametrize('minimum',[-1,float('inf'),float('nan'),'30',True])
async def test_invalid_candidate_minimum_is_rejected_before_calling_provider(minimum):
    called=[]
    async def attempt(candidate):called.append(candidate);return {}
    for model in [FallbackTextModel([SequenceModel({},[])]),
                  OpenAIResumeTextModel(provider='siliconflow',model='synthetic',api_key='synthetic-key')]:
        with pytest.raises(ResumeTextModelError) as error:
            await model.run_with_fallback(attempt,timeout_seconds=.1,min_candidate_timeout_seconds=minimum)
        assert error.value.reason=='CONFIG_INVALID'
    assert called==[]


@pytest.mark.asyncio
async def test_run_with_fallback_switches_on_formatted_output_error():
    # 内容校验失败即换下一个候选，不重复生成同一批内容。
    first = SequenceModel({"v": 1}, [])
    second = SequenceModel({"v": 2}, [])
    seen = []

    async def attempt(candidate):
        seen.append(candidate)
        answer = await candidate.generate_json("n", {}, "p")
        if answer["v"] == 1:
            raise FormattedOutputError("PARSE_FAILED: formatted number absent from source")
        return answer

    assert await FallbackTextModel([first, second]).run_with_fallback(attempt) == {"v": 2}
    assert seen == [first, second]


@pytest.mark.asyncio
async def test_run_with_fallback_switches_on_text_model_error():
    first = SequenceModel({}, [ResumeTextModelError(reason="RATE_LIMITED", retryable=True)])
    second = SequenceModel({"ok": True}, [])
    calls = []

    async def attempt(candidate):
        calls.append(candidate)
        return await candidate.generate_json("n", {}, "p")

    assert await FallbackTextModel([first, second]).run_with_fallback(attempt) == {"ok": True}
    assert calls == [first, second]


@pytest.mark.asyncio
async def test_run_with_fallback_raises_last_error_when_all_candidates_fail():
    # 全链尽抛最后一个候选的错误；最后是内容校验失败时保留 FormattedOutputError 类型
    first = SequenceModel({}, [ResumeTextModelError(reason="RATE_LIMITED", retryable=True)])
    last = SequenceModel({}, [])

    async def attempt(candidate):
        await candidate.generate_json("n", {}, "p")
        raise FormattedOutputError("PARSE_FAILED: formatted number absent from source")

    with pytest.raises(FormattedOutputError, match="absent from source"):
        await FallbackTextModel([first, last]).run_with_fallback(attempt)


@pytest.mark.asyncio
async def test_run_with_fallback_does_not_swallow_unrelated_errors():
    # 代码缺陷（如 KeyError）不是「候选不合格」：不得触发切换，原样上抛
    first = SequenceModel({"ok": True}, [])
    second = SequenceModel({"ok": True}, [])

    async def attempt(candidate):
        raise KeyError("bug")

    with pytest.raises(KeyError):
        await FallbackTextModel([first, second]).run_with_fallback(attempt)
    assert (first.calls, second.calls) == (0, 0)


@pytest.mark.asyncio
async def test_run_with_fallback_without_candidates_raises_config_missing():
    async def attempt(candidate):
        return {}

    with pytest.raises(ResumeTextModelError, match="CONFIG_MISSING"):
        await FallbackTextModel([]).run_with_fallback(attempt)


@pytest.mark.asyncio
async def test_single_candidate_run_with_fallback_passes_errors_through():
    # 单候选适配器：attempt 抛什么冒什么，不吞不换（与无链现状一致）
    model = OpenAIResumeTextModel(provider="siliconflow", model="m", api_key="k")

    async def bad(candidate):
        raise FormattedOutputError("PARSE_FAILED: x")

    with pytest.raises(FormattedOutputError):
        await model.run_with_fallback(bad)


@pytest.mark.asyncio
@pytest.mark.parametrize('provider', ['siliconflow', 'openai', 'zai'])
async def test_owned_sdk_client_has_no_hidden_retry_and_is_closed(monkeypatch, provider):
    client = chat_client('{}')
    client.responses = SimpleNamespace(create=AsyncMock(return_value=SimpleNamespace(output_text='{}')))
    client.close = AsyncMock()
    factory = Mock(return_value=client)
    monkeypatch.setattr(text_model, 'AsyncOpenAI', factory)
    model = OpenAIResumeTextModel(provider=provider, model='m', api_key='synthetic-key')
    assert await model.generate_json('n', {}, 'synthetic prompt') == {}
    assert factory.call_args.kwargs['max_retries'] == 0
    assert factory.call_args.kwargs['timeout'] == 90
    client.close.assert_awaited_once()


@pytest.mark.asyncio
async def test_injected_sdk_client_keeps_its_owners_lifetime():
    client = chat_client('{}')
    client.close = AsyncMock()
    model = OpenAIResumeTextModel(provider='siliconflow', model='m', client=client)
    assert await model.generate_json('n', {}, 'p') == {}
    client.close.assert_not_awaited()


@pytest.mark.asyncio
async def test_sdk_timeout_remains_a_distinct_retryable_timeout():
    client = chat_client('{}')
    client.chat.completions.create.side_effect = APITimeoutError(request=httpx.Request('POST', 'https://model.example.test'))
    model = OpenAIResumeTextModel(provider='siliconflow', model='m', client=client)
    with pytest.raises(ResumeTextModelError) as error:
        await model.generate_json('n', {}, 'synthetic prompt')
    assert error.value.reason == 'REQUEST_TIMEOUT'
    assert error.value.retryable is True


@pytest.mark.asyncio
async def test_request_wall_timeout_cancels_call_and_closes_owned_client(monkeypatch):
    cancelled = asyncio.Event()
    async def stalled(**kwargs):
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()
    client = chat_client('{}')
    client.chat.completions.create.side_effect = stalled
    client.close = AsyncMock()
    monkeypatch.setattr(text_model, 'AsyncOpenAI', Mock(return_value=client))
    monkeypatch.setattr(text_model, 'REQUEST_TIMEOUT_SECONDS', .02, raising=False)
    model = OpenAIResumeTextModel(provider='siliconflow', model='m', api_key='synthetic-key')
    with pytest.raises(ResumeTextModelError) as error:
        await asyncio.wait_for(model.generate_json('n', {}, 'p'), .5)
    assert error.value.reason == 'REQUEST_TIMEOUT'
    assert cancelled.is_set()
    client.close.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize('entry', ['generate_json', 'run_with_fallback'])
async def test_stalled_candidate_leaves_budget_for_next_candidate(monkeypatch, entry):
    monkeypatch.setattr(text_model, 'FALLBACK_TIMEOUT_SECONDS', .12, raising=False)
    cancelled = asyncio.Event()
    class Stalled:
        async def generate_json(self, *args):
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()
    second = SequenceModel({'ok': True}, [])
    chain = FallbackTextModel([Stalled(), second])
    async def attempt(candidate):
        return await candidate.generate_json('n', {}, 'p')
    result = (chain.generate_json('n', {}, 'p') if entry == 'generate_json'
              else chain.run_with_fallback(attempt))
    assert await asyncio.wait_for(result, .5) == {'ok': True}
    assert cancelled.is_set()
    assert second.calls == 1


@pytest.mark.asyncio
async def test_all_timed_out_candidates_finish_inside_one_operation_budget(monkeypatch):
    monkeypatch.setattr(text_model, 'FALLBACK_TIMEOUT_SECONDS', .09, raising=False)
    cancelled = []
    class Stalled:
        async def generate_json(self, *args):
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.append(self)
    models = [Stalled(), Stalled(), Stalled()]
    with pytest.raises(ResumeTextModelError) as error:
        await asyncio.wait_for(FallbackTextModel(models).generate_json('n', {}, 'p'), .5)
    assert error.value.reason == 'REQUEST_TIMEOUT'
    assert error.value.retryable is True
    assert cancelled == models


@pytest.mark.asyncio
async def test_fast_failures_leave_their_unused_budget_for_the_last_candidate(monkeypatch):
    monkeypatch.setattr(text_model, 'FALLBACK_TIMEOUT_SECONDS', .15)
    first = SequenceModel({}, [ResumeTextModelError(reason='AUTH_FAILED')])
    second = SequenceModel({}, [ResumeTextModelError(reason='INVALID_OUTPUT')])
    class HealthySlow:
        async def generate_json(self, *args):
            # 超过初始每候选的 50ms 配额，但前两个候选几乎未消耗时间。
            await asyncio.sleep(.08)
            return {'ok':True}
    assert await asyncio.wait_for(FallbackTextModel([first,second,HealthySlow()]).generate_json('n',{},'p'), .5) == {'ok':True}


@pytest.mark.asyncio
async def test_external_cancellation_never_starts_a_fallback_candidate():
    started, cancelled = asyncio.Event(), asyncio.Event()
    class Stalled:
        async def generate_json(self, *args):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()
    second = SequenceModel({'ok': True}, [])
    task = asyncio.create_task(FallbackTextModel([Stalled(), second]).generate_json('n', {}, 'p'))
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert cancelled.is_set() and second.calls == 0
