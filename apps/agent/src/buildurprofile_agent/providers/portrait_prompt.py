"""Build the provider-specific prompt for a versioned portrait recipe."""

from typing import Literal

from .base import ImageProviderError


CYBER_STYLE_ID = "cyber-lofi-print-v1"
CLASSIC_CYBER_RECIPE_VERSION = "2.0.0"


def portrait_edit_prompt(recipe: dict, *, provider: Literal["cloudflare", "openai"]) -> str:
    instructions = recipe.get("instructions")
    summary = recipe.get("localSummary", "")
    if not isinstance(instructions, str) or not instructions or len(instructions) > 30_000:
        raise ImageProviderError("STYLE_UNAVAILABLE")

    reference_count = len(recipe.get("referenceImages", []))
    # The selected classic prompt included the reference note even with zero reference files.
    classic = recipe.get("id") == CYBER_STYLE_ID and recipe.get("version") == CLASSIC_CYBER_RECIPE_VERSION
    if provider == "cloudflare":
        portrait_index = 0
        reference_note = {
            1: "Image 1 is a style reference only; do not copy its person or props. ",
            2: "Images 1 and 2 are style references only; do not copy their people or objects. ",
        }.get(2 if classic else reference_count, "")
    else:
        portrait_index = 1
        reference_note = (
            "Other images are style references only; do not copy their people or objects. "
            if classic or reference_count else ""
        )
    return (
        f"Image {portrait_index} is the user's portrait and the sole identity reference. Preserve facial identity, "
        "expression, head angle, existing accessories and number of people. Follow the style instructions "
        "for cropping, clothing visibility, hair treatment and background. "
        f"{reference_note}Create one square portfolio hero image "
        "without text, watermark, collage or split screen.\n\n"
        f"Style summary:\n{summary}\n\nFull style instructions:\n{instructions}"
    )
