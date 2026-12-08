"""Pinned comparison rules for canonical evidence. Original strings are never rewritten."""

from importlib.resources import files
import json
import re
import unicodedata

_TABLE = json.loads(
    (files(__package__) / "resources/canonical-resume/resume-unicode-14.json").read_text(encoding="ascii")
)


def _class(name: str) -> str:
    def escaped(interval: str) -> str:
        return "-".join(r"\U%08x" % int(end, 16) for end in interval.split("-"))

    return "".join(escaped(interval) for interval in _TABLE[name].split())


WHITE_SPACE = re.compile(f"[{_class('whiteSpace')}]")
_SUPPORTED_RUN = re.compile(f"[^{_class('unassigned')}]+")
_EMAIL_FORBIDDEN = re.compile(f"[{_class('unassigned')}{_class('emailForbidden')}]")
_DECORATION = re.compile(f"[{_class('whiteSpace')}{_class('decoration')}]*")
_CASED = re.compile(f"[{_class('cased')}]")
_IGNORABLE = re.compile(f"[{_class('caseIgnorable')}]")


def normalize_evidence(text: str) -> str:
    # NFKC is stable on characters assigned in Unicode 14. Later assignments
    # are literal boundaries and cannot acquire a new compatibility spelling.
    return _SUPPORTED_RUN.sub(lambda run: unicodedata.normalize("NFKC", run[0]), text)


def decoration_only(text: str) -> bool:
    return _DECORATION.fullmatch(text) is not None


def comparable_email(text: str) -> bool:
    return _EMAIL_FORBIDDEN.search(text) is None


def lowercase_email(text: str) -> str:
    lower = _TABLE["lower"]
    out = []
    preceding_cased = False
    for i, char in enumerate(text):
        if char == "Σ" and preceding_cased:
            pos = i + 1
            while pos < len(text) and _IGNORABLE.fullmatch(text[pos]):
                pos += 1
            final = pos == len(text) or not _CASED.fullmatch(text[pos])
            out.append("ς" if final else "σ")
        else:
            out.append(lower.get(char, char))
        if not _IGNORABLE.fullmatch(char):
            preceding_cased = bool(_CASED.fullmatch(char))
    return "".join(out)
