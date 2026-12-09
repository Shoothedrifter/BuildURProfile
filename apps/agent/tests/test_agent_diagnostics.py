import asyncio
import json
import logging
import subprocess
import sys
from types import SimpleNamespace

import pytest

from buildurprofile_agent.logging_config import AgentFormatter
from buildurprofile_agent.resume_dual import fusion, provider, workflow


@pytest.mark.asyncio
async def test_dual_request_wall_clock_and_stage_budgets(monkeypatch):
    assert (provider.REQUEST_TIMEOUT_SECONDS, workflow.EXTRACTION_TIMEOUT_SECONDS,
            fusion.JUDGE_TIMEOUT_SECONDS) == (60.0, 135.0, 75.0)

    async def slow_request(**kwargs):
        await asyncio.Event().wait()

    model = provider.SiliconFlowResumeModel(
        SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=slow_request))), "task-1")
    monkeypatch.setattr(provider, "REQUEST_TIMEOUT_SECONDS", 0.01)
    with pytest.raises(provider.ModelFailure, match="^REQUEST_TIMEOUT$") as caught:
        await model.request("vision", "instruction", {})
    assert caught.value.retryable


@pytest.mark.parametrize("configured, expected", [(None, ["library_error"]), ("INFO", ["agent_ready", "library_error"])])
def test_container_logging_levels_and_privacy(configured, expected):
    script = """
import logging, os
from buildurprofile_agent import server
from buildurprofile_agent.logging_config import event

if configured is None:
    os.environ.pop("LOG_LEVEL", None)
else:
    os.environ["LOG_LEVEL"] = configured

def run(_app, **kwargs):
    assert kwargs["access_log"] is False
    event(logging.getLogger("agent"), logging.INFO, "agent_ready")
    logging.getLogger("uvicorn.access").info("GET /healthz 200")
    try:
        raise RuntimeError("PRIVATE_PAYLOAD")
    except RuntimeError:
        logging.getLogger("third_party").exception("PRIVATE_REQUEST")
server.uvicorn.run = run
server.main()
"""
    result = subprocess.run([sys.executable, "-c", f"configured = {configured!r}\n" + script],
                            capture_output=True, text=True, check=True)
    assert "PRIVATE_" not in result.stderr
    assert "/healthz" not in result.stderr
    assert not result.stdout
    assert [json.loads(line)["event"] for line in result.stderr.splitlines()] == expected


def test_formatter_discards_fields_outside_diagnostic_contract():
    record = logging.LogRecord("provider", logging.ERROR, __file__, 1, "PRIVATE_RESPONSE", (), None)
    record.agent_event = "resume_branch_degraded"
    record.agent_fields = {"pages": [1, 2], "causes": ["REQUEST_TIMEOUT"], "response": "PRIVATE_DATA"}
    formatted = AgentFormatter().format(record)
    assert "PRIVATE_" not in formatted
    assert json.loads(formatted)["causes"] == ["REQUEST_TIMEOUT"]
