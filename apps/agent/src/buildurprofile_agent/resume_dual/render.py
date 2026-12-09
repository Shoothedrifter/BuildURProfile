"""Render a bounded batch in a separate process. PDF bytes travel over stdin."""

import asyncio
import base64
import json
import sys

IMAGE_BUDGET = 16 * 1024 * 1024
PIXEL_BUDGET = 16_000_000
SIDE_BUDGET = 8192


def render(pdf, page_numbers):
    import pymupdf

    images = {}
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        for number in page_numbers:
            try:
                page = document[number - 1]
                for dpi in (220, 200):
                    width, height = (int(dimension * dpi / 72 + 1)
                                     for dimension in (page.rect.width, page.rect.height))
                    if max(width, height) > SIDE_BUDGET or width * height > PIXEL_BUDGET:
                        continue
                    pixmap = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
                    encoded = base64.b64encode(pixmap.tobytes("jpeg", jpg_quality=88)).decode("ascii")
                    if len(encoded) < IMAGE_BUDGET - 256 * 1024:
                        images[number] = encoded
                        break
            except Exception:
                continue
    return images


async def render_pages(pdf, pages):
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", __name__, *map(str, pages),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    communication = asyncio.create_task(process.communicate(pdf))
    try:
        output, _ = await asyncio.shield(communication)
        return {int(page): value for page, value in json.loads(output).items()} if process.returncode == 0 else {}
    finally:
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        await communication


if __name__ == "__main__":
    print(json.dumps(render(sys.stdin.buffer.read(), list(map(int, sys.argv[1:])))))
