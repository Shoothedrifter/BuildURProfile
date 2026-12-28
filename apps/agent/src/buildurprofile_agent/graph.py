"""Versioned LangGraph workflow for confirmed profile generation."""

from __future__ import annotations

import asyncio
from typing import Any, NotRequired, TypedDict

import httpx
from langgraph.graph import END, START, StateGraph

from . import BASE_WORKFLOW, CYBER_AVATAR_WORKFLOW, LEGACY_CYBER_AVATAR_WORKFLOW, PIXEL_CLOTHING_WORKFLOW
from .contracts import DesignConfigV4, GenerationBriefV4, PixelAvatarTraitsV4
from .providers.base import GeneratedImage, ImageProviderError
from .providers.portrait_prompt import CYBER_STYLE_ID
from .skills.pixel_avatar_v2 import STYLE_ID as PIXEL_STYLE_ID
from .skills.registry import SkillRegistry
from .transport.node_api import AgentTask, NodeAgentClient, Portrait


AVATAR_SKILLS = {
    LEGACY_CYBER_AVATAR_WORKFLOW: "avatar.cyber.v1",
    CYBER_AVATAR_WORKFLOW: "avatar.cyber.v2",
    PIXEL_CLOTHING_WORKFLOW: "avatar.pixel.v5",
}
SUPPORTED_WORKFLOWS = (BASE_WORKFLOW, *AVATAR_SKILLS)
BASE_TEMPLATES = {"cyber-creator-v1", "pixel-world-v1", "warm-macaron-v1"}
QA_SKILL = "artifact.qa.v4"


class GenerationState(TypedDict):
    task_id: str
    workflow_version: str
    brief: dict | None
    config: dict | None
    portrait_asset_id: str | None
    style_id: str | None
    output_asset_id: str | None
    skill_plan: NotRequired[list[str]]
    skill_versions: NotRequired[dict[str, str]]
    recipe_version: NotRequired[str]
    qa: NotRequired[bool]


def task_input(task: AgentTask) -> GenerationState:
    return {"task_id": task.id, "workflow_version": task.workflow_version,
            "brief": task.brief, "config": task.config,
            "portrait_asset_id": task.portrait_asset_id, "style_id": task.style_id,
            "output_asset_id": task.output_asset_id}


def render_clothed_pixel_layers(traits: PixelAvatarTraitsV4) -> GeneratedImage:
    from .skills.pixel_avatar_clothing import render_clothed_pixel_avatar

    image = render_clothed_pixel_avatar(traits)
    if image is None:
        raise ImageProviderError("PIXEL_NO_SUPPORTED_TRAITS")
    return image


def build_generation_graph(task: AgentTask, client: NodeAgentClient, provider: Any,
                           registry: SkillRegistry, *, checkpointer: Any = None,
                           pixel_clothing_vision: Any = None) -> Any:
    base = task.workflow_version == BASE_WORKFLOW
    pixel = task.workflow_version == PIXEL_CLOTHING_WORKFLOW

    async def run_skill(skill_id: str, inputs: dict, state: GenerationState,
                        grants: dict | None = None) -> Any:
        descriptor = registry.describe(skill_id)
        if state["skill_versions"].get(skill_id) != descriptor["version"]:
            raise ValueError("SKILL_VERSION_MISMATCH")
        return await registry.run(skill_id, inputs, grants=grants, usage="preview",
                                  expected_version=descriptor["version"])

    async def validate(state: GenerationState) -> dict:
        await client.check_cancel(task)
        if state["workflow_version"] not in SUPPORTED_WORKFLOWS or not state["task_id"]:
            raise ValueError("SKILL_VERSION_MISMATCH")
        if base:
            if not state["brief"] or state["config"] is not None or state["portrait_asset_id"] or state["style_id"]:
                raise ValueError("INVALID_BRIEF")
            brief = GenerationBriefV4.model_validate(state["brief"])
            if brief.templateId not in BASE_TEMPLATES:
                raise ValueError("INVALID_BRIEF")
            return {"brief": brief.model_dump(exclude_none=True)}
        if state["brief"] is not None or not state["config"] or not state["portrait_asset_id"]:
            raise ValueError("INVALID_BRIEF")
        config = DesignConfigV4.model_validate(state["config"])
        expected_template, expected_style = ("pixel-world-v1", PIXEL_STYLE_ID) if pixel else ("cyber-creator-v1", CYBER_STYLE_ID)
        if config.templateId != expected_template or state["style_id"] != expected_style:
            raise ValueError("INVALID_BRIEF")
        return {"config": config.model_dump(exclude_none=True)}

    def plan(state: GenerationState) -> dict:
        skills = ["design.template.v2", "resume.compose.v5"] if base else [AVATAR_SKILLS[task.workflow_version]]
        skills.append(QA_SKILL)
        return {"skill_plan": skills,
                "skill_versions": {skill_id: registry.describe(skill_id)["version"] for skill_id in skills}}

    async def map_design(state: GenerationState) -> dict:
        brief = state["brief"]
        result = await run_skill("design.template.v2", {"templateId": brief["templateId"], "role": brief["role"]}, state)
        return {"config": result["config"]}

    async def compose(state: GenerationState) -> dict:
        result = await run_skill("resume.compose.v5", {"config": state["config"], "content": state["brief"]["content"]}, state)
        return {"config": result["config"]}

    async def avatar(state: GenerationState) -> dict:
        async def read_portrait() -> Portrait:
            try:
                return await client.portrait(task)
            except httpx.HTTPStatusError as error:
                if pixel and error.response.status_code == 404:
                    raise ImageProviderError("PIXEL_PHOTO_EXPIRED") from None
                raise

        async def existing() -> str | None:
            status = await client.output(task)
            return status.get("assetId") if status.get("exists") else None

        async def output_exists(asset_id: str) -> bool:
            status = await client.output(task)
            return status.get("assetId") == asset_id and bool(status.get("exists"))

        grants: dict[str, Any] = {"read_portrait": read_portrait,
                  "store_output": lambda image: client.store_output(task, image),
                  "output_exists": output_exists,
                  "check_cancel": lambda: client.check_cancel(task)}
        if pixel:
            grants.update({"read_output_status": lambda: client.output(task),
                           "classify_portrait": pixel_clothing_vision.classify if pixel_clothing_vision is not None else None,
                           "compose_layers": lambda traits: asyncio.to_thread(render_clothed_pixel_layers, traits)})
        else:
            grants.update({"load_recipe": lambda: client.recipe(task), "existing_output": existing,
                           "image_provider": provider})
            grants["store_cutout"] = lambda image: client.store_cutout(task, image)
        try:
            result = await run_skill(AVATAR_SKILLS[task.workflow_version],
                                     {"taskId": task.id, "styleId": task.style_id}, state, grants)
        except TimeoutError:
            if pixel:
                raise ImageProviderError("PROVIDER_TIMEOUT") from None
            raise
        return {"output_asset_id": result["outputAssetId"],
                "recipe_version": result["recipeVersion"]}

    async def qa(state: GenerationState) -> dict:
        await client.check_cancel(task)
        async def output_exists(asset_id: str) -> bool:
            status = await client.output(task)
            return status.get("assetId") == asset_id and bool(status.get("exists"))
        DesignConfigV4.model_validate(state["config"])
        if base and state["config"]["content"] != state["brief"]["content"]:
            raise ValueError("Confirmed content was changed")
        result = await run_skill(QA_SKILL, {"config": state["config"],
                                               "portraitAssetId": state["portrait_asset_id"],
                                               "styleId": state["style_id"],
                                               "outputAssetId": state["output_asset_id"]}, state,
                                 {"output_exists": output_exists})
        return {"qa": bool(result["ok"])}

    graph = StateGraph(GenerationState)
    graph.add_node("validate", validate)
    graph.add_node("plan", plan)
    graph.add_node("qa", qa)
    graph.add_edge(START, "validate")
    graph.add_edge("validate", "plan")
    if base:
        graph.add_node("map_design", map_design)
        graph.add_node("compose", compose)
        graph.add_edge("plan", "map_design")
        graph.add_edge("map_design", "compose")
        graph.add_edge("compose", "qa")
    else:
        graph.add_node("avatar", avatar)
        graph.add_edge("plan", "avatar")
        graph.add_edge("avatar", "qa")
    graph.add_edge("qa", END)
    return graph.compile(checkpointer=checkpointer)
