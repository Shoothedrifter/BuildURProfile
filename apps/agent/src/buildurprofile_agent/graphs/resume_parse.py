"""Private LangGraph workflow for PDF resume parsing.

The graph state contains only task metadata. PDF bytes, extracted text, model
prompts and draft evidence live in this invocation's closure, never in a saver.
"""

from __future__ import annotations

import asyncio
from hashlib import sha256
import logging
import time
from typing import Any, TypedDict

import httpx
from langgraph.graph import END, START, StateGraph

from buildurprofile_agent.contracts import RESUME_MODULE_MAPPING, validate_resume_draft
from buildurprofile_agent.layout_contracts import identity_facts, materialize_anchors, materialize_source, validate_layout_plan
from buildurprofile_agent.layout_unicode import WHITE_SPACE, normalize_evidence
from buildurprofile_agent.providers.text_model import FormattedOutputError, ResumeTextModelError
from buildurprofile_agent.skills.canonical_layout import ExtractionError, extract_resume_layout
from buildurprofile_agent.skills.anchored_formatter import align_anchors, make_anchored_draft
from buildurprofile_agent.skills.skill_titles import skill_source_titles
from buildurprofile_agent.skills.pdf_layout import extract_pdf_source
from buildurprofile_agent.skills.ocr import OcrError, ocr_pdf_pages
from buildurprofile_agent.skills.registry import SkillRegistry, default_registry
from buildurprofile_agent.transport.node_api import (
    CANONICAL_RESUME_WORKFLOWS, CancelRequested, HIGHLIGHT_RESUME_WORKFLOWS, OCR_RESUME_WORKFLOWS,
    LeaseLost, RESUME_WORKFLOWS, SEMANTIC_RESUME_WORKFLOWS, GROUPED_SEMANTIC_RESUME_WORKFLOWS, ResumeParseTask, StructureInputLimit, SourceCapacityError,
)


NODES = ("validate_source", "extract_layout", "classify_sections", "map_design_modules",
         "format_items", "verify_evidence", "complete_draft")
SEMANTIC_TOTAL_BUDGET_SECONDS = 120.0
log = logging.getLogger(__name__)
EXTRACTION_ERROR_CODES = frozenset({
    "PARSE_FAILED", "PDF_NO_TEXT", "OCR_UNAVAILABLE", "OCR_LANGUAGE_MISSING", "OCR_TIMEOUT", "OCR_NO_TEXT", "OCR_FAILED",
})
MODEL_ERROR_CODES = frozenset({
    "CONFIG_INVALID", "CONFIG_MISSING", "INVALID_OUTPUT", "AUTH_FAILED", "MODEL_OR_ENDPOINT",
    "RATE_LIMITED", "REQUEST_INVALID", "PROVIDER_ERROR", "NETWORK_ERROR", "REQUEST_TIMEOUT",
})


class ResumeParseFailure(ValueError):
    def __init__(self, code: str, *, retryable: bool = False, reason: str = "PARSER_ERROR"):
        super().__init__(code)
        self.code = code
        self.retryable = retryable
        self.reason = reason


def resume_parse_failure(error: Exception) -> ResumeParseFailure:
    if isinstance(error, ResumeParseFailure):
        return error
    if isinstance(error, SourceCapacityError):
        return ResumeParseFailure("PARSE_FAILED", reason="SOURCE_LIMIT")
    if isinstance(error, (OcrError, ExtractionError)) and error.code in EXTRACTION_ERROR_CODES:
        return ResumeParseFailure(error.code, retryable=error.code == "OCR_TIMEOUT")
    if isinstance(error, ResumeTextModelError):
        reason = error.reason if error.reason in MODEL_ERROR_CODES else "PARSER_ERROR"
        code = "PARSE_TIMEOUT" if reason == "REQUEST_TIMEOUT" else "PARSE_FAILED"
        return ResumeParseFailure(code, retryable=error.retryable is True, reason=reason)
    if isinstance(error, TimeoutError):
        return ResumeParseFailure("PARSE_TIMEOUT", retryable=True)
    if isinstance(error, httpx.TransportError):
        return ResumeParseFailure("PARSE_FAILED", retryable=True)
    if type(error) is ValueError and error.args == ("SKILL_VERSION_MISMATCH",):
        return ResumeParseFailure("SKILL_VERSION_MISMATCH")
    if type(error) is ValueError and error.args == ("PARSE_FAILED: no extractable text",):
        return ResumeParseFailure("PDF_NO_TEXT")
    return ResumeParseFailure("PARSE_FAILED")


def checkpoint_safe_node(handler):
    async def invoke(state: ResumeParseState) -> dict:
        try:
            return await handler(state)
        except CancelRequested:
            safe_error = CancelRequested("RESUME_CANCELLED")
        except LeaseLost:
            safe_error = LeaseLost("LEASE_LOST")
        except asyncio.CancelledError:
            safe_error = asyncio.CancelledError()
        except Exception as error:
            safe_error = resume_parse_failure(error)
        # LangGraph saves exceptions in pending writes. Raise after the except
        # block so the original private payload is absent from the chain.
        raise safe_error from None
    return invoke


class ResumeParseState(TypedDict):
    task_id: str
    file_id: str
    resume_id: str
    workflow_version: str
    stage: str


class ResumeParseRun:
    def __init__(self):
        self.graph: Any = None
        self.source: Any = None
        self.draft: Any = None


def build_resume_parse_graph(task: ResumeParseTask, client: Any, model: Any,
                             registry: SkillRegistry | None = None, *,
                             checkpointer: Any = None) -> ResumeParseRun:
    registry = registry or default_registry()
    run = ResumeParseRun()
    private: dict[str, Any] = {}
    canonical = task.workflow_version in CANONICAL_RESUME_WORKFLOWS
    semantic = task.workflow_version in SEMANTIC_RESUME_WORKFLOWS
    uses_ocr = task.workflow_version in OCR_RESUME_WORKFLOWS

    async def progress(stage: str, count: int) -> dict:
        status = await client.heartbeat_resume(task, stage=stage, progress=count)
        if status.get("cancelRequested"):
            raise CancelRequested("Resume parsing was cancelled")
        return {"stage": stage}

    async def validate_source(state: ResumeParseState) -> dict:
        if (state["task_id"] != task.id or state["file_id"] != task.file_id
                or state["resume_id"] != task.resume_id
                or state["workflow_version"] != task.workflow_version
                or task.workflow_version not in RESUME_WORKFLOWS):
            raise ValueError("SKILL_VERSION_MISMATCH")
        await progress("validate_source", 0)
        private["pdf"] = await client.resume_source(task)
        if not private["pdf"].startswith(b"%PDF-") or len(private["pdf"]) > 10 * 1024 * 1024:
            raise ValueError("PARSE_FAILED: invalid PDF")
        return {"stage": "validate_source"}

    async def extract_layout(_: ResumeParseState) -> dict:
        pdf = private.pop("pdf")
        await progress("extract_layout", 5)
        if canonical:
            private["hash"] = sha256(pdf).hexdigest()
            bundle = await client.resume_layout_plan(task)
            if bundle is not None:
                private["bundle"] = bundle
            else:
                if uses_ocr:
                    await progress("ocr_pages", 5)
                layout = await asyncio.to_thread(extract_resume_layout, pdf, file_id=task.file_id,
                    uploaded_at=task.uploaded_at, expires_at=task.expires_at, ocr_requested=uses_ocr,
                    ocr_pages=task.ocr_pages if uses_ocr else None)
                private["layout"] = layout.model_dump()
            return {"stage": "extract_layout"}
        if uses_ocr:
            await progress("ocr_pages", 12)
            run.source = await asyncio.to_thread(ocr_pdf_pages, pdf, task.ocr_pages,
                file_id=task.file_id, uploaded_at=task.uploaded_at, expires_at=task.expires_at)
        else:
            run.source = extract_pdf_source(pdf, file_id=task.file_id,
                uploaded_at=task.uploaded_at, expires_at=task.expires_at)
        if run.source.pageCount != task.page_count:
            raise ValueError("PARSE_FAILED: PDF page count mismatch")
        return {"stage": "extract_layout"}

    def apply_bundle(bundle):
        layout = bundle["layout"]
        if (layout["fileId"], layout["documentHash"], layout["pageCount"], layout["uploadedAt"],
            layout["expiresAt"]) != (task.file_id, private.pop("hash"), task.page_count,
                                      task.uploaded_at, task.expires_at):
            raise ValueError("INVALID_LAYOUT_PLAN")
        expected_version = "resume-parse-plan-v3" if semantic else "resume-parse-plan-v2"
        if bundle["plan"].get("version") != expected_version:
            raise ValueError("INVALID_LAYOUT_PLAN")
        plan = validate_layout_plan(layout, bundle["plan"])
        run.source = materialize_source(layout, plan)
        private["anchors"] = materialize_anchors(layout, plan)
        if task.workflow_version in GROUPED_SEMANTIC_RESUME_WORKFLOWS:
            private["skill_titles"] = skill_source_titles(layout,plan.model_dump())
        facts = {}
        for field, fact in zip(plan.identityFields, identity_facts(plan)):
            owner = next(a for a in plan.anchors if all(
                any(r.spanId == f.spanId and r.start <= f.start and r.end >= f.end for r in a.sourceRefs)
                for f in field.sourceRefs))
            if fact["key"] == "email":
                fact["value"] = WHITE_SPACE.sub("", normalize_evidence(fact["value"]))
            facts.setdefault(owner.anchorId, []).append(fact)
        private["facts"] = facts

    async def classify_sections(_: ResumeParseState) -> dict:
        await progress("classify_sections", 20)
        if canonical:
            if semantic:
                private["deadline"] = time.monotonic() + SEMANTIC_TOTAL_BUDGET_SECONDS
            bundle = private.pop("bundle", None)
            if bundle is None:
                layout = private.pop("layout")
                if semantic:
                    private["pending_layout"] = layout
                    try:
                        async with asyncio.timeout(max(0, private["deadline"] - time.monotonic())):
                            private["structure_input"] = await client.resume_structure_input(task, layout)
                    except StructureInputLimit:
                        private["structure_decision"] = {"proposal": None, "fallbackReason": "INPUT_LIMIT"}
                    except TimeoutError:
                        private["structure_decision"] = {"proposal": None, "fallbackReason": "MODEL_TIMEOUT"}
                    return {"stage": "classify_sections"}
                bundle = await client.resume_layout_plan(task, layout)
                if bundle["layout"] != layout:
                    raise ValueError("INVALID_LAYOUT_PLAN")
            apply_bundle(bundle)
        else:
            if uses_ocr:
                pages = ["\n".join(b.text for b in run.source.blocks if b.page == page)
                         for page in range(1, run.source.pageCount + 1)]
                plan = await client.resume_plan(task, pages)
            else:
                plan = await client.resume_plan(task)
            private["anchors"] = align_anchors(run.source, plan)
        return {"stage": "classify_sections"}

    async def structure_items(_: ResumeParseState) -> dict:
        await progress("structure_items", 35)
        layout = private.pop("pending_layout", None)
        if layout is not None:
            skill_id="resume.structure.v2" if task.workflow_version in GROUPED_SEMANTIC_RESUME_WORKFLOWS else "resume.structure.v1"
            descriptor = registry.describe(skill_id)
            try:
                decision = private.pop("structure_decision", None)
                if decision is None:
                    remaining = private["deadline"] - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError()
                    async with asyncio.timeout(remaining):
                        decision = await registry.run(skill_id, {"structureInput": private.pop("structure_input")},
                            grants={"text_model": model}, expected_version=descriptor["version"])
            except (CancelRequested, LeaseLost):
                raise
            except TimeoutError:
                decision = {"proposal": None, "fallbackReason": "MODEL_TIMEOUT"}
            except ResumeTextModelError as error:
                decision = {"proposal": None, "fallbackReason": "MODEL_TIMEOUT" if error.reason == "REQUEST_TIMEOUT" else "MODEL_UNAVAILABLE"}
            except (ValueError, KeyError, TypeError):
                decision = {"proposal": None, "fallbackReason": "INVALID_PROPOSAL"}
            # Persisting the validated fallback is a required private protocol
            # operation, bounded by the HTTP client rather than a spent model
            # budget. No further model call starts after that budget expires.
            bundle = await client.resume_layout_plan(task, layout, proposal=decision["proposal"],
                                                      fallback_reason=decision["fallbackReason"])
            if bundle["layout"] != layout:
                raise ValueError("INVALID_LAYOUT_PLAN")
            apply_bundle(bundle)
        return {"stage": "structure_items"}

    async def map_design_modules(_: ResumeParseState) -> dict:
        await progress("map_design_modules", 45)
        if len(RESUME_MODULE_MAPPING) != 10:
            raise ValueError("SKILL_VERSION_MISMATCH")
        return {"stage": "map_design_modules"}

    async def format_items(_: ResumeParseState) -> dict:
        await progress("format_items", 50)
        formatting_fallback=False
        skill_id = "resume.format.v4" if semantic else "resume.format.v3" if canonical else "resume.format.v2" if uses_ocr else "resume.format.v1"
        descriptor = registry.describe(skill_id)
        async def format_current():
            return await registry.run(skill_id, {"source": run.source, "anchors": private["anchors"]},
                grants={"text_model": model}, expected_version=descriptor["version"])
        if semantic:
            try:
                remaining = private.pop("deadline") - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError()
                async with asyncio.timeout(remaining):
                    private["formatted"] = await format_current()
            except (ResumeTextModelError, FormattedOutputError, TimeoutError):
                # Source and contract failures remain fatal; only failed model
                # formatting degrades to a reviewable draft with exact source.
                # Cancellation and lease loss deliberately bypass this branch.
                log.warning("node=format_items code=FORMAT_FALLBACK")
                formatting_fallback=True
                private["formatted"] = [dict(anchorId=a["anchorId"], kind=a["kind"],
                    title="基本信息" if a["kind"] == "basicInfo" else "待核对原文",
                    details="" if a["kind"] == "basicInfo" else a["text"], confidence=.5)
                    for a in private["anchors"]]
        else:
            private["formatted"] = await format_current()
        if task.workflow_version in GROUPED_SEMANTIC_RESUME_WORKFLOWS:
            titles=private.pop("skill_titles",{})
            for item in private["formatted"]:
                if item["kind"]!='skills':continue
                title=titles.get(item["anchorId"],{})
                replacement=title.get("label") or (title.get("fallback") if formatting_fallback else None)
                if replacement:item["title"]=replacement
        return {"stage": "format_items"}

    async def verify_evidence(_: ResumeParseState) -> dict:
        await progress("verify_evidence", 75)
        run.draft = make_anchored_draft(run.source, task.resume_id, private.pop("anchors"),
                                        private.pop("formatted"), facts_by_anchor=private.pop("facts", None),
                                        include_highlights=task.workflow_version in HIGHLIGHT_RESUME_WORKFLOWS)
        validate_resume_draft(run.draft, run.source)
        return {"stage": "verify_evidence"}

    async def complete_draft(_: ResumeParseState) -> dict:
        if run.source is None or run.draft is None:
            raise ValueError("PARSE_FAILED: incomplete draft")
        return await progress("complete_draft", 95)

    nodes = {"validate_source": validate_source, "extract_layout": extract_layout,
             "classify_sections": classify_sections, "map_design_modules": map_design_modules,
             "format_items": format_items, "verify_evidence": verify_evidence,
             "complete_draft": complete_draft}
    node_order = NODES
    if semantic:
        nodes["structure_items"] = structure_items
        node_order = NODES[:3] + ("structure_items",) + NODES[3:]
    graph = StateGraph(ResumeParseState)
    for name, handler in nodes.items():
        graph.add_node(name, checkpoint_safe_node(handler))
    graph.add_edge(START, node_order[0])
    for current, following in zip(node_order, node_order[1:]):
        graph.add_edge(current, following)
    graph.add_edge(node_order[-1], END)
    run.graph = graph.compile(checkpointer=checkpointer)
    return run
