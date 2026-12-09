"""Best-effort formatting of fused resume entries."""

import asyncio
import logging

from buildurprofile_agent.logging_config import event
from buildurprofile_agent.providers.text_model import FormattedOutputError, ResumeTextModelError
from buildurprofile_agent.skills.anchored_formatter import format_source_entries

log = logging.getLogger(__name__)

MAX_BATCH_ITEMS = 4
MAX_BATCH_CHARS = 6000
MAX_CONCURRENT_BATCHES = 8


def source_formatting(anchors):
    result = {}
    for anchor in anchors:
        key = anchor["anchorId"]
        kind = anchor["kind"]
        if kind == "basicInfo":
            result[key] = dict(anchorId=key, kind=kind, title="基本信息", details="", confidence=1)
            continue
        text = anchor["text"]
        title = anchor["title"].strip() or next((line.strip() for line in text.splitlines() if line.strip()), "")
        result[key] = dict(anchorId=key, kind=kind, title=title[:300], details=text, confidence=.69)
    return result


def formatting_batches(anchors):
    batch = []
    size = 0
    for anchor in anchors:
        if anchor["kind"] == "basicInfo":
            continue
        length = len(anchor["text"])
        if batch and (len(batch) == MAX_BATCH_ITEMS or size + length > MAX_BATCH_CHARS):
            yield batch
            batch, size = [], 0
        batch.append(anchor)
        size += length
    if batch:
        yield batch


async def optimize_resume_entries(anchors, model, *, completed, task_id):
    """Commit successful batches to the caller's collector, including across a skill timeout."""
    batches = list(formatting_batches(anchors))
    pending = iter(enumerate(batches, start=1))

    async def work():
        for batch_number, batch in pending:
            try:
                formatted = await format_source_entries(batch, model, canonical=True, fused=True)
            except ResumeTextModelError as error:
                code = error.reason
            except FormattedOutputError:
                code = "INVALID_FORMATTED_OUTPUT"
            except TimeoutError:
                code = "REQUEST_TIMEOUT"
            except Exception:
                code = "OPTIMIZATION_FAILED"
            else:
                completed.update((item["anchorId"], item) for item in formatted)
                continue
            event(log, logging.ERROR, "resume_format_batch_degraded", task_id=task_id, stage="format_items",
                  batch=batch_number, item_count=len(batch), code=code)

    async with asyncio.TaskGroup() as workers:
        for _ in range(min(MAX_CONCURRENT_BATCHES, len(batches))):
            workers.create_task(work())
