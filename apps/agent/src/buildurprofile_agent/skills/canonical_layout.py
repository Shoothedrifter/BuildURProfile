"""Extract bounded private evidence once, in displayed CropBox coordinates."""

from __future__ import annotations

from contextlib import closing
from hashlib import sha256
from io import BytesIO
import json
import math
import pypdfium2.raw as raw
from ctypes import c_double, c_float

from ..layout_contracts import ResumeLayoutV1
from . import pdfium_runtime
from .ocr import _ocr_lines, OcrError


class ExtractionError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class PageSpace:
    def __init__(self, page):
        self.crop = page.get_bbox()
        self.rotation = page.get_rotation()
        self.width, self.height = page.get_size()
        if not all(
            math.isfinite(v) for v in (*self.crop, self.width, self.height)
        ) or not (0 < self.width <= 100000 and 0 < self.height <= 100000):
            raise ExtractionError("PARSE_FAILED")

    def point(self, x, y):
        l, b, r, t = self.crop
        if self.rotation == 0:
            return x - l, t - y
        if self.rotation == 90:
            return y - b, x - l
        if self.rotation == 180:
            return r - x, y - b
        return t - y, r - x

    def box(self, bounds):
        l, b, r, t = bounds
        p, q = self.point(l, b), self.point(r, t)
        if not all(math.isfinite(v) for v in (*p, *q)):
            raise ExtractionError("PARSE_FAILED")
        left, right = sorted((p[0], q[0]))
        top, bottom = sorted((p[1], q[1]))
        if right < 0 or bottom < 0 or left > self.width or top > self.height:
            return None
        return [
            max(0, left),
            max(0, top),
            min(self.width, right),
            min(self.height, bottom),
        ]


def _native_spans(page, space):
    with closing(page.get_textpage()) as textpage:
        count = textpage.count_chars()
        if count > 200000:
            raise ExtractionError("PARSE_FAILED")
        run = []
        previous = None
        pending_space = False

        def finish():
            text = "".join(c[0] for c in run)
            if not text.strip():
                return None
            boxes = [c[1] for c in run]
            return dict(
                text=text,
                bbox=[
                    min(b[0] for b in boxes),
                    min(b[1] for b in boxes),
                    max(b[2] for b in boxes),
                    max(b[3] for b in boxes),
                ],
                fontSize=max(c[2] for c in run),
                bold=any(c[3] for c in run),
                sourceType="pdf",
                ocrConfidence=None,
            )

        for i in range(count):
            char = chr(raw.FPDFText_GetUnicode(textpage, i))
            # PDFium-generated CR/LF separates runs. Generated spaces spanning a
            # column gutter have no reliable glyph geometry.
            if (
                char in "\r\n"
                or raw.FPDFText_IsGenerated(textpage, i)
                and char.isspace()
            ):
                if char == " " and run:
                    # Keep interword spaces unless the next glyph starts a new run.
                    pending_space = True
                else:
                    if run and (span := finish()):
                        yield span
                    run.clear()
                    previous = None
                    pending_space = False
                continue
            if char == "\0":
                raise ExtractionError("PARSE_FAILED")
            box = space.box(textpage.get_charbox(i))
            if box is None:
                continue
            font = raw.FPDFText_GetFontSize(textpage, i)
            matrix = raw.FS_MATRIX()
            direction = (1.0, 0.0)
            if raw.FPDFText_GetMatrix(textpage, i, matrix):
                direction = (matrix.a, matrix.b)
                font *= math.hypot(matrix.c, matrix.d)
            if not math.isfinite(font) or font < 0:
                font = 0
            # GetCharOrigin expects doubles, and the returned origin tracks the
            # baseline even for punctuation or glyphs with varying ascenders.
            ox, oy = c_double(), c_double()
            if raw.FPDFText_GetCharOrigin(textpage, i, ox, oy):
                origin_x, origin_y = space.point(ox.value, oy.value)
            else:
                origin_x, origin_y = box[:2]
            if previous:
                prev_box, prev_font, px, py = previous
                tolerance = max(2, min(font or 10, prev_font or 10) * 0.3)
                # Compose the text baseline with the display transform, then
                # measure perpendicular drift and glyph separation along it.
                x0, y0 = space.point(0, 0)
                dx, dy = space.point(*direction)
                dx, dy = dx - x0, dy - y0
                norm = math.hypot(dx, dy) or 1
                dx, dy = dx / norm, dy / norm
                baseline = abs((origin_x - px) * dy - (origin_y - py) * dx)

                def projected(box):
                    x, y, r, b = box
                    start = min(x * dx, r * dx) + min(y * dy, b * dy)
                    end = max(x * dx, r * dx) + max(y * dy, b * dy)
                    return start, end

                start, end = projected(box)
                prev_start, prev_end = projected(prev_box)
                gap = max(start - prev_end, prev_start - end)
                if baseline > tolerance or gap > max(
                    5, min(font or 10, prev_font or 10) * 0.75
                ):
                    if span := finish():
                        yield span
                    run.clear()
                    pending_space = False
            if pending_space and previous:
                run.append((" ", previous[0], previous[1], False))
            pending_space = False
            run.append(
                (char, box, font, raw.FPDFText_GetFontWeight(textpage, i) >= 600)
            )
            if len(run) > 12000:
                raise ExtractionError("PARSE_FAILED")
            previous = box, font, origin_x, origin_y
        if run and (span := finish()):
            yield span


def _graphics(page, space, page_number, rules):
    has_objects = False
    for obj in page.get_objects():
        has_objects = True
        if obj.type != raw.FPDF_PAGEOBJ_PATH:
            continue
        matrix, parent = obj.get_matrix(), obj.container
        while parent is not None:
            matrix = matrix.multiply(parent.get_matrix())
            parent = parent.container
        previous = None
        for idx in range(raw.FPDFPath_CountSegments(obj)):
            segment = raw.FPDFPath_GetPathSegment(obj, idx)
            x, y = c_float(), c_float()
            if not raw.FPDFPathSegment_GetPoint(segment, x, y):
                raise ExtractionError("PARSE_FAILED")
            point = matrix.on_point(x.value, y.value)
            if (
                previous is not None
                and raw.FPDFPathSegment_GetType(segment) == raw.FPDF_SEGMENT_LINETO
            ):
                box = space.box((*previous, *point))
                if (
                    box
                    and min(box[2] - box[0], box[3] - box[1]) <= 2
                    and max(box[2] - box[0], box[3] - box[1]) >= 6
                ):
                    rules.append(dict(page=page_number, bbox=box))
                    if len(rules) > 5000:
                        raise ExtractionError("PARSE_FAILED")
            previous = point
    return has_objects


def _scan_image(page, space, consent):
    # Inspect actual rendered pixels: paths may encode outlined letters, and a
    # page containing an image or a white rectangle may still be visibly blank.
    area = space.width * space.height
    scale = min(2, math.sqrt(8_000_000 / area))
    with closing(page.render(scale=scale)) as bitmap:
        with bitmap.to_pil() as image:
            if all(lo == 255 for lo, _ in image.getextrema()[:3]):
                return None
            if not consent:
                raise ExtractionError("PDF_NO_TEXT")
            buffer = BytesIO()
            image.save(buffer, format="PNG")
            return buffer.getvalue(), image.width, image.height


def _ocr_spans(image, space):
    png, width, height = image
    lines = _ocr_lines(
        png,
        space.width,
        space.height,
        pixels_w=width,
        pixels_h=height,
        timeout_seconds=20,
    )
    if not lines:
        raise ExtractionError("OCR_NO_TEXT")
    for line in lines:
        yield dict(
            text=line["text"],
            bbox=line["bbox"],
            bold=False,
            fontSize=0,
            sourceType="ocr",
            ocrConfidence=line["confidence"],
        )


def extract_resume_layout(
    pdf_bytes, *, file_id, uploaded_at, expires_at, ocr_requested=False, ocr_pages=None
):
    if (
        not isinstance(pdf_bytes, bytes)
        or len(pdf_bytes) > 10_000_000
        or not pdf_bytes.startswith(b"%PDF-")
    ):
        raise ExtractionError("PARSE_FAILED")
    if type(ocr_requested) is not bool:
        raise ExtractionError("OCR_FAILED")
    try:
        with pdfium_runtime.open_document(pdf_bytes) as doc:
            with pdfium_runtime.lock:
                page_count = len(doc)
            if not 1 <= page_count <= 20:
                raise ExtractionError("PARSE_FAILED")
            if ocr_pages is not None and (
                not ocr_requested
                or not isinstance(ocr_pages, list)
                or len(ocr_pages) > page_count
                or any(
                    type(i) is not int or not 1 <= i <= page_count for i in ocr_pages
                )
                or len(ocr_pages) != len(set(ocr_pages))
            ):
                raise ExtractionError("OCR_FAILED")
            pages, spans, rules = [], [], []
            total = 0

            def append_spans(stream, n):
                nonlocal total
                for i, span in enumerate(stream):
                    size = len(span["text"])
                    total += size
                    if not 0 < size <= 12000 or len(spans) >= 20000 or total > 200000:
                        raise ExtractionError("PARSE_FAILED")
                    spans.append(dict(span, spanId=f"p{n}_s{i}", page=n))

            for n in range(1, page_count + 1):
                image = None
                with pdfium_runtime.lock, closing(doc[n - 1]) as page:
                    space = PageSpace(page)
                    pages.append(dict(page=n, width=space.width, height=space.height))
                    has_objects = _graphics(page, space, n, rules)
                    before = len(spans)
                    with closing(_native_spans(page, space)) as native:
                        append_spans(native, n)
                    if len(spans) == before and has_objects:
                        image = _scan_image(page, space, ocr_requested)
                if image is not None:
                    if ocr_pages is not None and n not in ocr_pages:
                        raise ExtractionError("OCR_FAILED")
                    append_spans(_ocr_spans(image, space), n)
            if not spans:
                raise ExtractionError("PDF_NO_TEXT")
        payload = dict(
            version="resume-layout-v1",
            extractionVersion="canonical-layout-v1",
            fileId=file_id,
            documentHash=sha256(pdf_bytes).hexdigest(),
            uploadedAt=uploaded_at,
            expiresAt=expires_at,
            pageCount=len(pages),
            pages=pages,
            spans=spans,
            rules=rules,
        )
        revision = sha256(
            json.dumps(
                payload,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
                allow_nan=False,
            ).encode()
        ).hexdigest()
        return ResumeLayoutV1.model_validate(dict(payload, sourceRevision=revision))
    except (ExtractionError, OcrError):
        raise
    except Exception:
        raise ExtractionError("PARSE_FAILED") from None
