"""Validate model output against the exact evidence sent with each request."""

from dataclasses import dataclass, replace
import logging
import re

from pydantic import Field, ValidationError, create_model

from ..contracts import RESUME_MODULE_MAPPING, StrictModel
from ..logging_config import event
from ..resume_dual.extract import Entry, FieldValue, PageStatus, Reference, IDENTITY, INTENT, normalize
from ..resume_dual.format_entries import numbers_grounded
from ..resume_dual.fusion import identity_value, valid_identity
from ..resume_dual.provider import ModelFailure


class JointReference(Reference):
    quote: str = Field(max_length=12000)


class JointItem(StrictModel):
    title: str = Field(max_length=300)
    summary: str = Field(max_length=420)
    date: str = Field(max_length=100)
    fields: list[FieldValue] = Field(max_length=6)
    evidence: list[JointReference] = Field(min_length=1, max_length=20)


Sections = create_model("JointSections", __base__=StrictModel, **{
    kind: (list[JointItem], Field(max_length=100)) for kind in RESUME_MODULE_MAPPING
})


class JointOutput(StrictModel):
    pages: list[PageStatus] = Field(min_length=1, max_length=6)
    sections: Sections


@dataclass
class JointEntry(Entry):
    summary: str = ""


MARKUP = re.compile(
    r"</?[a-z][a-z0-9:-]*(?:\s[^<>]*)?>|<!--|"
    r"^\s*(?:#{1,6}\s|>\s|[-*+]\s|\x60{3}|~{3})|"
    r"!?(?<!\\)\[[^\]\n]+\]\([^\n]+\)|"
    r"\*\*[^*\n]+\*\*|__[^_\n]+__|(?<!\w)(?:\*[^*\n]+\*|_[^_\n]+_)(?!\w)|"
    r"\x60[^\x60\n]+\x60",
    re.I | re.M,
)


def plain(value):
    return not MARKUP.search(value) and not any(
        ord(char) < 32 and char not in "\n\t\r" for char in value
    )


log = logging.getLogger(__name__)


def validate_result(raw, pages, blocks, *, task_id=None):
    def report(code, reason, action, **location):
        event(log, logging.ERROR if action == "reject" else logging.WARNING,
              "resume_output_validation", task_id=task_id, stage="parse_resume",
              pages=tuple(pages), code=code, reason=reason, action=action, **location)

    def reject(code, reason, **location):
        report(code, reason, "reject", **location)
        raise ModelFailure(code)

    try:
        result = JointOutput.model_validate(raw, strict=True)
    except ValidationError as error:
        issues = error.errors(include_input=False, include_context=False, include_url=False)
        report("INVALID_OUTPUT", "SCHEMA_VALIDATION", "reject", issue_count=len(issues),
               causes=sorted({issue["type"] for issue in issues})[:20])
        raise ModelFailure("INVALID_OUTPUT") from None

    statuses = {entry.page: entry.status for entry in result.pages}
    if len(statuses) != len(result.pages) or set(statuses) != set(pages):
        reject("MISSING_PAGE", "PAGE_STATUS_MISMATCH",
               affected_pages=sorted(set(pages).symmetric_difference(statuses)))
    unreadable = [page for page, status in statuses.items() if status == "unreadable"]
    if unreadable:
        reject("UNREADABLE_PAGE", "MODEL_REPORTED_UNREADABLE", affected_pages=unreadable)

    entries = []
    page_evidence = set()
    native = {block["blockId"]: block for page in pages for block in blocks.get(page, ())}
    for kind in RESUME_MODULE_MAPPING:
        for item_index, item in enumerate(getattr(result.sections, kind), start=1):
            location = {"section": kind, "item_index": item_index}
            evidence, quotes = [], []
            review = False
            if kind == "basicInfo" and item.summary.strip():
                reject("INVALID_OUTPUT", "BASIC_INFO_HAS_SUMMARY", **location)
            if kind != "basicInfo" and not (item.title.strip() and item.summary.strip()):
                reject("INVALID_OUTPUT", "MISSING_TITLE_OR_SUMMARY", **location)
            if not all(plain(value) for value in (item.title, item.summary)):
                reject("INVALID_DISPLAY_TEXT", "NON_PLAIN_DISPLAY_TEXT", **location)
            for ref_index, ref in enumerate(item.evidence, start=1):
                ref_location = dict(location, page=ref.page, reference_index=ref_index,
                                    reference_count=len(ref.blockIds))
                quote = ref.quote.strip()
                if statuses.get(ref.page) != "parsed":
                    report("INVALID_EVIDENCE", "REFERENCE_PAGE_NOT_PARSED", "drop_reference", **ref_location)
                    review = True
                    continue
                if ref.blockIds:
                    unique_ids = dict.fromkeys(ref.blockIds)
                    cited = [native[block_id] for block_id in unique_ids
                             if block_id in native and native[block_id]["page"] == ref.page]
                    reference_counts = {
                        "valid_reference_count": len(cited),
                        "missing_reference_count": sum(block_id not in native for block_id in unique_ids),
                        "wrong_page_reference_count": sum(block_id in native and native[block_id]["page"] != ref.page
                                                          for block_id in unique_ids),
                        "duplicate_reference_count": len(ref.blockIds) - len(unique_ids),
                    }
                    if not cited:
                        report("INVALID_EVIDENCE", "NO_VALID_BLOCK_IDS", "drop_reference",
                               **reference_counts, **ref_location)
                        review = True
                        continue
                    if len(cited) != len(ref.blockIds):
                        report("INVALID_EVIDENCE", "INVALID_OR_DUPLICATE_BLOCK_IDS", "use_native_blocks",
                               **reference_counts, **ref_location)
                        review = True
                        quote = ""
                    elif quote:
                        quote_reason = None
                        if not plain(quote):
                            quote_reason = "NON_PLAIN_NATIVE_QUOTE"
                        elif normalize(quote) not in normalize("".join(block["text"] for block in cited)):
                            quote_reason = "NATIVE_QUOTE_MISMATCH"
                        if quote_reason:
                            report("INVALID_EVIDENCE", quote_reason, "use_native_blocks",
                                   valid_reference_count=len(cited), **ref_location)
                            review = True
                            quote = ""
                    if not quote:
                        clean_blocks = [block for block in cited if block["text"].strip() and plain(block["text"])]
                        if len(clean_blocks) != len(cited):
                            report("INVALID_EVIDENCE", "NON_PLAIN_NATIVE_BLOCK", "drop_native_blocks",
                                   valid_reference_count=len(clean_blocks), **ref_location)
                            review = True
                        cited = clean_blocks
                        quote = "\n".join(block["text"] for block in cited)
                    if not cited:
                        continue
                    evidence.extend(cited)
                else:
                    if not quote or not plain(quote):
                        reason = "NON_PLAIN_VISUAL_QUOTE" if quote else "EMPTY_VISUAL_QUOTE"
                        report("INVALID_EVIDENCE", reason, "drop_reference", **ref_location)
                        review = True
                        continue
                    evidence.append(dict(page=ref.page, sourceType="vision", text=quote))
                    review = True
                quotes.append(quote)
                page_evidence.add(ref.page)
            if not evidence:
                reject("INVALID_EVIDENCE", "ITEM_NO_VALID_EVIDENCE", **location)
            source = "\n".join(dict.fromkeys(quotes))
            if not numbers_grounded(f"{item.title}\n{item.summary}", source):
                reject("UNGROUNDED_NUMBER", "NUMBER_ABSENT_FROM_SOURCE", **location)
            grounded = normalize(source)
            keys = IDENTITY if kind == "basicInfo" else INTENT if kind == "jobIntent" else ()
            facts = {}
            for fact in item.fields:
                value = fact.value.strip()
                if fact.key in facts:
                    reject("INVALID_FIELD", "DUPLICATE_FACT", field=fact.key, **location)
                if fact.key not in keys:
                    reject("INVALID_FIELD", "FACT_NOT_ALLOWED_IN_SECTION", field=fact.key, **location)
                if not value or not plain(value):
                    reject("INVALID_FIELD", "EMPTY_OR_NON_PLAIN_FACT", field=fact.key, **location)
                if normalize(value) not in grounded:
                    reject("INVALID_FIELD", "FACT_ABSENT_FROM_SOURCE", field=fact.key, **location)
                if kind == "basicInfo" and not valid_identity(fact.key, value):
                    reject("INVALID_FIELD", "INVALID_IDENTITY_FORMAT", field=fact.key, **location)
                facts[fact.key] = value
            if kind == "basicInfo" and not facts:
                reject("INVALID_FIELD", "MISSING_IDENTITY_FACT", **location)
            date = item.date.strip()
            if date and (not plain(date) or normalize(date) not in grounded):
                reason = "DATE_ABSENT_FROM_SOURCE" if plain(date) else "NON_PLAIN_DATE"
                report("INVALID_EVIDENCE", reason, "omit_date", **location)
                date = ""
                review = True
            if len(source) > 12000 or len({(b.get("blockId"), b["page"], b["text"]) for b in evidence}) > 500:
                reject("ITEM_LIMIT", "EVIDENCE_LIMIT_EXCEEDED", **location)
            entries.append(JointEntry(kind, item.title.strip() or "基本信息", date, evidence,
                                      fields=facts, review=review, excerpt=source, summary=item.summary.strip()))

    uncovered = [page for page, status in statuses.items()
                 if (status == "parsed") != (page in page_evidence) or (status == "empty" and blocks.get(page))]
    if uncovered:
        reject("MISSING_PAGE", "PAGE_EVIDENCE_COVERAGE_MISMATCH", affected_pages=uncovered)
    return entries


def merge_batches(batches):
    """Join adjacent, uniquely identified continuations and retain ambiguous entries."""
    entries = []
    for batch in batches:
        boundary = len(entries)
        for item in batch:
            same_title = [index for index, previous in enumerate(entries[:boundary])
                          if previous.kind == item.kind and normalize(previous.title) == normalize(item.title)
                          and max(previous.pages) + 1 == min(item.pages)]
            if item.kind == "basicInfo" or not same_title:
                entries.append(item)
                continue
            matches = [index for index in same_title
                       if normalize(entries[index].text) == normalize(item.text)
                       or (item.date and normalize(entries[index].date) == normalize(item.date)
                           and normalize(item.title) in normalize(item.text)
                           and normalize(item.title) in normalize(entries[index].text))]
            competing = [other for other in batch if other.kind == item.kind
                         and normalize(other.title) == normalize(item.title)
                         and (not other.date or not item.date or normalize(other.date) == normalize(item.date))]
            if len(matches) == 1 and len(competing) == 1:
                index = matches[0]
                previous = entries[index]
                source = "\n".join(dict.fromkeys((previous.text, item.text)))
                summary = "\n".join(dict.fromkeys((previous.summary, item.summary)))
                conflict = any(previous.fields[key] != item.fields[key]
                               for key in previous.fields.keys() & item.fields.keys())
                evidence = previous.evidence + item.evidence
                if (not conflict and len(source) <= 12000
                        and len({(b.get("blockId"), b["page"], b["text"]) for b in evidence}) <= 500):
                    entries[index] = replace(previous, excerpt=source, summary=summary,
                                             evidence=evidence, fields=previous.fields | item.fields,
                                             review=previous.review or item.review)
                    continue
            for index in same_title:
                entries[index] = replace(entries[index], review=True)
            entries.append(replace(item, review=True))

    # The editor uses the first selected value for each identity field. Keep
    # unresolved conflicts out of automatic selection, with their original quotes.
    identity = {}
    for item in entries:
        if item.kind == "basicInfo":
            for key, value in item.fields.items():
                identity.setdefault(key, set()).add(identity_value(key, value))
    conflicts = {key for key, values in identity.items() if len(values) > 1}
    selected = set()
    for index, item in enumerate(entries):
        if item.kind == "basicInfo":
            fields = {key: value for key, value in item.fields.items() if key not in selected | conflicts}
            selected.update(fields)
            entries[index] = replace(item, fields=fields, review=item.review or bool(item.fields.keys() & conflicts))
    return entries
