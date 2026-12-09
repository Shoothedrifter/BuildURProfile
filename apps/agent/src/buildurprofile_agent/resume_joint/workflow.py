"""Run preparation, one planned inference pass and validation with metadata-only state."""

import asyncio
import logging
from time import monotonic
from types import SimpleNamespace
from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import ValidationError

from ..logging_config import event
from ..resume_dual.errors import ResumeParseFailure
from ..resume_dual.pdf_text import extract_text
from ..resume_dual.provider import ModelFailure
from ..resume_dual.render import render_pages
from ..resume_dual.materialize import materialize
from ..transport.node_api import CancelRequested, LeaseLost, RESUME_MAX_PAGES, RESUME_PARSE_WORKFLOW
from .output import merge_batches, validate_result
from .provider import JointResumeModel

log = logging.getLogger(__name__)


class ResumeState(TypedDict):
    task_id: str
    resume_id: str
    file_id: str
    workflow_version: str
    stage: str


def split_source_blocks(pages):
    return {
        page: [
            {**block, "blockId": f'{block["blockId"]}_{offset}' if offset else block["blockId"],
             "text": block["text"][offset:offset + 12000]}
            for block in blocks for offset in range(0, len(block["text"]), 12000)
        ]
        for page, blocks in pages.items()
    }


async def prepare(pdf, pages):
    async def native_text():
        try:
            return await asyncio.to_thread(extract_text, pdf, len(pages))
        except Exception:
            return {}

    async with asyncio.timeout(60):
        async with asyncio.TaskGroup() as group:
            pictures = group.create_task(render_pages(pdf, pages))
            text = group.create_task(native_text())
    images = pictures.result()
    if set(images) != set(pages):
        raise ModelFailure("PDF_RENDER_FAILED")
    return split_source_blocks(text.result()), images


def build_joint_resume_graph(task, client, *, checkpointer=None, model=None):
    run = SimpleNamespace(source=None, draft=None, warnings=None)
    private = {}
    pages = tuple(range(1, task.page_count + 1))

    async def check_source(state):
        if (state["task_id"], state["resume_id"], state["file_id"], state["workflow_version"]) != (
            task.id, task.resume_id, task.file_id, RESUME_PARSE_WORKFLOW
        ):
            raise ModelFailure("INVALID_TASK")
        if not 1 <= task.page_count <= RESUME_MAX_PAGES:
            raise ResumeParseFailure("PDF_PAGE_LIMIT", reason="PDF_PAGE_LIMIT")
        pdf = await client.resume_source(task)
        if not pdf.startswith(b"%PDF-") or len(pdf) > 10_000_000:
            raise ModelFailure("INVALID_PDF")
        private["pdf"] = pdf

    async def prepare_pages(_):
        private["blocks"], private["images"] = await prepare(private.pop("pdf"), pages)

    async def infer(_):
        selected = model or JointResumeModel.connect()
        blocks = private["blocks"]
        requests = []

        async def call(batch):
            raw = await selected.request(batch)
            return validate_result(raw, batch.pages, blocks, task_id=task.id)

        try:
            batches = selected.plan(pages, blocks, private.pop("images"))
            verified = []
            for offset in range(0, len(batches), 2):
                requests = [asyncio.create_task(call(batch)) for batch in batches[offset:offset + 2]]
                verified.extend(await asyncio.gather(*requests))
            private["entries"] = merge_batches(verified)
        finally:
            for request in requests:
                if not request.done():
                    request.cancel()
            if requests:
                await asyncio.gather(*requests, return_exceptions=True)
            if model is None:
                await selected.close()

    async def verify(_):
        entries = private.pop("entries")
        if not any(entry.kind != "basicInfo" or entry.fields for entry in entries):
            raise ResumeParseFailure("PDF_NO_TEXT", reason="NO_USABLE_CONTENT")
        formatted = [
            {"anchorId": f"a{index}", "title": entry.title, "details": entry.summary, "confidence": 1}
            for index, entry in enumerate(entries)
        ]
        run.source, run.draft = materialize(task, entries, formatted)
        blocks = private.pop("blocks")
        run.warnings = {
            "visionUnavailablePages": [],
            "textUnavailablePages": [page for page in pages if page not in blocks],
            "uncoveredPages": [],
        }

    def node(stage, progress, handler):
        async def execute(state):
            started = monotonic()
            try:
                status = await client.heartbeat_resume(task, stage=stage, progress=progress)
                if status.get("cancelRequested"):
                    raise CancelRequested("RESUME_CANCELLED")
                await handler(state)
            except (CancelRequested, LeaseLost, ResumeParseFailure):
                raise
            except Exception as error:
                reason = str(error) if isinstance(error, ModelFailure) else "PARSER_ERROR"
                if isinstance(error, ValidationError):
                    reason = "INVALID_OUTPUT"
                if isinstance(error, TimeoutError):
                    reason = "REQUEST_TIMEOUT"
                code = {"REQUEST_TIMEOUT": "PARSE_TIMEOUT",
                        "REQUEST_TOO_LARGE": "PARSE_REQUEST_TOO_LARGE",
                        "HTTP_413": "PARSE_REQUEST_TOO_LARGE"}.get(reason, "PARSE_FAILED")
                raise ResumeParseFailure(code, reason=reason) from None
            event(log, logging.INFO, "resume_stage_complete", task_id=task.id, stage=stage,
                  elapsed_ms=int((monotonic() - started) * 1000))
            return {"stage": stage}
        return execute

    graph = StateGraph(ResumeState)
    stages = (("validate_source", 0, check_source), ("prepare_pages", 10, prepare_pages),
              ("parse_resume", 35, infer), ("verify_evidence", 90, verify))
    previous = START
    for stage, progress, handler in stages:
        graph.add_node(stage, node(stage, progress, handler))
        graph.add_edge(previous, stage)
        previous = stage
    graph.add_edge(previous, END)
    run.graph = graph.compile(checkpointer=checkpointer)
    return run
