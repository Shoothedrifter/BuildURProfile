"""Validate model output against the exact evidence sent with each request."""

from dataclasses import dataclass, replace
import re

from pydantic import Field, create_model

from ..contracts import RESUME_MODULE_MAPPING, StrictModel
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


def validate_result(raw, pages, blocks):
    result = JointOutput.model_validate(raw, strict=True)
    statuses = {entry.page: entry.status for entry in result.pages}
    if len(statuses) != len(result.pages) or set(statuses) != set(pages):
        raise ModelFailure("MISSING_PAGE")
    if "unreadable" in statuses.values():
        raise ModelFailure("UNREADABLE_PAGE")

    entries = []
    page_evidence = set()
    native = {block["blockId"]: block for page in pages for block in blocks.get(page, ())}
    for kind in RESUME_MODULE_MAPPING:
        for item in getattr(result.sections, kind):
            evidence, quotes = [], []
            if kind == "basicInfo" and item.summary.strip():
                raise ModelFailure("INVALID_OUTPUT")
            if kind != "basicInfo" and not (item.title.strip() and item.summary.strip()):
                raise ModelFailure("INVALID_OUTPUT")
            if not all(plain(value) for value in (item.title, item.summary, item.date)):
                raise ModelFailure("INVALID_DISPLAY_TEXT")
            for ref in item.evidence:
                quote = ref.quote.strip()
                if statuses.get(ref.page) != "parsed":
                    raise ModelFailure("INVALID_EVIDENCE")
                if ref.blockIds:
                    cited = [native.get(block_id) for block_id in ref.blockIds]
                    if (len(set(ref.blockIds)) != len(cited)
                            or any(block is None or block["page"] != ref.page for block in cited)):
                        raise ModelFailure("INVALID_EVIDENCE")
                    if quote and normalize(quote) not in normalize("".join(block["text"] for block in cited)):
                        raise ModelFailure("INVALID_EVIDENCE")
                    if not quote:
                        quote = "\n".join(block["text"] for block in cited)
                    evidence.extend(cited)
                else:
                    if not quote:
                        raise ModelFailure("INVALID_EVIDENCE")
                    evidence.append(dict(page=ref.page, sourceType="vision", text=quote))
                if not quote.strip() or not plain(quote):
                    raise ModelFailure("INVALID_EVIDENCE")
                quotes.append(quote)
                page_evidence.add(ref.page)
            source = "\n".join(dict.fromkeys(quotes))
            if not numbers_grounded(f"{item.title}\n{item.summary}", source):
                raise ModelFailure("UNGROUNDED_NUMBER")
            grounded = normalize(source)
            keys = IDENTITY if kind == "basicInfo" else INTENT if kind == "jobIntent" else ()
            facts = {}
            for fact in item.fields:
                value = fact.value.strip()
                if (fact.key in facts or fact.key not in keys or not value or not plain(value)
                        or normalize(value) not in grounded
                        or (kind == "basicInfo" and not valid_identity(fact.key, value))):
                    raise ModelFailure("INVALID_FIELD")
                facts[fact.key] = value
            if kind == "basicInfo" and not facts:
                raise ModelFailure("INVALID_FIELD")
            date = item.date.strip()
            if date and normalize(date) not in grounded:
                raise ModelFailure("INVALID_EVIDENCE")
            if len(source) > 12000 or len({(b.get("blockId"), b["page"], b["text"]) for b in evidence}) > 500:
                raise ModelFailure("ITEM_LIMIT")
            entries.append(JointEntry(kind, item.title.strip() or "基本信息", date, evidence,
                                      fields=facts, review=any(b["sourceType"] == "vision" for b in evidence),
                                      excerpt=source, summary=item.summary.strip()))

    if any((status == "parsed") != (page in page_evidence) or (status == "empty" and blocks.get(page))
           for page, status in statuses.items()):
        raise ModelFailure("MISSING_PAGE")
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
