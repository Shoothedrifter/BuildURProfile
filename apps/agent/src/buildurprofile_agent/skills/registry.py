"""Application-owned Skills with explicit capability grants and licence policy."""

from __future__ import annotations

import asyncio
import inspect
import re
import time
from dataclasses import dataclass
from functools import partial
from typing import Any, Callable

from .design import template_to_config
from .resume import compose_resume_v5
from .avatar import generate_cyber_avatar
from ..providers.portrait_prompt import CLASSIC_CYBER_RECIPE_VERSION
from .pixel_avatar_v2 import generate_clothed_pixel_avatar
from .artifact import verify_artifact_v4
from ..resume_dual.formatting import optimize_resume_entries


KNOWN_CAPABILITIES = frozenset({
    "read_portrait", "load_recipe", "existing_output", "store_output", "store_cutout", "output_exists",
    "image_provider", "check_cancel", "text_model", "classify_portrait", "compose_layers", "read_output_status",
})


@dataclass(frozen=True)
class Skill:
    id: str
    version: str
    capabilities: frozenset[str]
    commercial_allowed: bool
    timeout_seconds: float
    execute: Callable[[dict, dict[str, Any]], Any]


class SkillRegistry:
    def __init__(self) -> None:
        self._skills: dict[str, Skill] = {}

    def register(self, skill: Skill) -> None:
        if not re.fullmatch(r"[a-z][a-z0-9.-]+\.v\d+", skill.id):
            raise ValueError("Invalid Skill ID")
        if skill.id in self._skills or not skill.version or skill.timeout_seconds <= 0:
            raise ValueError("Duplicate or invalid Skill")
        if not skill.capabilities <= KNOWN_CAPABILITIES:
            raise ValueError("Skill requests unapproved capabilities")
        self._skills[skill.id] = skill

    def describe(self, skill_id: str) -> dict:
        skill = self._skills[skill_id]
        return {"id": skill.id, "version": skill.version, "capabilities": sorted(skill.capabilities),
                "commercialAllowed": skill.commercial_allowed, "timeoutSeconds": skill.timeout_seconds}

    async def run(self, skill_id: str, inputs: dict, *, grants: dict[str, Any] | None = None,
                  usage: str = "preview", expected_version: str | None = None) -> Any:
        skill = self._skills[skill_id]
        if expected_version is not None and expected_version != skill.version:
            raise ValueError(f"Skill {skill_id} version mismatch")
        if usage == "commercial" and not skill.commercial_allowed:
            raise PermissionError(f"Skill {skill_id} requires commercial authorization")
        provided = grants or {}
        if set(provided) != skill.capabilities:
            raise PermissionError(f"Skill {skill_id} received incorrect capabilities")
        started = time.monotonic()
        result = skill.execute(inputs, {key: provided[key] for key in skill.capabilities})
        if inspect.isawaitable(result):
            result = await asyncio.wait_for(result, timeout=skill.timeout_seconds)
        elif time.monotonic() - started > skill.timeout_seconds:
            raise TimeoutError(f"Skill {skill_id} timed out")
        return result


def default_registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(Skill("design.template.v2", "2.0.0", frozenset(), True, 1.0,
                            lambda inputs, _: {"config": template_to_config(inputs["templateId"], inputs["role"])}))
    registry.register(Skill("resume.compose.v5", "5.0.0", frozenset(), True, 1.0, compose_resume_v5))
    registry.register(Skill("artifact.qa.v4", "4.0.0", frozenset({"output_exists"}), True, 5.0, verify_artifact_v4))
    portrait_with_cutout = frozenset({"read_portrait", "load_recipe", "existing_output",
        "store_output", "store_cutout", "output_exists", "image_provider", "check_cancel"})
    registry.register(Skill("avatar.cyber.v1", "1.0.0", portrait_with_cutout, True, 30 * 60.0, generate_cyber_avatar))
    registry.register(Skill("avatar.cyber.v2", "2.0.0", portrait_with_cutout, False, 30 * 60.0,
                            partial(generate_cyber_avatar, recipe_version=CLASSIC_CYBER_RECIPE_VERSION)))
    layered_avatar = frozenset({"read_portrait", "classify_portrait", "compose_layers",
        "read_output_status", "store_output", "output_exists", "check_cancel"})
    registry.register(Skill("avatar.pixel.v5", "5.0.0", layered_avatar, False, 35.0, generate_clothed_pixel_avatar))
    registry.register(Skill("resume.format.v5", "5.0.0", frozenset({"text_model"}), True, 120.0,
                            lambda inputs, grants: optimize_resume_entries(
                                inputs["anchors"], grants["text_model"], completed=inputs["completed"],
                                task_id=inputs["task_id"])))
    return registry
