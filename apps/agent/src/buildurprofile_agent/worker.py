"""Leased task consumer; Node remains the owner of task and asset state."""

from __future__ import annotations

import asyncio
import logging
import random
import socket
import uuid
from contextlib import suppress
from typing import Any

from .logging_config import event
from .graph import SUPPORTED_WORKFLOWS, build_generation_graph, task_input
from .graphs.resume_parse import ResumeParseFailure, build_resume_parse_graph, resume_parse_failure
from .resume_dual.workflow import build_dual_resume_graph
from .providers.base import ImageProviderError
from .providers.text_model import build_text_model
from .skills.registry import SkillRegistry, default_registry
from .transport.node_api import (
    AgentTask, CancelRequested, DUAL_RESUME_WORKFLOW, LeaseLost, NodeAgentClient, RESUME_WORKFLOWS, ResumeParseTask,
)

log = logging.getLogger(__name__)


def failure_code(error: Exception) -> tuple[str, bool]:
    if isinstance(error, ImageProviderError):
        return error.code, error.retryable
    if isinstance(error, PermissionError):
        return "STYLE_UNAVAILABLE", False
    if isinstance(error, ValueError):
        return ("SKILL_VERSION_MISMATCH" if "SKILL_VERSION_MISMATCH" in str(error)
                else "INVALID_BRIEF"), False
    return "UNKNOWN", False


async def process_task(task: AgentTask, client: NodeAgentClient, provider: Any,
                       registry: SkillRegistry, checkpointer: Any, worker_id: str = "agent_test",
                       *, pixel_provider: Any = None, pixel_vision: Any = None,
                       pixel_detailed_vision: Any = None, pixel_layered_hair_vision: Any = None, pixel_clothing_vision: Any = None) -> None:
    processing: asyncio.Task | None = None
    reason: list[Exception] = []

    async def renew() -> None:
        while True:
            await asyncio.sleep(15)
            try:
                await client.check_cancel(task)
            except (CancelRequested, LeaseLost) as error:
                reason.append(error)
                if processing:
                    processing.cancel()
                return
            except Exception:
                event(log, logging.ERROR, "task_heartbeat_failed", task_id=task.id,
                      workflow=task.workflow_version, code="WEB_UNAVAILABLE")
                # An unavailable Node API must not leave a long-running provider
                # request without a valid lease. The queue will retry after expiry.
                reason.append(LeaseLost("Task heartbeat failed"))
                if processing:
                    processing.cancel()
                return

    heart: asyncio.Task | None = None
    try:
        if task.workflow_version not in SUPPORTED_WORKFLOWS:
            raise ValueError("SKILL_VERSION_MISMATCH")
        graph = build_generation_graph(task, client, provider, registry, checkpointer=checkpointer,
                                       pixel_provider=pixel_provider, pixel_vision=pixel_vision,
                                       pixel_detailed_vision=pixel_detailed_vision,
                                       pixel_layered_hair_vision=pixel_layered_hair_vision,
                                       pixel_clothing_vision=pixel_clothing_vision)
        processing = asyncio.create_task(graph.ainvoke(task_input(task), config={"configurable": {
            "thread_id": f"{task.id}:{task.lease_token}"}}))
        heart = asyncio.create_task(renew())
        result = await processing
        if not result.get("qa") or not result.get("config"):
            raise ValueError("INVALID_BRIEF")
        await client.check_cancel(task)
        if not await client.complete(task, result["config"]):
            raise LeaseLost("Task completed after lease expiry")
        event(log, logging.INFO, "generation_completed", task_id=task.id, workflow=task.workflow_version)
    except asyncio.CancelledError:
        if reason and isinstance(reason[0], CancelRequested):
            with suppress(LeaseLost):
                await client.ack_cancel(task)
            event(log, logging.INFO, "generation_cancelled", task_id=task.id, workflow=task.workflow_version)
        elif reason:
            event(log, logging.WARNING, "generation_lease_lost", task_id=task.id, workflow=task.workflow_version)
        else:
            raise
    except CancelRequested:
        with suppress(LeaseLost):
            await client.ack_cancel(task)
        event(log, logging.INFO, "generation_cancelled", task_id=task.id, workflow=task.workflow_version)
    except LeaseLost:
        event(log, logging.WARNING, "generation_lease_lost", task_id=task.id, workflow=task.workflow_version)
    except Exception as error:
        code, retryable = failure_code(error)
        event(log, logging.ERROR, "generation_failed", task_id=task.id, workflow=task.workflow_version,
              code=code, retryable=retryable, exception_type=type(error).__name__)
        with suppress(LeaseLost):
            await client.fail(task, code, retryable=retryable)
    finally:
        if heart:
            heart.cancel()
            with suppress(asyncio.CancelledError):
                await heart


async def process_resume_task(task: ResumeParseTask, client: NodeAgentClient, model: Any,
                              registry: SkillRegistry, checkpointer: Any,
                              worker_id: str = "agent_test") -> None:
    processing: asyncio.Task | None = None
    reason: list[Exception] = []
    heart: asyncio.Task | None = None

    run = None
    dual = task.workflow_version == DUAL_RESUME_WORKFLOW

    async def renew() -> None:
        while True:
            await asyncio.sleep(15)
            try:
                status = await client.heartbeat_resume(task)
                if status.get("cancelRequested"):
                    raise CancelRequested("Resume parsing was cancelled")
            except Exception as error:
                if not isinstance(error, (CancelRequested, LeaseLost)):
                    event(log, logging.ERROR, "task_heartbeat_failed", task_id=task.id,
                          workflow=task.workflow_version, code="WEB_UNAVAILABLE")
                reason.append(error if isinstance(error, (CancelRequested, LeaseLost))
                              else LeaseLost("Resume heartbeat failed"))
                if processing:
                    processing.cancel()
                return

    try:
        if task.workflow_version not in RESUME_WORKFLOWS:
            raise ValueError("SKILL_VERSION_MISMATCH")
        build = build_dual_resume_graph if dual else build_resume_parse_graph
        run = build(task, client, model, registry, checkpointer=checkpointer)
        state = {"task_id": task.id, "file_id": task.file_id, "resume_id": task.resume_id,
                 "workflow_version": task.workflow_version, "stage": "queued"}
        processing = asyncio.create_task(run.graph.ainvoke(state, config={"configurable": {
            "thread_id": f"resume:{task.id}:{uuid.uuid4()}"}}))
        heart = asyncio.create_task(renew())
        await processing
        status = await client.heartbeat_resume(task)
        if status.get("cancelRequested"):
            raise CancelRequested("Resume parsing was cancelled")
        metadata = {"warnings": run.warnings} if dual else {}
        if not await client.complete_resume(task, run.source.model_dump(exclude_none=dual),
                                            run.draft.model_dump(exclude_none=True), **metadata):
            raise LeaseLost("Resume completion lost its lease")
        event(log, logging.INFO, "resume_completed", task_id=task.id, workflow=task.workflow_version)
    except asyncio.CancelledError:
        if reason and isinstance(reason[0], CancelRequested):
            with suppress(LeaseLost):
                await client.ack_cancel_resume(task)
            event(log, logging.INFO, "resume_cancelled", task_id=task.id, workflow=task.workflow_version)
        elif reason:
            event(log, logging.WARNING, "resume_lease_lost", task_id=task.id, workflow=task.workflow_version)
        else:
            raise
    except CancelRequested:
        with suppress(LeaseLost):
            await client.ack_cancel_resume(task)
        event(log, logging.INFO, "resume_cancelled", task_id=task.id, workflow=task.workflow_version)
    except LeaseLost:
        event(log, logging.WARNING, "resume_lease_lost", task_id=task.id, workflow=task.workflow_version)
    except Exception as error:
        failure = error if isinstance(error, ResumeParseFailure) else resume_parse_failure(error)
        event(log, logging.ERROR, "resume_failed", task_id=task.id, workflow=task.workflow_version,
              code=failure.code, reason=failure.reason, retryable=failure.retryable)
        with suppress(LeaseLost):
            await client.fail_resume(task, failure.code, retryable=failure.retryable)
    finally:
        if heart:
            heart.cancel()
            with suppress(asyncio.CancelledError):
                await heart
        if dual and run is not None:
            with suppress(Exception):
                await run.close()



async def worker_heartbeat(client: NodeAgentClient, worker_id: str) -> None:
    unavailable = False
    while True:
        try:
            await client.touch_worker(worker_id)
        except Exception:
            if not unavailable:
                event(log, logging.ERROR, "worker_heartbeat_unavailable", worker_id=worker_id,
                      code="WEB_UNAVAILABLE")
            unavailable = True
        else:
            if unavailable:
                event(log, logging.INFO, "worker_heartbeat_recovered", worker_id=worker_id)
            unavailable = False
        await asyncio.sleep(15)


async def consume_tasks(client, worker_id, lease, process, poll_seconds):
    heartbeat = asyncio.create_task(worker_heartbeat(client, worker_id))
    loop = asyncio.get_running_loop()
    retry_seconds = 1.0
    unavailable = False
    try:
        while True:
            started = loop.time()
            task = None
            try:
                task = await lease()
                if unavailable:
                    event(log, logging.INFO, "worker_queue_recovered", worker_id=worker_id)
                    unavailable = False
                if task:
                    await process(task)
                retry_seconds = 1.0
                if not task:
                    # Legacy Web replies immediately to an empty lease request.
                    await asyncio.sleep(max(0, poll_seconds - (loop.time() - started)))
            except Exception as error:
                if task is not None:
                    event(log, logging.ERROR, "worker_task_dispatch_failed", worker_id=worker_id,
                          task_id=task.id, workflow=task.workflow_version, code="TASK_DISPATCH_FAILED",
                          exception_type=type(error).__name__)
                elif not unavailable:
                    event(log, logging.ERROR, "worker_queue_unavailable", worker_id=worker_id,
                          code="WEB_UNAVAILABLE")
                    unavailable = True
                await asyncio.sleep(retry_seconds * random.uniform(0.8, 1.2))
                retry_seconds = min(retry_seconds * 2, 15.0)
    finally:
        heartbeat.cancel()
        with suppress(asyncio.CancelledError):
            await heartbeat


async def worker_loop(client: NodeAgentClient, provider: Any, checkpointer: Any,
                      *, registry: SkillRegistry | None = None,
                      worker_id: str | None = None, poll_seconds: float = 2.0, wait_ms: int = 20_000, pixel_provider: Any = None,
                      pixel_vision: Any = None, pixel_detailed_vision: Any = None,
                      pixel_layered_hair_vision: Any = None, pixel_clothing_vision: Any = None) -> None:
    registry = registry or default_registry()
    worker_id = worker_id or f"agent_{socket.gethostname().split('.')[0]}_{uuid.uuid4().hex[:8]}"
    if len(worker_id) > 100 or not all(c.isalnum() or c in "_-" for c in worker_id):
        raise ValueError("Invalid AGENT_WORKER_ID")
    async def lease():
        return await client.lease(worker_id, wait_ms=wait_ms,
            supports_pixel_layer_avatar=pixel_vision is not None,
            supports_pixel_detailed_avatar=pixel_detailed_vision is not None,
            supports_pixel_layered_hair_avatar=pixel_layered_hair_vision is not None,
            supports_pixel_clothing_avatar=pixel_clothing_vision is not None)

    async def process(task):
        await process_task(task, client, provider, registry, checkpointer, worker_id,
                           pixel_provider=pixel_provider, pixel_vision=pixel_vision,
                           pixel_detailed_vision=pixel_detailed_vision,
                           pixel_layered_hair_vision=pixel_layered_hair_vision,
                           pixel_clothing_vision=pixel_clothing_vision)

    await consume_tasks(client, worker_id, lease, process, poll_seconds)


async def resume_worker_loop(client: NodeAgentClient, checkpointer: Any,
                             *, registry: SkillRegistry | None = None,
                             worker_id: str | None = None, poll_seconds: float = 2.0, wait_ms: int = 20_000,
                             text_model: Any = None) -> None:
    registry = registry or default_registry()
    text_model = text_model or build_text_model()
    worker_id = worker_id or f"resume_{socket.gethostname().split('.')[0]}_{uuid.uuid4().hex[:8]}"
    if len(worker_id) > 100 or not all(c.isalnum() or c in "_-" for c in worker_id):
        raise ValueError("Invalid AGENT_WORKER_ID")
    async def lease():
        return await client.lease_resume(worker_id, wait_ms=wait_ms)

    async def process(task):
        await process_resume_task(task, client, text_model, registry, checkpointer, worker_id)

    await consume_tasks(client, worker_id, lease, process, poll_seconds)
