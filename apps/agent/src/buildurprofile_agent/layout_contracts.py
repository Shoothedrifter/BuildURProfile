"""Private canonical PDF evidence and code-point range contracts."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timedelta
import math
import re
from typing import Annotated, Literal

from pydantic import BeforeValidator, ConfigDict, Field, model_validator

from .contracts import (
    PdfBlockV2,
    ResumeId,
    ResumeModuleKind,
    ResumeSourceV1,
    StrictModel,
    Timestamp,
)
from .layout_unicode import (
    WHITE_SPACE,
    comparable_email,
    decoration_only,
    lowercase_email,
    normalize_evidence,
)


Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


def _json_integer(value):
    return int(value) if type(value) is float and value.is_integer() else value


JsonInteger = Annotated[int, BeforeValidator(_json_integer)]
PageNumber = Annotated[int, Field(ge=1, le=20), BeforeValidator(_json_integer)]
Coordinate = Annotated[float, Field(ge=0, le=100000)]
Box = Annotated[list[Coordinate], Field(min_length=4, max_length=4)]
Confidence = Annotated[float, Field(ge=0, le=1)]


class Boundary(StrictModel):
    model_config = ConfigDict(allow_inf_nan=False, hide_input_in_errors=True)


def require(condition):
    if not condition:
        raise ValueError("INVALID_LAYOUT_PLAN")


class LayoutPage(Boundary):
    page: PageNumber
    width: Coordinate
    height: Coordinate


class LayoutRule(Boundary):
    page: PageNumber
    bbox: Box


class LayoutSpan(LayoutRule):
    spanId: ResumeId
    fontSize: float = Field(ge=0, le=1000)
    bold: bool
    text: str = Field(min_length=1, max_length=12000)
    sourceType: Literal["pdf", "ocr"]
    ocrConfidence: Confidence | None


class ResumeLayoutV1(Boundary):
    version: Literal["resume-layout-v1"]
    extractionVersion: Literal["canonical-layout-v1"]
    fileId: ResumeId
    documentHash: Digest
    sourceRevision: Digest
    uploadedAt: Timestamp
    expiresAt: Timestamp
    pageCount: PageNumber
    pages: list[LayoutPage] = Field(min_length=1, max_length=20)
    spans: list[LayoutSpan] = Field(min_length=1, max_length=20000)
    rules: list[LayoutRule] = Field(max_length=5000)

    @model_validator(mode="after")
    def geometry_and_metadata(self):
        dates = [
            datetime.strptime(t, "%Y-%m-%dT%H:%M:%SZ")
            for t in [self.uploadedAt, self.expiresAt]
        ]
        require(dates[1] - dates[0] == timedelta(days=30))
        pages = {p.page: p for p in self.pages}
        require(
            len(self.pages) == self.pageCount
            and set(pages) == set(range(1, self.pageCount + 1))
        )
        require(all(p.width > 0 and p.height > 0 for p in self.pages))
        require(len({s.spanId for s in self.spans}) == len(self.spans))
        require(sum(len(s.text) for s in self.spans) <= 200000)
        for s in self.spans:
            require(
                bool(WHITE_SPACE.sub("", s.text))
                and (s.sourceType == "ocr") == (s.ocrConfidence is not None)
            )
        for item in [*self.spans, *self.rules]:
            page = pages.get(item.page)
            x, y, right, bottom = item.bbox
            require(page and x <= right <= page.width and y <= bottom <= page.height)
        return self


class LayoutRef(Boundary):
    spanId: ResumeId
    start: JsonInteger = Field(ge=0, le=11999)
    end: JsonInteger = Field(ge=1, le=12000)


class NonContentRef(LayoutRef):
    reason: Literal["heading", "decoration", "duplicate"]


class LayoutAnchor(Boundary):
    anchorId: ResumeId
    kind: ResumeModuleKind
    sourceRefs: list[LayoutRef] = Field(min_length=1, max_length=500)
    needsReview: bool


class IdentityField(Boundary):
    key: Literal["name", "email", "phone"]
    label: str = Field(min_length=1, max_length=100)
    value: str = Field(min_length=1, max_length=2000)
    sourceRefs: list[LayoutRef] = Field(min_length=1, max_length=500)
    confidence: Confidence


class ResumeParsePlanV2(Boundary):
    version: Literal["resume-parse-plan-v2"]
    fileId: ResumeId
    sourceRevision: Digest
    anchors: list[LayoutAnchor] = Field(min_length=1, max_length=500)
    identityFields: list[IdentityField] = Field(max_length=3)
    nonContentRefs: list[NonContentRef] = Field(max_length=200000)


class PlanningDecision(Boundary):
    method: Literal["model", "rules-fallback"]
    reasonCode: Literal["MODEL_TIMEOUT", "MODEL_UNAVAILABLE", "INVALID_PROPOSAL", "INPUT_LIMIT"] | None

    @model_validator(mode="after")
    def consistent_method(self):
        require((self.method == "model") == (self.reasonCode is None))
        return self


class ResumeParsePlanV3(ResumeParsePlanV2):
    version: Literal["resume-parse-plan-v3"]
    planning: PlanningDecision


def _plan_model(raw):
    version = raw.get("version") if isinstance(raw, dict) else getattr(raw, "version", None)
    return (ResumeParsePlanV3 if version == "resume-parse-plan-v3" else ResumeParsePlanV2).model_validate(raw)


class SourceBlock(PdfBlockV2):
    page: PageNumber
    readingOrder: JsonInteger = Field(ge=0, le=10000)
    ocrConfidence: Confidence | None
    sourceRefs: list[LayoutRef] = Field(min_length=1, max_length=1)


class ResumeSourceV3(ResumeSourceV1):
    model_config = ConfigDict(allow_inf_nan=False, hide_input_in_errors=True)
    version: Literal["resume-source-v3"]
    extractionVersion: Literal["canonical-layout-v1"]
    sourceRevision: Digest
    pageCount: PageNumber
    blocks: list[SourceBlock] = Field(min_length=1, max_length=5000)

    @model_validator(mode="after")
    def consistent_ranges(self):
        ranges = defaultdict(list)
        require(sum(len(b.text) for b in self.blocks) <= 200000)
        for block in self.blocks:
            ref = block.sourceRefs[0]
            require(len(block.text) == ref.end - ref.start)
            ranges[ref.spanId].append((ref.start, ref.end))
        for group in ranges.values():
            ordered = sorted(group)
            require(all(a[1] <= b[0] for a, b in zip(ordered, ordered[1:])))
        return self


def identity_characters(key, value):
    value = WHITE_SPACE.sub("", normalize_evidence(value))
    return re.sub(r"[()\-]", "", value) if key == "phone" else value


def identity_comparison(key, value):
    # Explicit White_Space set, also used by the ECMAScript boundary.
    value = identity_characters(key, value)
    if key == "phone":
        require(re.fullmatch(r"\+?[0-9]{3,20}", value))
    elif key == "email":
        require(len(value) <= 2000 and comparable_email(value))
        require(re.fullmatch(r"[^@]+@[^@]+\.[^@]+", value))
        value = lowercase_email(value)
    return value


def _validated(layout, plan):
    layout = ResumeLayoutV1.model_validate(layout)
    plan = _plan_model(plan)
    require(
        layout.fileId == plan.fileId and layout.sourceRevision == plan.sourceRevision
    )
    require(len({a.anchorId for a in plan.anchors}) == len(plan.anchors))
    require(max(Counter(a.kind for a in plan.anchors).values()) <= 100)
    require(sum(len(a.sourceRefs) for a in plan.anchors) <= 5000)
    spans = {s.spanId: s for s in layout.spans}
    ranges = defaultdict(list)
    basic = defaultdict(list)

    def slice_ref(ref):
        span = spans.get(ref.spanId)
        require(span and ref.start < ref.end <= len(span.text))
        return span.text[ref.start : ref.end]

    def duplicate_key(span):
        box = tuple(math.floor(coord * 2 + 0.5) for coord in span.bbox)
        return (
            span.page,
            box,
            WHITE_SPACE.sub("", normalize_evidence(span.text)),
        )

    retained = set()
    for a in plan.anchors:
        body = "\n".join(slice_ref(r) for r in a.sourceRefs)
        require(WHITE_SPACE.sub("", body) and len(body) <= 12000)
        for order, r in enumerate(a.sourceRefs):
            span = spans[r.spanId]
            if r.start == 0 and r.end == len(span.text):
                retained.add(duplicate_key(span))
            ranges[r.spanId].append((r.start, r.end))
            if a.kind == "basicInfo":
                basic[r.spanId].append((r.start, r.end, a.anchorId, order))
    for r in plan.nonContentRefs:
        text = slice_ref(r)
        if r.reason == "duplicate":
            span = spans[r.spanId]
            require(
                r.start == 0
                and r.end == len(span.text)
                and duplicate_key(span) in retained
            )
        elif r.reason == "decoration":
            require(decoration_only(text))
        ranges[r.spanId].append((r.start, r.end))
    for span in layout.spans:
        end = 0
        for start, stop in sorted(ranges[span.spanId]):
            require(start == end)
            end = stop
        require(end == len(span.text))

    require(len({f.key for f in plan.identityFields}) == len(plan.identityFields))
    owner_refs = {
        a.anchorId: a.sourceRefs for a in plan.anchors if a.kind == "basicInfo"
    }
    for field in plan.identityFields:
        owners, pieces = set(), []
        last_order, last_end = -1, 0
        ends_by_span = {}
        previous = None
        for r in field.sourceRefs:
            pieces.append(slice_ref(r))
            owned = next(
                (
                    (aid, order)
                    for start, end, aid, order in basic[r.spanId]
                    if start <= r.start < r.end <= end
                ),
                None,
            )
            require(owned is not None)
            aid, order = owned
            require(order > last_order or order == last_order and r.start >= last_end)
            previous_end = ends_by_span.get(r.spanId)
            if previous_end is not None:
                require(r.start >= previous_end)
                require(
                    not identity_characters(
                        field.key, spans[r.spanId].text[previous_end : r.start]
                    )
                )
            if previous is not None:
                require(aid in owners)
                if previous.spanId != r.spanId:
                    require(
                        not identity_characters(
                            field.key, spans[previous.spanId].text[previous.end :]
                        )
                    )
                    require(
                        not identity_characters(
                            field.key, spans[r.spanId].text[: r.start]
                        )
                    )
                for skipped in owner_refs[aid][last_order + 1 : order]:
                    require(not identity_characters(field.key, slice_ref(skipped)))
            previous = r
            ends_by_span[r.spanId] = r.end
            owners.add(aid)
            last_order, last_end = order, r.end
        value = identity_comparison(field.key, field.value)
        require(
            len(owners) == 1
            and value
            and value == identity_comparison(field.key, "".join(pieces))
        )
    return layout, plan


def validate_layout_plan(layout, plan):
    try:
        return _validated(layout, plan)[1]
    except ValueError:
        raise ValueError("INVALID_LAYOUT_PLAN") from None


def _materialize(layout, plan):
    try:
        layout, plan = _validated(layout, plan)
    except ValueError:
        raise ValueError("INVALID_LAYOUT_PLAN") from None
    spans = {s.spanId: (i, s) for i, s in enumerate(layout.spans)}
    blocks, anchors, orders = [], [], Counter()
    for a in plan.anchors:
        owned = []
        for r in a.sourceRefs:
            index, span = spans[r.spanId]
            data = span.model_dump(exclude={"spanId"})
            data.update(
                text=span.text[r.start : r.end],
                blockId=f"b{index}_{r.start}_{r.end}",
                sourceRefs=[r.model_dump()],
                readingOrder=orders[span.page],
            )
            orders[span.page] += 1
            owned.append(data)
        blocks.extend(owned)
        confidence = min(
            (b["ocrConfidence"] for b in owned if b["sourceType"] == "ocr"), default=1
        )
        anchors.append(
            dict(
                anchorId=a.anchorId,
                kind=a.kind,
                page=owned[0]["page"],
                text="\n".join(b["text"] for b in owned),
                sourceBlockIds=[b["blockId"] for b in owned],
                confidence=confidence,
                needsReview=a.needsReview or confidence < 0.8,
            )
        )
    source = layout.model_dump(
        include={
            "extractionVersion",
            "sourceRevision",
            "fileId",
            "uploadedAt",
            "expiresAt",
            "pageCount",
        }
    )
    return ResumeSourceV3.model_validate(
        dict(source, version="resume-source-v3", blocks=blocks)
    ), anchors


def materialize_source(layout, plan):
    return _materialize(layout, plan)[0]


def materialize_anchors(layout, plan):
    return _materialize(layout, plan)[1]


def identity_facts(plan):
    """Call after validate_layout_plan has verified the referenced values."""
    try:
        fields = _plan_model(plan).identityFields
    except ValueError:
        raise ValueError("INVALID_LAYOUT_PLAN") from None
    return [
        dict(key=f.key, label=f.label, value=f.value, included=False) for f in fields
    ]
