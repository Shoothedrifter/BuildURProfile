"""Rebuild the separately packaged comparison tables with Python 3.11."""

import json
from pathlib import Path
import unicodedata


def ranges(values):
    """Compact inclusive hexadecimal ranges (separated by spaces)."""
    runs = []
    for point in values:
        if runs and runs[-1][1] == point - 1:
            runs[-1][1] = point
        else:
            runs.append([point, point])
    return " ".join(f"{a:X}-{b:X}" if a != b else f"{a:X}" for a, b in runs)


if unicodedata.unidata_version != "14.0.0":
    raise SystemExit("Use Unicode 14.0.0 to regenerate the canonical comparison tables")

properties = {
    name: []
    for name in ("unassigned", "emailForbidden", "decoration", "cased", "caseIgnorable")
}
lower = {}
for cp in range(0x110000):
    char = chr(cp)
    category = unicodedata.category(char)
    if category == "Cn":
        properties["unassigned"].append(cp)
        continue
    if category in ("Cc", "Cf", "Cs"):
        properties["emailForbidden"].append(cp)
    if category.startswith(("P", "S")) or category == "Co":
        properties["decoration"].append(cp)
    if char.lower() != char:
        lower[char] = char.lower()
    # Unicode Default Case Conversion's only locale-independent contextual
    # mapping is Final_Sigma. Probe its preceding-context rule to classify a
    # character as setting, preserving or clearing the preceding cased state.
    if (char + "Σ").lower().endswith("ς"):
        properties["cased"].append(cp)
    elif ("A" + char + "Σ").lower().endswith("ς"):
        properties["caseIgnorable"].append(cp)

table = {
    "version": unicodedata.unidata_version,
    **{key: ranges(value) for key, value in properties.items()},
    "whiteSpace": "9-D 20 85 A0 1680 2000-200A 2028-2029 202F 205F 3000",
    "lower": lower,
}
payload = json.dumps(table, ensure_ascii=True, separators=(",", ":")) + "\n"
root = Path(__file__).resolve().parents[3]
for path in (
    "packages/contracts/resources/resume-unicode-14.json",
    "apps/agent/src/buildurprofile_agent/resources/canonical-resume/resume-unicode-14.json",
):
    (root / path).write_text(payload, encoding="ascii")
