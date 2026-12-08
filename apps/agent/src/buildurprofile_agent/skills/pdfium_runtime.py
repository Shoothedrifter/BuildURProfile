"""Serialize native PDFium calls across extraction workflows."""

from contextlib import contextmanager
from threading import Lock

from pypdfium2 import PdfDocument


# Cancelling an asyncio.to_thread caller can leave native work running.
lock = Lock()


@contextmanager
def open_document(pdf_bytes):
    with lock:
        document = PdfDocument(pdf_bytes)
    try:
        yield document
    finally:
        with lock:
            document.close()
