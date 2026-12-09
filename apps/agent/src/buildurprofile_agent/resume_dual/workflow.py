"""Dual extraction and fusion graph. Checkpoints contain only task metadata."""

import asyncio
import logging
from collections import defaultdict
from hashlib import sha256
from time import monotonic
from types import SimpleNamespace
from typing import TypedDict

from langgraph.graph import END, START, StateGraph

from buildurprofile_agent.contracts import (
    RESUME_MODULE_MAPPING, ResumeDraftV1, ResumeSourceV4, validate_resume_draft,
)
from buildurprofile_agent.logging_config import event
from buildurprofile_agent.skills.presentation_highlights import extract_presentation_highlights
from buildurprofile_agent.transport.node_api import CancelRequested, DUAL_RESUME_WORKFLOW, LeaseLost
from buildurprofile_agent.providers.text_model import ResumeTextModelError

from .extract import Branch, FACT_LABELS, text_branch, visual_branch
from .formatting import source_formatting
from .fusion import fuse
from .provider import SiliconFlowResumeModel, ModelFailure
from .render import render_pages

class ResumeState(TypedDict):
    task_id: str
    resume_id: str
    file_id: str
    workflow_version: str
    stage: str


log = logging.getLogger(__name__)

EXTRACTION_TIMEOUT_SECONDS = 135.0

NODES = ("validate_source", "extract_dual", "fuse_fields", "format_items", "verify_evidence")


def materialize(task, entries, formatted):
    """Give visual quotes their own IDs and keep real PDF geometry on native evidence."""
    output_by_id = {item["anchorId"]: item for item in formatted}
    source_blocks = {}
    section_items = defaultdict(list)
    for index, entry in enumerate(entries):
        if len(section_items[entry.kind]) >= 100:
            raise ValueError("SECTION_LIMIT")
        refs = []
        for block in entry.evidence:
            page = block["page"]
            id = block.get("blockId")
            if id is None:
                digest = sha256(block["text"].encode()).hexdigest()[:24]
                id = f"p{page}_vision_{digest}"
            if id not in source_blocks:
                source_blocks[id] = {**block, "blockId": id}
            refs.append(id)
        refs = list(dict.fromkeys(refs))
        item = output_by_id[f"a{index}"]
        order = len(section_items[entry.kind])
        source_text = entry.text if len(entry.text) <= 12000 else None
        display = dict(
            itemId=f"{entry.kind}-{order}", order=order, title=item["title"], details=item["details"],
            sourceText=source_text, facts=[dict(key=key, label=FACT_LABELS[key], value=value, included=False)
                                          for key, value in entry.fields.items()],
            sourceBlockIds=refs, confidence=min(item["confidence"], .7 if entry.review else 1),
            segmentationConfidence=.7 if entry.review else 1,
            needsReview=entry.review or item["confidence"] < .8 or source_text is None,
            included=False, origin="agent",
        )
        if entry.kind in {"awards", "campusExperience"}:
            # Adjacent textual blocks can share a highlight. A visual quote is evaluated
            # on its own because it has no authentic bounding box.
            native = [SimpleNamespace(**source_blocks[id]) for id in refs if source_blocks[id]["sourceType"] == "pdf"]
            extracted = extract_presentation_highlights(entry.kind, native)
            for id in refs:
                if source_blocks[id]["sourceType"] == "vision":
                    extracted.extend(extract_presentation_highlights(entry.kind, [SimpleNamespace(**source_blocks[id])]))
            display["presentationHighlights"] = list({value["id"]: value for value in extracted}.values())[:30]
        section_items[entry.kind].append(display)

    blocks = sorted(source_blocks.values(), key=lambda block: (block["page"], block.get("readingOrder", 10000)))
    page_orders = defaultdict(int)
    for block in blocks:
        block["readingOrder"] = page_orders[block["page"]]
        page_orders[block["page"]] += 1
    source = ResumeSourceV4.model_validate(dict(version="resume-source-v4", extractionVersion="pdf-layout-v4",
        fileId=task.file_id, pageCount=task.page_count, uploadedAt=task.uploaded_at, expiresAt=task.expires_at,
        blocks=blocks))
    draft = ResumeDraftV1.model_validate(dict(version="resume-draft-v1", resumeId=task.resume_id, fileId=task.file_id,
        revision=1, sections=[dict(id=kind, kind=kind, mappedDesignModule=module, order=order,
                                  visible=False, items=section_items[kind])
                             for order, (kind, module) in enumerate(RESUME_MODULE_MAPPING.items())]))
    return source, validate_resume_draft(draft, source)


def build_dual_resume_graph(task, client, text_model, registry, *, checkpointer=None, model=None):
    run = SimpleNamespace(source=None, draft=None, warnings=None, graph=None)
    private = {}
    text, vision = Branch(), Branch()

    async def close():
        chosen = private.pop("model", None)
        if chosen is not None and model is None:
            await chosen.client.close()

    run.close = close

    async def progress(stage, percent):
        status = await client.heartbeat_resume(task, stage=stage, progress=percent)
        if status.get("cancelRequested"):
            raise CancelRequested("RESUME_CANCELLED")
        return {"stage": stage}

    async def validate(state):
        if (state["task_id"], state["resume_id"], state["file_id"], state["workflow_version"]) != (
                task.id, task.resume_id, task.file_id, DUAL_RESUME_WORKFLOW):
            raise ValueError("INVALID_TASK")
        result = await progress("validate_source", 0)
        pdf = await client.resume_source(task)
        if not pdf.startswith(b"%PDF-") or len(pdf) > 10_000_000:
            raise ValueError("INVALID_PDF")
        private["pdf"] = pdf
        return result

    async def extract(_):
        result = await progress("extract_dual", 10)
        chosen = model or SiliconFlowResumeModel.connect(task.id)
        private["model"] = chosen

        pages = range(1, task.page_count + 1)

        async def safe_branch(operation, branch):
            try:
                await operation
            except ModelFailure as error:
                branch.mark_unreadable(set(pages) - branch.states.keys(), str(error))
            except (OSError, ValueError):
                branch.mark_unreadable(set(pages) - branch.states.keys(), "BRANCH_UNAVAILABLE")

        missing_cause = "BRANCH_UNAVAILABLE"
        try:
            async with asyncio.timeout(EXTRACTION_TIMEOUT_SECONDS):
                async with asyncio.TaskGroup() as tasks:
                    pdf = private["pdf"]
                    tasks.create_task(safe_branch(text_branch(pdf, task.page_count, chosen, text, task_id=task.id), text))
                    tasks.create_task(safe_branch(visual_branch(pdf, task.page_count, chosen, vision, task_id=task.id), vision))
        except TimeoutError:
            missing_cause = "STAGE_TIMEOUT"
        for branch, result_set in (("pdf_text", text), ("vision", vision)):
            result_set.mark_unreadable(set(pages) - result_set.states.keys(), missing_cause)
            unreadable = [page for page in pages if result_set.states.get(page) == "unreadable"]
            if unreadable:
                causes = sorted({code for page in unreadable
                                 for code in result_set.failures.get(page, {"UNREADABLE_PAGE"})})
                event(log, logging.ERROR, "resume_branch_degraded", task_id=task.id,
                      workflow=task.workflow_version, stage="extract_dual", branch=branch,
                      code="BRANCH_INCOMPLETE", pages=unreadable, causes=causes)
        ok = {"parsed", "empty"}
        run.warnings = {
            "visionUnavailablePages": [p for p in pages if vision.states.get(p) not in ok],
            "textUnavailablePages": [p for p in pages if text.states.get(p) not in ok],
            "uncoveredPages": [p for p in pages if "parsed" not in (vision.states.get(p), text.states.get(p))
                               and (vision.states.get(p), text.states.get(p)) != ("empty", "empty")],
        }
        if run.warnings["uncoveredPages"]:
            event(log, logging.ERROR, "resume_pages_uncovered", task_id=task.id,
                  workflow=task.workflow_version, stage="extract_dual", code="UNCOVERED_PAGES",
                  pages=run.warnings["uncoveredPages"])
        return result

    async def merge(_):
        result = await progress("fuse_fields", 48)
        chosen = private["model"]
        pdf = private.pop("pdf")
        try:
            entries = await fuse(text, vision, chosen, lambda pages: render_pages(pdf, pages), task_id=task.id)
        finally:
            await close()
        if not entries or not any(entry.kind != "basicInfo" or entry.fields for entry in entries):
            event(log, logging.ERROR, "resume_fusion_failed", task_id=task.id,
                  workflow=task.workflow_version, stage="fuse_fields", code="NO_USABLE_CONTENT")
            raise ValueError("NO_USABLE_CONTENT")
        private["entries"] = entries
        return result

    async def format_entries(_):
        result = await progress("format_items", 60)
        entries = private["entries"]
        anchors = [dict(anchorId=f"a{index}", kind=entry.kind, page=min(entry.pages),
                        title=entry.title, text=entry.text[:12000], confidence=.7 if entry.review else 1,
                        needsReview=entry.review) for index, entry in enumerate(entries)]
        formatted = source_formatting(anchors)
        completed = {}
        try:
            await registry.run(
                "resume.format.v5", {"anchors": anchors, "completed": completed, "task_id": task.id},
                grants={"text_model": text_model}, expected_version="5.0.0")
        except TimeoutError:
            event(log, logging.ERROR, "resume_format_stage_degraded", task_id=task.id,
                  workflow=task.workflow_version, stage="format_items", code="STAGE_TIMEOUT",
                  item_count=sum(anchor["kind"] != "basicInfo" and anchor["anchorId"] not in completed
                                 for anchor in anchors))
        formatted.update(completed)
        private["formatted"] = [formatted[anchor["anchorId"]] for anchor in anchors]
        for anchor, entry in zip(anchors, entries):
            entry.review |= anchor["needsReview"]
        return result

    async def verify(_):
        result = await progress("verify_evidence", 90)
        run.source, run.draft = materialize(task, private.pop("entries"), private.pop("formatted"))
        return result

    def safe(node, handler):
        async def invoke(state):
            started = monotonic()
            try:
                status = await handler(state)
                event(log, logging.INFO, "resume_stage_complete", task_id=task.id,
                      workflow=task.workflow_version, stage=status["stage"],
                      elapsed_ms=int((monotonic() - started) * 1000))
                return status
            except (asyncio.CancelledError, CancelRequested):
                raise
            except Exception as error:
                if isinstance(error, LeaseLost):
                    failure = LeaseLost("LEASE_LOST")
                elif isinstance(error, ResumeTextModelError):
                    failure = ResumeTextModelError(reason=error.reason, retryable=error.retryable)
                elif isinstance(error, TimeoutError):
                    failure = TimeoutError("PARSE_TIMEOUT")
                elif isinstance(error, ModelFailure) and str(error) == "CONFIG_MISSING":
                    failure = ResumeTextModelError(reason="CONFIG_MISSING")
                else:
                    failure = ValueError("PARSE_FAILED")
                if not isinstance(error, LeaseLost) and str(error) != "NO_USABLE_CONTENT":
                    event(log, logging.ERROR, "resume_stage_failed", task_id=task.id,
                          workflow=task.workflow_version, stage=node,
                          code=failure.reason if isinstance(failure, ResumeTextModelError) else str(failure),
                          exception_type=type(error).__name__)
            raise failure from None
        return invoke

    graph = StateGraph(ResumeState)
    for name, handler in zip(NODES, (validate, extract, merge, format_entries, verify)):
        graph.add_node(name, safe(name, handler))
    graph.add_edge(START, NODES[0])
    for name, following in zip(NODES, NODES[1:]):
        graph.add_edge(name, following)
    graph.add_edge(NODES[-1], END)
    run.graph = graph.compile(checkpointer=checkpointer)
    return run
