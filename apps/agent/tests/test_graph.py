import asyncio
import base64
import io
import json
import random
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest
from langgraph.checkpoint.memory import MemorySaver
from PIL import Image

from buildurprofile_agent.graph import build_generation_graph, task_input
from buildurprofile_agent.skills.avatar import compact_generated_image, valid_cutout
from buildurprofile_agent.providers.openai_images import GeneratedImage
from buildurprofile_agent.providers.base import ImageProviderError
from buildurprofile_agent.skills.registry import default_registry
from buildurprofile_agent.transport.node_api import AgentTask, CancelRequested, Portrait
from buildurprofile_agent.worker import process_task


FIXTURE = Path(__file__).resolve().parents[3] / "packages/contracts/fixtures/agent-golden.v1.json"
GOLDEN = json.loads((FIXTURE.parent / "agent-golden.v3.json").read_text())


def png() -> bytes:
    stream = io.BytesIO()
    Image.new("RGB", (256, 256), (240, 210, 190)).save(stream, format="PNG")
    return stream.getvalue()


class FakeClient:
    def __init__(self):
        self.asset_id = None
        self.completed = None
        self.failed = None
        self.cancelled = False
        self.writes = 0
        self.stored_image = None
        self.cutout_image = None

    async def check_cancel(self, task):
        if self.cancelled:
            raise CancelRequested("cancelled")

    async def portrait(self, task):
        return Portrait(png(), "image/png")

    async def recipe(self, task):
        return {"id": task.style_id, "version": "1.0.0", "license":
                "BuildURProfile", "instructions": "flat anime",
                "referenceImages": [{"mime": "image/png", "dataBase64": base64.b64encode(png()).decode()}]}

    async def output(self, task):
        return {"assetId": self.asset_id, "exists": self.asset_id is not None}

    async def store_output(self, task, image):
        self.writes += 1
        self.stored_image = image
        self.asset_id = str(uuid4())
        return self.asset_id

    async def store_cutout(self, task, image):
        self.cutout_image = image
        return str(uuid4())

    async def complete(self, task, config):
        self.completed = config
        return True

    async def fail(self, task, code, *, retryable):
        self.failed = (code, retryable)
        return True

    async def ack_cancel(self, task):
        self.cancelled = True
        return True


class FakeProvider:
    def __init__(self, image=None):
        self.calls = 0
        self.image = image or GeneratedImage(png())

    async def edit(self, portrait, recipe, *, task_id):
        self.calls += 1
        return self.image

    async def cutout(self, image):
        layer = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
        for y in range(32, 256):
            for x in range(48, 208):
                layer.putpixel((x, y), (120, 30, 200, 255))
        stream = io.BytesIO()
        layer.save(stream, format="PNG")
        return GeneratedImage(stream.getvalue())


def noisy_png() -> bytes:
    stream = io.BytesIO()
    pixels = random.Random(42).randbytes(1024 * 1024 * 3)
    Image.frombytes("RGB", (1024, 1024), pixels).save(stream, format="PNG")
    return stream.getvalue()


def test_cutout_quality_rejects_opaque_image_and_compression_preserves_alpha():
    assert valid_cutout(GeneratedImage(png())) is False
    layer = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    for y in range(64, 512):
        for x in range(96, 416):
            layer.putpixel((x, y), (120, 30, 200, 255))
    stream = io.BytesIO()
    layer.save(stream, format="PNG")
    cutout = GeneratedImage(stream.getvalue())
    assert valid_cutout(cutout) is True
    with Image.open(io.BytesIO(compact_generated_image(cutout).bytes)) as saved:
        assert saved.getchannel("A").getpixel((0, 0)) == 0


def test_cutout_quality_accepts_a_person_whose_clothing_reaches_bottom_corners():
    layer = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    layer.paste((120, 30, 200, 255), (96, 64, 416, 256))
    layer.paste((120, 30, 200, 255), (0, 256, 512, 512))
    stream = io.BytesIO()
    layer.save(stream, format="PNG")
    assert valid_cutout(GeneratedImage(stream.getvalue())) is True


def test_cutout_quality_accepts_close_crop_with_hat_touching_top_corner():
    # A close portrait may fill 91% of the frame and touch a top corner.
    layer = Image.new("RGBA", (256, 256), (120, 30, 200, 255))
    for y in range(256):
        for x in range(24):
            layer.putpixel((x, y), (0, 0, 0, 0))
    stream = io.BytesIO()
    layer.save(stream, format="PNG")
    assert valid_cutout(GeneratedImage(stream.getvalue())) is True


def test_cutout_quality_rejects_single_transparent_pixel_and_empty_subject():
    layer = Image.new("RGBA", (256, 256), (120, 30, 200, 255))
    layer.putpixel((0, 0), (0, 0, 0, 0))
    for candidate in (layer, Image.new("RGBA", (256, 256), (0, 0, 0, 0))):
        stream = io.BytesIO()
        candidate.save(stream, format="PNG")
        assert valid_cutout(GeneratedImage(stream.getvalue())) is False


def task(*, portrait=False):
    return AgentTask(str(uuid4()), str(uuid4()), "python-agent-v6" if portrait else "python-agent-v12", None,
                     {**GOLDEN["expected"]["config"], "templateId": "cyber-creator-v1"} if portrait else None,
                     str(uuid4()) if portrait else None, "cyber-lofi-print-v1" if portrait else None, None)


@pytest.mark.asyncio
async def test_avatar_skill_compacts_large_generated_image_before_storage():
    client = FakeClient()
    provider = FakeProvider(GeneratedImage(noisy_png()))
    item = task(portrait=True)
    graph = build_generation_graph(item, client, provider, default_registry(), checkpointer=MemorySaver())
    await graph.ainvoke(task_input(item), config={"configurable": {"thread_id": item.id}})
    assert client.stored_image.mime == "image/webp"
    assert len(client.stored_image.bytes) <= 600_000
    with Image.open(io.BytesIO(client.stored_image.bytes)) as image:
        assert image.size[0] >= 512 and image.size[1] >= 512


@pytest.mark.asyncio
async def test_worker_acknowledges_cancellation_before_side_effect():
    client = FakeClient()
    client.cancelled = True
    item = task(portrait=True)
    await process_task(item, client, FakeProvider(), default_registry(), MemorySaver())
    assert client.completed is None and client.writes == 0 and client.failed is None

@pytest.mark.asyncio
async def test_v12_generates_selected_template_without_assessment():
    from dataclasses import replace
    golden = json.loads((FIXTURE.parent / 'agent-golden.v3.json').read_text())
    brief = {"role": golden["input"]["role"], "content": golden["input"]["content"],
             "templateId": "cyber-creator-v1"}
    item = replace(task(), workflow_version='python-agent-v12', brief=brief)
    state = await build_generation_graph(item, FakeClient(), FakeProvider(), default_registry()).ainvoke(task_input(item))
    assert state['config']['templateId'] == 'cyber-creator-v1'
    assert state['config']['skin'] == 'dark-tech'
    assert state['config']['content'] == brief['content']
    assert state['skill_plan'] == ['design.template.v2', 'resume.compose.v5', 'artifact.qa.v4']


@pytest.mark.asyncio
async def test_v12_pixel_world_runs_without_portrait():
    from dataclasses import replace
    golden = json.loads((FIXTURE.parent / "agent-golden.v3.json").read_text())
    brief = {"role": golden["input"]["role"], "content": golden["input"]["content"], "templateId": "pixel-world-v1"}
    item = replace(task(), workflow_version="python-agent-v12", brief=brief)
    provider = FakeProvider()
    result = await build_generation_graph(item, FakeClient(), provider, default_registry()).ainvoke(task_input(item))
    assert result["qa"] is True
    assert result["config"]["templateId"] == "pixel-world-v1"
    assert result["config"]["content"] == brief["content"]
    assert result["output_asset_id"] is None and provider.calls == 0
    assert result["skill_plan"] == ["design.template.v2", "resume.compose.v5", "artifact.qa.v4"]


def layered_pixel_task():
    golden = json.loads((FIXTURE.parent / "agent-golden.v3.json").read_text())
    return replace(task(portrait=True), workflow_version="python-agent-v11", brief=None,
                   config={**golden["expected"]["config"], "templateId": "pixel-world-v1"}, style_id="pixel-halfbody-v1")


@pytest.mark.asyncio
async def test_layered_avatar_accepts_only_a_pixel_portrait_with_existing_config():
    item = layered_pixel_task()
    invalid = [replace(item, portrait_asset_id=None, style_id=None),
               replace(item, config={**item.config, "templateId": "cyber-creator-v1"}),
               replace(item, config=None, brief={"templateId": "pixel-world-v1"}),
               replace(item, style_id="lofi-print-anime")]
    for candidate in invalid:
        client = FakeClient()
        await process_task(candidate, client, FakeProvider(), default_registry(), MemorySaver())
        assert client.failed == ("INVALID_BRIEF", False)
        assert client.writes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("exists", [True, False])
async def test_layered_avatar_reuses_candidate_or_fails_expired_without_reading_photo(exists):
    class CachedClient(FakeClient):
        async def output(self, task):
            return {"assetId": "known-candidate", "exists": exists}

        async def portrait(self, task):
            pytest.fail("a task with an attached output must not read or reclassify its photo")

    item = layered_pixel_task()
    client = CachedClient()
    await process_task(item, client, FakeProvider(), default_registry(), MemorySaver())
    assert client.writes == 0
    assert client.completed == (item.config if exists else None)
    assert client.failed == (None if exists else ("PIXEL_CANDIDATE_EXPIRED", False))


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [True, False])
async def test_v11_stops_after_classification_if_cancelled_or_no_supported_changes(cancel):
    from buildurprofile_agent.contracts import PixelAvatarTraitsV4

    client = FakeClient()

    class Vision:
        async def classify(self, portrait):
            assert portrait.mime == "image/png"
            client.cancelled = cancel
            return PixelAvatarTraitsV4(subject="usable", hair_length="short", hair_tie="loose", bangs="unknown", hair_layers="unknown",
                                     clothing_color="unknown", hair_color="dark", glasses="none", headwear="none", earwear="none", neckwear="none")

    await process_task(layered_pixel_task(), client, FakeProvider(), default_registry(), MemorySaver(), pixel_clothing_vision=Vision())
    assert client.writes == 0 and client.completed is None
    assert client.failed == (None if cancel else ("PIXEL_NO_SUPPORTED_TRAITS", False))


@pytest.mark.asyncio
@pytest.mark.parametrize("subject", ["multiple_people", "no_person", "unclear"])
async def test_v11_unusable_photo_has_no_candidate(subject):
    from buildurprofile_agent.contracts import PixelAvatarTraitsV4

    class Vision:
        async def classify(self, portrait):
            return PixelAvatarTraitsV4(subject=subject, hair_length="long", hair_tie="loose", bangs="unknown", hair_layers="unknown",
                                     clothing_color="unknown", hair_color="brown", glasses="frames", headwear="unknown", earwear="unknown", neckwear="unknown")

    client = FakeClient()
    await process_task(layered_pixel_task(), client, FakeProvider(), default_registry(), MemorySaver(), pixel_clothing_vision=Vision())
    assert client.writes == 0 and client.completed is None
    assert client.failed == ("PIXEL_PHOTO_UNCLEAR", False)


@pytest.mark.asyncio
@pytest.mark.parametrize("workflow,skill_id,version,commercial", [
    ("python-agent-v6", "avatar.cyber.v1", "1.0.0", True),
    ("python-agent-v13", "avatar.cyber.v2", "2.0.0", False),
])
async def test_cyber_portrait_uses_pinned_recipe_and_preserves_config(workflow, skill_id, version, commercial):
    golden = json.loads((FIXTURE.parent / "agent-golden.v3.json").read_text())
    config = {**golden["expected"]["config"], "templateId": "cyber-creator-v1"}
    item = replace(task(portrait=True), workflow_version=workflow, brief=None,
                   config=config, style_id="cyber-lofi-print-v1")

    class CyberClient(FakeClient):
        async def recipe(self, task):
            return {"id": task.style_id, "version": version, "instructions": "lo-fi square portrait"}

    client = CyberClient()
    registry = default_registry()
    state = await build_generation_graph(item, client, FakeProvider(), registry).ainvoke(task_input(item))
    assert state["skill_plan"] == [skill_id, "artifact.qa.v4"]
    assert state["skill_versions"][skill_id] == version
    assert state["recipe_version"] == version
    assert registry.describe(skill_id)["commercialAllowed"] is commercial
    assert state["config"] == config
    assert state["output_asset_id"] == client.asset_id
    assert client.cutout_image is not None


@pytest.mark.asyncio
@pytest.mark.parametrize("workflow,version,references", [
    ("python-agent-v6", "2.0.0", []),
    ("python-agent-v13", "1.0.0", []),
    ("python-agent-v13", "2.0.0", [{}]),
])
async def test_cyber_portrait_rejects_mismatched_recipe_before_model_call(workflow, version, references):
    class MismatchedClient(FakeClient):
        async def recipe(self, task):
            return {"id": task.style_id, "version": version, "referenceImages": references}

    item = replace(task(portrait=True), workflow_version=workflow)
    client, provider = MismatchedClient(), FakeProvider()
    graph = build_generation_graph(item, client, provider, default_registry())
    with pytest.raises(ImageProviderError, match="STYLE_UNAVAILABLE"):
        await graph.ainvoke(task_input(item))
    assert provider.calls == client.writes == 0


@pytest.mark.asyncio
async def test_v6_cutout_failure_keeps_original_artwork_and_reports_reason(caplog):
    class FailingCutout(FakeProvider):
        async def cutout(self, image):
            raise ImageProviderError("CUTOUT_BILLING_REQUIRED")

    item = task(portrait=True)
    client = FakeClient()
    state = await build_generation_graph(item, client, FailingCutout(), default_registry()).ainvoke(task_input(item))
    assert state['qa'] is True
    assert state['output_asset_id'] == client.asset_id
    assert client.cutout_image is None
    assert any(record.message == "avatar_cutout_skipped" and
               record.agent_fields == {"task_id": item.id, "code": "CUTOUT_BILLING_REQUIRED"}
               for record in caplog.records)
