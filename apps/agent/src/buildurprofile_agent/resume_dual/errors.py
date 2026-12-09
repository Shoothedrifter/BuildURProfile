"""Translate parser failures to public codes without retaining private data."""

import httpx

from ..providers.text_model import ResumeTextModelError


MODEL_ERROR_CODES = frozenset({
    "CONFIG_INVALID", "CONFIG_MISSING", "INVALID_OUTPUT", "AUTH_FAILED", "MODEL_OR_ENDPOINT",
    "RATE_LIMITED", "REQUEST_INVALID", "PROVIDER_ERROR", "NETWORK_ERROR", "REQUEST_TIMEOUT",
})


class ResumeParseFailure(ValueError):
    def __init__(self, code: str, *, retryable: bool = False, reason: str = "PARSER_ERROR"):
        super().__init__(code)
        self.code = code
        self.retryable = retryable
        self.reason = reason


def resume_parse_failure(error: Exception) -> ResumeParseFailure:
    if isinstance(error, ResumeTextModelError):
        reason = error.reason if error.reason in MODEL_ERROR_CODES else "PARSER_ERROR"
        code = "PARSE_TIMEOUT" if reason == "REQUEST_TIMEOUT" else "PARSE_FAILED"
        return ResumeParseFailure(code, retryable=error.retryable is True, reason=reason)
    if isinstance(error, TimeoutError):
        return ResumeParseFailure("PARSE_TIMEOUT", retryable=True)
    if isinstance(error, httpx.TransportError):
        return ResumeParseFailure("PARSE_FAILED", retryable=True)
    if type(error) is ValueError and error.args == ("SKILL_VERSION_MISMATCH",):
        return ResumeParseFailure("SKILL_VERSION_MISMATCH")
    if type(error) is ValueError and error.args == ("PARSE_FAILED: no extractable text",):
        return ResumeParseFailure("PDF_NO_TEXT")
    return ResumeParseFailure("PARSE_FAILED")
