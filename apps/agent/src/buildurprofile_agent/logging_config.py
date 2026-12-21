"""Structured container output with an allowlist for diagnostic metadata."""

import json
import logging
import os
import re
import sys
from datetime import datetime, timezone

TOKEN = re.compile(r"[a-zA-Z0-9_.-]{1,120}\Z")
FIELDS = {
    "task_id", "worker_id", "workflow", "stage", "branch", "provider",
    "code", "reason", "exception_type", "attempt", "retryable", "elapsed_ms", "batch", "item_count",
    "action", "section", "item_index", "page", "affected_pages", "field",
    "reference_index", "reference_count", "valid_reference_count", "issue_count",
    "missing_reference_count", "wrong_page_reference_count", "duplicate_reference_count",
    "http_status", "pages", "causes", "input_tokens", "output_tokens", "reasoning_tokens",
    "from_index", "to_index", "key_index", "keys", "codes", "cooldown_seconds",
}


def _safe(value):
    if type(value) in (int, bool):
        return value
    if isinstance(value, str) and TOKEN.fullmatch(value):
        return value
    if isinstance(value, (list, tuple)) and len(value) <= 20:
        return [safe for item in value if (safe := _safe(item)) is not None]
    return None


def event(logger, level, name, **fields):
    logger.log(level, name, extra={"agent_event": name, "agent_fields": fields})


class AgentFormatter(logging.Formatter):
    def format(self, record):
        name = _safe(getattr(record, "agent_event", None))
        fields = getattr(record, "agent_fields", {}) if name else {}
        source = _safe(record.name) or "unknown"
        row = {
            "timestamp": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "component": source,
            "event": name or "library_error",
        }
        # Never format an arbitrary library message or traceback. They may contain
        # provider payloads, authorization headers or connection strings.
        if record.exc_info and record.exc_info[0]:
            row["exception_type"] = _safe(record.exc_info[0].__name__) or "Exception"
        row.update({key: safe for key, value in fields.items()
                    if key in FIELDS and (safe := _safe(value)) is not None})
        return json.dumps(row, ensure_ascii=True, separators=(",", ":"))


def configure_logging():
    requested = os.getenv("LOG_LEVEL", "ERROR").strip().upper()
    levels = {"ERROR": logging.ERROR, "WARNING": logging.WARNING, "INFO": logging.INFO}
    level = levels.get(requested, logging.ERROR)
    handler = logging.StreamHandler(sys.stderr)
    handler.setLevel(level)
    handler.addFilter(lambda record: record.levelno >= logging.ERROR or hasattr(record, "agent_event"))
    handler.setFormatter(AgentFormatter())
    logging.basicConfig(level=level, handlers=[handler], force=True)
    for source in ("uvicorn", "httpx", "httpx2", "httpcore", "openai", "psycopg",
                   "psycopg.pool", "psycopg_pool", "langgraph", "pdfplumber", "pdfminer"):
        logger = logging.getLogger(source)
        logger.setLevel(logging.ERROR)
        logger.handlers.clear()
        logger.propagate = True
    if requested not in levels:
        event(logging.getLogger(__name__), logging.ERROR, "logging_config_invalid", code="INVALID_LOG_LEVEL")
