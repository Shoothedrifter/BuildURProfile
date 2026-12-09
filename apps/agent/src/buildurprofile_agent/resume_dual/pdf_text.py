"""Extract page-local PDF text evidence for the dual workflow."""

from io import BytesIO
import re

import pdfplumber


DECORATIVE_BULLETS = re.compile(r"^[\s•●·∙▪■◦○▫\uf000-\uf8ff]+$")


def _page_lines(page):
    words = page.extract_words(extra_attrs=["fontname", "size"], use_text_flow=False)
    rows = []
    for word in sorted(words, key=lambda item: (round(item["top"] / 3), item["x0"])):
        row = next((row for row in rows if abs(row[0]["top"] - word["top"]) <= 3
                    and word["x0"] - row[-1]["x1"] < max(page.width * .12, 35)), None)
        if row is None:
            rows.append([word])
        else:
            row.append(word)
    lines = []
    for row in rows:
        row.sort(key=lambda item: item["x0"])
        # Adjacent columns can share a baseline with almost no whitespace. A new
        # list marker starts independent evidence even when the row gap is small.
        segments = [[]]
        for word in row:
            if (DECORATIVE_BULLETS.fullmatch(word["text"])
                    and any(not DECORATIVE_BULLETS.fullmatch(w["text"]) for w in segments[-1])):
                segments.append([])
            segments[-1].append(word)
        for segment in segments:
            text = " ".join(word["text"] for word in segment).strip()
            if text and not DECORATIVE_BULLETS.fullmatch(text):
                lines.append({"text": text, "x0": min(w["x0"] for w in segment),
                              "top": min(w["top"] for w in segment), "x1": max(w["x1"] for w in segment),
                              "bottom": max(w["bottom"] for w in segment),
                              "size": max(float(w["size"]) for w in segment),
                              "bold": any("bold" in w["fontname"].lower() for w in segment)})
    return lines


def _reading_order(lines, width):
    if len(lines) < 3:
        return sorted(lines, key=lambda line: (line["top"], line["x0"]))
    starts = sorted(line["x0"] for line in lines)
    gaps = [(starts[index + 1] - starts[index], index) for index in range(len(starts) - 1)]
    gap, index = max(gaps)
    if gap < width * .25 or index < 1 or len(starts) - index - 1 < 2:
        return sorted(lines, key=lambda line: (line["top"], line["x0"]))
    divider = (starts[index] + starts[index + 1]) / 2
    left = [line for line in lines if line["x0"] < divider]
    right = [line for line in lines if line["x0"] >= divider]
    if any(line["x1"] > divider + width * .08 for line in left):
        return sorted(lines, key=lambda line: (line["top"], line["x0"]))
    return sorted(left, key=lambda line: (line["top"], line["x0"])) + sorted(
        right, key=lambda line: (line["top"], line["x0"]))


def extract_text(pdf_bytes, page_count):
    pages = {}
    with pdfplumber.open(BytesIO(pdf_bytes)) as document:
        if len(document.pages) != page_count:
            raise ValueError("Invalid PDF page count")
        for number, page in enumerate(document.pages, 1):
            try:
                left, top, right, bottom = page.cropbox
                cropped = page.crop((left, top, right, bottom), strict=False)
                lines = _reading_order(_page_lines(cropped), cropped.width)
                pages[number] = [
                    dict(blockId=f"p{number}_b{index}", page=number, readingOrder=index,
                         bbox=[round(line[key] - offset, 2) for key, offset in
                               zip(("x0", "top", "x1", "bottom"), (left, top, left, top))],
                         fontSize=line["size"], bold=line["bold"], text=line["text"], sourceType="pdf")
                    for index, line in enumerate(lines)
                ]
            except Exception:
                # A malformed page may still be recoverable by the visual branch.
                continue
            finally:
                page.close()
    return pages
