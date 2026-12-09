import asyncio

import pytest

from buildurprofile_agent.providers.text_model import FormattedOutputError
from buildurprofile_agent.resume_dual import formatting, workflow
from buildurprofile_agent.resume_dual.extract import Branch, Entry
from buildurprofile_agent.skills.registry import default_registry
from buildurprofile_agent.transport.node_api import ResumeParseTask


def anchor(index, length=20, kind="projects"):
    return {"anchorId": f"a{index}", "kind": kind, "text": "x" * length, "title": "", "needsReview": False}


def test_format_batches_obey_both_limits_and_send_long_entries_alone():
    assert [len(batch) for batch in formatting.formatting_batches([anchor(i) for i in range(16)])] == [4] * 4
    anchors = [anchor(i, length) for i, length in enumerate([3000, 3000, 1, 6001, 4000, 2001])]
    assert [[len(item["text"]) for item in batch] for batch in formatting.formatting_batches(anchors)] == [
        [3000, 3000], [1], [6001], [4000], [2001],
    ]


@pytest.mark.asyncio
async def test_eight_parallel_batches_and_independent_failure(monkeypatch, caplog):
    eight_started = asyncio.Event()
    release_first = asyncio.Event()
    release_all = asyncio.Event()
    ninth_started = asyncio.Event()
    active = set()
    started = []
    peak = 0

    async def controlled(batch, _model, **kwargs):
        nonlocal peak
        id = batch[0]["anchorId"]
        started.append(id)
        active.add(id)
        peak = max(peak, len(active))
        if len(started) == 8:
            eight_started.set()
        if len(started) == 9:
            ninth_started.set()
        try:
            if id == "a0":
                await release_first.wait()
                raise FormattedOutputError("PRIVATE_MODEL_PAYLOAD")
            await release_all.wait()
            return [{"anchorId": item["anchorId"]} for item in batch]
        finally:
            active.remove(id)

    monkeypatch.setattr(formatting, "format_source_entries", controlled)
    completed = {}
    task = asyncio.create_task(formatting.optimize_resume_entries(
        [anchor(i) for i in range(36)], object(), completed=completed, task_id="task"))
    try:
        await asyncio.wait_for(eight_started.wait(), 2)
        assert len(started) == peak == 8
        release_first.set()
        await asyncio.wait_for(ninth_started.wait(), 2)
        assert peak == 8
        release_all.set()
        await task
    finally:
        if not task.done():
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
    assert set(completed) == {f"a{i}" for i in range(4, 36)}
    assert "resume_format_batch_degraded" in caplog.text
    assert "PRIVATE_MODEL_PAYLOAD" not in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [False, True])
async def test_stage_timeout_preserves_finished_batch_and_cancellation_stops_the_graph(monkeypatch, cancel):
    task = ResumeParseTask("task", "lease", "resume-parse-v8", "r1", "f1", 1,
                           "2026-01-01T00:00:00Z", "2026-01-31T00:00:00Z")
    waiting = asyncio.Event()
    request_stopped = asyncio.Event()

    class Client:
        async def resume_source(self, task):
            return b"%PDF-test"

        async def heartbeat_resume(self, task, **kwargs):
            return {}

    async def native(_pdf, _pages, _model, branch, **kwargs):
        entries = [
            Entry("projects", f"Original {i}", "", [
                dict(blockId=f"b{i}", page=1, readingOrder=i, sourceType="pdf",
                     bbox=[0, i, 10, i + 1], fontSize=12, bold=False, text=f"Source {i}")
            ]) for i in range(5)
        ]
        branch.extend(Branch(entries, {1: "parsed"}))

    async def visual(_pdf, _pages, _model, branch, **kwargs):
        branch.states[1] = "empty"

    async def format_group(batch, _model, **kwargs):
        if batch[0]["anchorId"] == "a4":
            waiting.set()
            try:
                await asyncio.Event().wait()
            finally:
                request_stopped.set()
        return [dict(anchorId=item["anchorId"], kind=item["kind"], title="Improved",
                     details="Improved copy", confidence=.98) for item in batch]

    monkeypatch.setattr(workflow, "text_branch", native)
    monkeypatch.setattr(workflow, "visual_branch", visual)
    monkeypatch.setattr(formatting, "format_source_entries", format_group)
    registry = default_registry()
    original_run = registry.run

    async def run_with_test_deadline(*args, **kwargs):
        if cancel:
            return await original_run(*args, **kwargs)
        async with asyncio.timeout(.05):
            return await original_run(*args, **kwargs)

    monkeypatch.setattr(registry, "run", run_with_test_deadline)
    run = workflow.build_dual_resume_graph(task, Client(), object(), registry, model=object())
    operation = asyncio.create_task(run.graph.ainvoke(
        {"task_id": task.id, "file_id": task.file_id, "resume_id": task.resume_id,
         "workflow_version": task.workflow_version, "stage": "queued"}))
    if cancel:
        await asyncio.wait_for(waiting.wait(), 2)
        operation.cancel()
        with pytest.raises(asyncio.CancelledError):
            await operation
        assert run.draft is None
    else:
        await operation
        projects = run.draft.sections[5].items
        assert [item.title for item in projects] == ["Improved"] * 4 + ["Original 4"]
        assert projects[4].details == projects[4].sourceText == "Source 4"
        assert projects[4].sourceBlockIds == ["b4"]
        assert projects[4].needsReview and projects[4].segmentationConfidence == 1
    assert request_stopped.is_set()
