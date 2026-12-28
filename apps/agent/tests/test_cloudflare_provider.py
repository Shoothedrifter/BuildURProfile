import base64
import hashlib
import io
import json
import subprocess
from email.parser import BytesParser
from email.policy import default
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image

from buildurprofile_agent.providers import create_image_provider
from buildurprofile_agent.providers.base import GeneratedImage
from buildurprofile_agent.providers.cloudflare_images import CloudflareImageProvider
from buildurprofile_agent.providers.openai_images import ImageProviderError, OpenAIImageProvider
from buildurprofile_agent.transport.node_api import Portrait


def png(size=(1024, 768)):
    output = io.BytesIO()
    Image.new("RGB", size, "purple").save(output, format="PNG")
    return output.getvalue()


def jpeg(size=(256, 256)):
    output = io.BytesIO()
    Image.new("RGB", size, "teal").save(output, format="JPEG")
    return output.getvalue()


@pytest.mark.asyncio
async def test_cloudflare_cutout_downloads_private_png_from_nested_result():
    cutout = io.BytesIO()
    Image.new("RGBA", (256, 256), (90, 40, 150, 0)).save(cutout, format="PNG")
    seen = []

    def respond(request):
        seen.append(request)
        if request.method == "POST":
            return httpx.Response(200, json={"success": True, "result": {
                "state": "Completed", "result": {"image": "https://images.bria.ai/cutout.png"}}})
        return httpx.Response(200, content=cutout.getvalue(), headers={"content-type": "image/png"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="private-token", http=http)
        result = await provider.cutout(GeneratedImage(png((256, 256))))
    assert result.mime == "image/png"
    assert result.bytes == cutout.getvalue()
    assert len(seen) == 2
    assert seen[0].url.path.endswith("/ai/run")
    assert b'"model":"bria/remove-background"' in seen[0].content
    submitted = json.loads(seen[0].content)["input"]["image"].split(",", 1)[1]
    with Image.open(io.BytesIO(base64.b64decode(submitted))) as source:
        assert source.size == (256, 256)


@pytest.mark.asyncio
async def test_cloudflare_cutout_rejects_untrusted_download_url():
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda _: httpx.Response(200, json={"result": {"state": "Completed", "result": {
            "image": "https://untrusted.example/cutout.png"}}}))) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="private-token", http=http)
        with pytest.raises(ImageProviderError) as caught:
            await provider.cutout(GeneratedImage(png((256, 256))))
    assert caught.value.code == "CUTOUT_UNAVAILABLE"


@pytest.mark.asyncio
async def test_cloudflare_cutout_reports_insufficient_gateway_balance():
    response = {"success": False, "errors": [{"code": 2021,
        "message": "Insufficient balance; add money to your gateway or use BYOK"}]}
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda _: httpx.Response(402, json=response))) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="private-token", http=http)
        with pytest.raises(ImageProviderError) as caught:
            await provider.cutout(GeneratedImage(png((256, 256))))
    assert caught.value.code == "CUTOUT_BILLING_REQUIRED"
    assert not caught.value.retryable



def parts(request):
    message = BytesParser(policy=default).parsebytes(
        b"Content-Type: " + request.headers["content-type"].encode() + b"\r\n\r\n" + request.content
    )
    return {part.get_param("name", header="content-disposition"): part for part in message.iter_parts()}


def test_provider_factory_selects_cloudflare_and_keeps_openai_optional():
    assert isinstance(create_image_provider("cloudflare"), CloudflareImageProvider)
    assert isinstance(create_image_provider("openai"), OpenAIImageProvider)
    with pytest.raises(ValueError, match="Unsupported IMAGE_PROVIDER"):
        create_image_provider("unknown")


@pytest.mark.asyncio
@pytest.mark.parametrize("version, cloudflare_hash, openai_hash", [
    # Prompt bytes from e954fb7 (v6 tasks) and bbbc751 (restored for new tasks).
    ("1.0.0", "37bb854420e23597e46e150cdce51b4068b0ee8fc341709f9991fb568c378d7a",
     "1f84b45bb882da361ce4a01b276f96cdae16cbee05df4d07a81f7bfbd417ecb1"),
    ("2.0.0", "3840b239b6c993ae543b7b2f46218db47eab30602c8acb4f49a5647e1035ee87",
     "c3143ca661f31dc7a564072515a5c3802121b341c283f068ac8352d8b68d9940"),
])
async def test_cyber_provider_requests_match_versioned_prompts(version, cloudflare_hash, openai_hash):
    script = """import {loadCyberAvatarRecipe, loadCyberAvatarRecipeV2} from './packages/skills/src/cyber-avatar.ts';
        const recipes = [loadCyberAvatarRecipe(), loadCyberAvatarRecipeV2()];
        console.log(JSON.stringify(recipes.find(recipe => recipe.version === process.argv[1])));"""
    root = Path(__file__).resolve().parents[3]
    recipe = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script, version], cwd=root))
    assert recipe["referencePaths"] == []
    portrait = Portrait(png((256, 256)), "image/png")
    output = base64.b64encode(portrait.bytes).decode()

    def cloudflare_edit(request):
        fields = parts(request)
        assert set(fields) == {"input_image_0", "prompt", "width", "height"}
        assert hashlib.sha256(fields["prompt"].get_payload(decode=True)).hexdigest() == cloudflare_hash
        return httpx.Response(200, json={"result": {"image": output}})

    async def openai_edit(**kwargs):
        assert len(kwargs["image"]) == 1
        assert hashlib.sha256(kwargs["prompt"].encode()).hexdigest() == openai_hash
        return SimpleNamespace(data=[SimpleNamespace(b64_json=output)])

    async with httpx.AsyncClient(transport=httpx.MockTransport(cloudflare_edit)) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="test-token", http=http)
        await provider.edit(portrait, recipe, task_id="cyber-prompt-test")
    client = SimpleNamespace(images=SimpleNamespace(edit=openai_edit))
    await OpenAIImageProvider(client=client).edit(portrait, recipe, task_id="cyber-prompt-test")


@pytest.mark.asyncio
async def test_openai_prompt_lets_style_recipe_choose_cropping_and_clothing():
    class FakeImages:
        prompt = ""

        async def edit(self, **kwargs):
            self.prompt = kwargs["prompt"]
            return SimpleNamespace(data=[SimpleNamespace(b64_json=base64.b64encode(png()).decode())])

    images = FakeImages()
    provider = OpenAIImageProvider(client=SimpleNamespace(images=images))
    await provider.edit(Portrait(png(), "image/png"), {
        "instructions": "remove shoulders and clothing; keep only the head on a yellow backdrop",
        "referenceImages": []
    }, task_id="task")
    assert "remove shoulders and clothing; keep only the head on a yellow backdrop" in images.prompt
    assert "Preserve face, pose, clothing" not in images.prompt


@pytest.mark.asyncio
async def test_cloudflare_sends_portrait_first_and_resizes_style_references():
    captured = []
    result_image = png((1024, 1024))

    def respond(request):
        captured.append(request)
        return httpx.Response(200, json={"success": True, "result": {
            "image": base64.b64encode(result_image).decode()}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="private-token", http=http)
        image = await provider.edit(Portrait(png(), "image/png"), {
            "instructions": "remove shoulders and clothing; keep only the head on a yellow backdrop", "localSummary": "yellow hair doodle",
            "referenceImages": [{"mime": "image/png", "dataBase64": base64.b64encode(png((800, 800))).decode()}]
        }, task_id="task")

    assert image.bytes == result_image
    assert image.mime == "image/png"
    assert len(captured) == 1
    request = captured[0]
    assert request.url.path == "/client/v4/accounts/" + "a" * 32 + "/ai/run/@cf/black-forest-labs/flux-2-klein-4b"
    assert request.headers["authorization"] == "Bearer private-token"
    fields = parts(request)
    assert set(fields) == {"prompt", "width", "height", "input_image_0", "input_image_1"}
    assert fields["width"].get_content().strip() == "1024"
    assert fields["height"].get_content().strip() == "1024"
    prompt = fields["prompt"].get_content()
    assert "Image 0 is the user's portrait" in prompt
    assert "remove shoulders and clothing; keep only the head on a yellow backdrop" in prompt
    assert "Preserve facial identity, pose, clothing" not in prompt
    for name in ("input_image_0", "input_image_1"):
        with Image.open(io.BytesIO(fields[name].get_payload(decode=True))) as source:
            assert max(source.size) < 512


@pytest.mark.asyncio
async def test_cloudflare_pixel_edit_preserves_identity_and_rejects_non_square_output():
    def respond(request):
        fields = parts(request)
        assert set(fields) == {"prompt", "width", "height", "input_image_0", "input_image_1"}
        prompt = fields["prompt"].get_content()
        assert "sole identity reference" in prompt and "square pixel bust" in prompt
        assert "Images 1 and 2" not in prompt
        return httpx.Response(200, json={"success": True, "result": {"image": base64.b64encode(png()).decode()}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="private-token", http=http)
        recipe = {"id": "pixel-halfbody-v1", "instructions": "square pixel bust",
                  "referenceImages": [{"mime": "image/png", "dataBase64": base64.b64encode(png((384, 384))).decode()}]}
        with pytest.raises(ImageProviderError) as error:
            await provider.edit(Portrait(png(), "image/png"), recipe, task_id="synthetic-task")
        assert error.value.code == "PIXEL_OUTPUT_INVALID"


@pytest.mark.asyncio
async def test_cloudflare_pixel_edit_reports_success_without_an_image_as_invalid():
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda _: httpx.Response(200, json={"success": True, "result": {}})
    )) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="private-token", http=http)
        with pytest.raises(ImageProviderError) as error:
            await provider.edit(Portrait(png(), "image/png"),
                                {"id": "pixel-halfbody-v1", "instructions": "square"}, task_id="synthetic-task")
        assert error.value.code == "PIXEL_OUTPUT_INVALID"
        assert error.value.retryable is False


@pytest.mark.asyncio
async def test_cloudflare_requires_account_and_token_before_request():
    provider = CloudflareImageProvider(account_id="", api_token="")
    with pytest.raises(ImageProviderError) as caught:
        await provider.edit(Portrait(png(), "image/png"), {"instructions": "draw", "referenceImages": []}, task_id="task")
    assert caught.value.code == "PROVIDER_UNAVAILABLE"


@pytest.mark.asyncio
async def test_cloudflare_rate_limit_is_retryable():
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(429))) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="private-token", http=http)
        with pytest.raises(ImageProviderError) as caught:
            await provider.edit(Portrait(png(), "image/png"), {"instructions": "draw", "referenceImages": []}, task_id="task")
    assert caught.value.code == "PROVIDER_RATE_LIMIT"
    assert caught.value.retryable


@pytest.mark.asyncio
async def test_cloudflare_converts_successful_jpeg_response_to_png_asset():
    encoded = base64.b64encode(jpeg()).decode()
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda _: httpx.Response(200, json={"success": True, "result": {"image": encoded}}))) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="private-token", http=http)
        result = await provider.edit(Portrait(png(), "image/png"),
                                     {"instructions": "draw", "referenceImages": []}, task_id="task")
    assert result.mime == "image/png"
    with Image.open(io.BytesIO(result.bytes)) as image:
        assert image.format == "PNG"
        assert image.size == (256, 256)


@pytest.mark.asyncio
async def test_cloudflare_invalid_success_payload_does_not_repeat_billable_call():
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda _: httpx.Response(200, json={"success": True, "result": {"image": "not-base64"}}))) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="private-token", http=http)
        with pytest.raises(ImageProviderError) as caught:
            await provider.edit(Portrait(png(), "image/png"),
                                {"instructions": "draw", "referenceImages": []}, task_id="task")
    assert caught.value.code == "PROVIDER_UNAVAILABLE"
    assert not caught.value.retryable


@pytest.mark.asyncio
async def test_cloudflare_rejects_invalid_credentials_without_suggesting_a_new_photo():
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(401))) as http:
        provider = CloudflareImageProvider(account_id="a" * 32, api_token="wrong-token", http=http)
        with pytest.raises(ImageProviderError) as caught:
            await provider.edit(Portrait(png(), "image/png"), {"instructions": "draw", "referenceImages": []}, task_id="task")
    assert caught.value.code == "PROVIDER_AUTH"
    assert not caught.value.retryable
