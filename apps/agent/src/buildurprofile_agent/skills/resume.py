"""Inject only user-confirmed resume content into the mapped design."""

import copy
import re

from ..contracts import DesignConfigV4


def short_labels(skills: list[str]) -> list[str]:
    return [match.group(1).strip() for item in skills
            if (match := re.match(r"^([^\n：:]{1,24})\s*[:：]", item))]


def compose_resume_v5(inputs: dict, _: dict) -> dict:
    config = copy.deepcopy(inputs['config'])
    config['content'] = copy.deepcopy(inputs['content'])
    config['marquee']['items'] = short_labels(config['content']['expertise']['skills'])
    return {'config': DesignConfigV4.model_validate(config).model_dump(exclude_none=True)}
