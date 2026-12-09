"""Application-owned Skills with explicit capability grants and licence policy."""

from __future__ import annotations

import asyncio
import inspect
import re
import time
from dataclasses import dataclass
from typing import Any, Callable

from .assessment import score_answers
from .design import style_to_config, template_to_config
from .resume import compose_resume, compose_resume_v3, compose_resume_v4, compose_resume_v5
from .avatar import generate_avatar, generate_cyber_avatar
from .pixel_avatar import generate_pixel_avatar
from .pixel_avatar_v2 import generate_clothed_pixel_avatar, generate_detailed_pixel_avatar, generate_layered_hair_pixel_avatar, generate_layered_pixel_avatar
from .artifact import verify_artifact, verify_artifact_v2, verify_artifact_v3, verify_artifact_v4
from .section_classifier import classify_sections
from .item_splitter import split_items
from .anchored_formatter import format_anchors, format_canonical, format_semantic
from .semantic_planner import plan_structure, plan_structure_grouped
from .structure_recovery import begin_structure_recovery, end_structure_recovery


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
        recovery,token=begin_structure_recovery() if skill_id=='resume.structure.v2' else (None,None)
        try:
            started = time.monotonic()
            result = skill.execute(inputs, {key: provided[key] for key in skill.capabilities})
            if inspect.isawaitable(result):
                if recovery is None:
                    result = await asyncio.wait_for(result, timeout=skill.timeout_seconds)
                else:
                    # Identify this registry's own deadline. External task
                    # cancellation and exceptions never activate recovery.
                    deadline=asyncio.timeout(skill.timeout_seconds)
                    try:
                        async with deadline:result=await result
                    except TimeoutError:
                        if deadline.expired() and recovery.get('result') is not None:return recovery['result']
                        raise
            elif time.monotonic() - started > skill.timeout_seconds:
                raise TimeoutError(f"Skill {skill_id} timed out")
            return result
        finally:
            if token is not None:end_structure_recovery(token)


def default_registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(Skill("assessment.score.v1", "1.0.0", frozenset(), True, 1.0,
                            lambda inputs, _: {"vector": score_answers(inputs["answers"])}))
    registry.register(Skill("design.map.v1", "1.0.0", frozenset(), True, 1.0,
                            lambda inputs, _: {"config": style_to_config(inputs["vector"], inputs["role"])}))
    registry.register(Skill("design.template.v1", "1.0.0", frozenset(), True, 1.0,
                            lambda inputs, _: {"config": template_to_config(inputs["templateId"], inputs["role"])}))
    registry.register(Skill("design.template.v2", "2.0.0", frozenset(), True, 1.0,
                            lambda inputs, _: {"config": template_to_config(inputs["templateId"], inputs["role"])}))
    registry.register(Skill("resume.compose.v2", "2.0.0", frozenset(), True, 1.0, compose_resume))
    registry.register(Skill("resume.compose.v3", "3.0.0", frozenset(), True, 1.0, compose_resume_v3))
    registry.register(Skill("resume.compose.v4", "4.0.0", frozenset(), True, 1.0, compose_resume_v4))
    registry.register(Skill("resume.compose.v5", "5.0.0", frozenset(), True, 1.0, compose_resume_v5))
    registry.register(Skill("artifact.qa.v2", "2.0.0", frozenset({"output_exists"}), True, 5.0, verify_artifact_v2))
    registry.register(Skill("artifact.qa.v3", "3.0.0", frozenset({"output_exists"}), True, 5.0, verify_artifact_v3))
    registry.register(Skill("artifact.qa.v4", "4.0.0", frozenset({"output_exists"}), True, 5.0, verify_artifact_v4))
    registry.register(Skill("avatar.wibi.v1", "1.0.0", frozenset({"read_portrait", "load_recipe", "existing_output",
        "store_output", "output_exists", "image_provider", "check_cancel"}), False, 30 * 60.0, generate_avatar))
    portrait_with_cutout = frozenset({"read_portrait", "load_recipe", "existing_output",
        "store_output", "store_cutout", "output_exists", "image_provider", "check_cancel"})
    registry.register(Skill("avatar.wibi.v2", "2.0.0", portrait_with_cutout, False, 30 * 60.0, generate_avatar))
    registry.register(Skill("avatar.cyber.v1", "1.0.0", portrait_with_cutout, True, 30 * 60.0, generate_cyber_avatar))
    registry.register(Skill("avatar.pixel.v1", "1.0.0", frozenset({"read_portrait", "load_recipe", "existing_output",
        "store_output", "output_exists", "image_provider", "check_cancel"}), False, 200.0, generate_pixel_avatar))
    layered_avatar = frozenset({"read_portrait", "classify_portrait", "compose_layers",
        "read_output_status", "store_output", "output_exists", "check_cancel"})
    registry.register(Skill("avatar.pixel.v2", "2.0.0", layered_avatar, False, 35.0, generate_layered_pixel_avatar))
    registry.register(Skill("avatar.pixel.v3", "3.0.0", layered_avatar, False, 35.0, generate_detailed_pixel_avatar))
    registry.register(Skill("avatar.pixel.v4", "4.0.0", layered_avatar, False, 35.0, generate_layered_hair_pixel_avatar))
    registry.register(Skill("avatar.pixel.v5", "5.0.0", layered_avatar, False, 35.0, generate_clothed_pixel_avatar))
    registry.register(Skill("artifact.qa.v1", "1.0.0", frozenset({"output_exists"}), True, 5.0, verify_artifact))
    registry.register(Skill("resume.sections.v1", "1.0.0", frozenset({"text_model"}), True, 120.0,
                            lambda inputs, grants: classify_sections(inputs["source"], grants["text_model"])))
    registry.register(Skill("resume.items.v1", "1.0.0", frozenset({"text_model"}), True, 120.0,
                            lambda inputs, grants: split_items(inputs["source"], inputs["classified"],
                                                                grants["text_model"])))
    registry.register(Skill("resume.format.v1", "1.0.0", frozenset({"text_model"}), True, 120.0,
                            lambda inputs, grants: format_anchors(inputs["source"], inputs["anchors"],
                                                                    grants["text_model"])))
    registry.register(Skill("resume.format.v2", "2.0.0", frozenset({"text_model"}), True, 120.0,
                            lambda inputs, grants: format_anchors(inputs["source"], inputs["anchors"],
                                                                    grants["text_model"])))
    registry.register(Skill("resume.format.v3", "3.0.0", frozenset({"text_model"}), True, 120.0,
                            lambda inputs, grants: format_canonical(inputs["source"], inputs["anchors"],
                                                                    grants["text_model"])))
    registry.register(Skill("resume.structure.v1", "1.0.0", frozenset({"text_model"}), True, 60.0, plan_structure))
    registry.register(Skill("resume.structure.v2", "2.0.0", frozenset({"text_model"}), True, 60.0, plan_structure_grouped))
    registry.register(Skill("resume.format.v4", "4.0.0", frozenset({"text_model"}), True, 120.0,
                            lambda inputs, grants: format_semantic(inputs["source"], inputs["anchors"],
                                                                   grants["text_model"])))
    return registry
