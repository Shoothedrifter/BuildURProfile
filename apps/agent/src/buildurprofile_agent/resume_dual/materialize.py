"""Build the shared source and draft contracts from verified resume entries."""

from collections import defaultdict
from hashlib import sha256
from types import SimpleNamespace

from ..contracts import RESUME_MODULE_MAPPING, ResumeDraftV1, ResumeSourceV4, validate_resume_draft
from ..skills.presentation_highlights import extract_presentation_highlights
from .extract import FACT_LABELS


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
