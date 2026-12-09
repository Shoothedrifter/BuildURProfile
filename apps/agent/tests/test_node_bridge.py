"""Actual Node HTTP lease → Python LangGraph → Node completion contract."""

import asyncio
import base64
import io
import json
import os
from pathlib import Path
import subprocess

import pytest
from langgraph.checkpoint.memory import MemorySaver
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg import AsyncConnection, sql
from uuid import uuid4
from contextlib import asynccontextmanager
from buildurprofile_agent.server import checkpoint_pool
from PIL import Image

from buildurprofile_agent.skills.registry import default_registry
from buildurprofile_agent.transport.node_api import NodeAgentClient
from buildurprofile_agent.worker import process_task, process_resume_task


ROOT = Path(__file__).resolve().parents[3]


@pytest.mark.asyncio
@pytest.mark.parametrize("template_id,photo", [
    ("cyber-creator-v1", False), ("pixel-world-v1", False),
    ("warm-macaron-v1", False), ("warm-macaron-v1", True),
])
async def test_current_http_creation_runs_graph_and_keeps_selected_template(template_id, photo):
    import httpx

    token = "d" * 64
    proc = subprocess.Popen(["node", "apps/agent/tests/fixtures/current-generation-bridge.mjs"], cwd=ROOT,
                            env={**os.environ, "AGENT_SERVICE_TOKEN": token},
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        endpoint = json.loads(await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline), timeout=15))
        async with httpx.AsyncClient(base_url=endpoint["baseUrl"], trust_env=False,
                                     headers={"cookie": endpoint["cookie"], "x-csrf-token": endpoint["csrfToken"]}) as http:
            retired = await http.post("/api/generations", json={"brief": {}, "idempotencyKey": "retired"})
            assert retired.status_code == 410
            assert retired.json()["errorCode"] == "LEGACY_GENERATION_RETIRED"
            request = dict(resumeId=endpoint["resumeId"], revision=1, role="frontend-creative-developer",
                           templateId=template_id, idempotencyKey="current-graph")
            if photo:
                photo_bytes = io.BytesIO()
                Image.new("RGB", (256, 256), (240, 210, 190)).save(photo_bytes, format="PNG")
                uploaded = await http.post("/api/portraits", json={"dataUrl": "data:image/png;base64," +
                    base64.b64encode(photo_bytes.getvalue()).decode()})
                assert uploaded.status_code == 201
                request["photoAssetId"] = uploaded.json()["id"]
            queued = await http.post("/api/generations", json=request)
            assert queued.status_code == 201
            task_id = queued.json()["id"]
            client = NodeAgentClient(endpoint["baseUrl"], token)
            try:
                task = await client.lease("current_template_worker")
                assert task and task.id == task_id
                assert task.workflow_version == "python-agent-v12"
                assert task.brief["templateId"] == template_id
                assert "answers" not in task.brief
                # No provider is available: the no-photo graph and direct macaron
                # photo must never make an image-provider request.
                await process_task(task, client, object(), default_registry(), MemorySaver(), "current_template_worker")
            finally:
                await client.close()
            result = (await http.get("/api/generations/" + task_id)).json()
            assert result["status"] == "SUCCEEDED"
            assert result["config"]["templateId"] == template_id
            assert result["config"]["content"]["resume"]["version"] == "resume-v3"
            assert result["config"]["content"]["profile"]["name"] == "合成用户"
            assert "秘密电话" not in json.dumps(result["config"], ensure_ascii=False)
            assert "sourceRefs" not in result["config"]["content"]
            project = (await http.get("/api/projects/" + result["projectId"])).json()
            assert project["id"] == result["projectId"]
            assert project["config"]["templateId"] == template_id
            if photo:
                assert project["config"]["heroPhoto"]["assetUrl"].startswith("data:image/png;base64,")
    finally:
        proc.terminate()
        try:
            await asyncio.wait_for(asyncio.to_thread(proc.wait), timeout=10)
        except asyncio.TimeoutError:
            proc.kill()
            await asyncio.to_thread(proc.wait)


@asynccontextmanager
async def postgres_checkpoints():
    dsn = os.environ["TEST_DATABASE_URL"]
    schema = "bup_test_checkpoint_" + uuid4().hex
    try:
        async with checkpoint_pool(dsn, schema) as pool:
            yield AsyncPostgresSaver(pool)
    finally:
        async with await AsyncConnection.connect(dsn, autocommit=True) as connection:
            await connection.execute(sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(sql.Identifier(schema)))



@pytest.mark.asyncio
async def test_real_node_bridge_pixel_avatar_stays_private():
    import httpx
    from buildurprofile_agent.providers.cloudflare_pixel_vision import CloudflarePixelVisionProviderV4

    token = "p" * 64
    proc = subprocess.Popen(["node", "apps/agent/tests/fixtures/pixel-bridge-server.mjs"], cwd=ROOT,
                            env={**os.environ, "AGENT_SERVICE_TOKEN": token},
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        line = await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline), timeout=10)
        assert line, proc.stderr.read()
        base = json.loads(line)["baseUrl"]
        config = json.loads((ROOT / "packages/contracts/fixtures/agent-golden.v3.json").read_text())["expected"]["config"]
        config["templateId"] = "pixel-world-v1"
        for section in config["content"]["resume"]["sections"]:
            for key in section["items"]:
                key["supplement"]["images"] = []

        stream = io.BytesIO()
        Image.new("RGB", (512, 512), "#435266").save(stream, format="PNG")
        image_b64 = base64.b64encode(stream.getvalue()).decode()
        requests = []
        choices = {"subject": "usable", "hair_length": "short", "hair_tie": "loose", "bangs": "straight",
                   "hair_color": "blue", "glasses": "none", "headwear": "none", "earwear": "none",
                   "neckwear": "none", "below_shoulder_locks": "visible", "wispy_fringe": "visible",
                   "hair_layers": "face_framing", "clothing_color": "pink"}

        def cloudflare_response(request):
            body = json.loads(request.content)
            assert request.url.path.endswith("/@cf/cloudflare/clef")
            assert len(body["images"]) == 1 and set(body["questions"]) == set(choices)
            requests.append(body["images"][0]["base64"])
            answers = {}
            for key, question in body["questions"].items():
                choice = choices[key]
                answers[key] = {"type": "choice", "choice": choice, "confidence": 1.0,
                                "probabilities": {option: int(option == choice) for option in question["criteria"]}}
            return httpx.Response(200, json={"success": True, "result": {"model": "clef",
                "answers": answers, "usage": {"input_tokens": 100, "output_tokens": 0}}})

        async with (httpx.AsyncClient(base_url=base, trust_env=False) as owner,
                    httpx.AsyncClient(base_url=base, trust_env=False) as other,
                    httpx.AsyncClient(transport=httpx.MockTransport(cloudflare_response)) as cf):
            csrf = (await owner.get("/api/session")).json()["csrfToken"]
            headers = {"x-csrf-token": csrf}
            project = (await owner.post("/api/projects", json={"config": config}, headers=headers)).raise_for_status().json()
            photo = (await owner.post("/api/portraits", json={"dataUrl": f"data:image/png;base64,{image_b64}"},
                                      headers=headers)).raise_for_status().json()
            queued = (await owner.post("/api/generations", json={"config": config, "portraitAssetId": photo["id"],
                                                                "idempotencyKey": "pixel-bridge"},
                                       headers=headers)).raise_for_status().json()
            client = NodeAgentClient(base, token)
            try:
                assert await client.lease("worker_without_clothing") is None
                task = await client.lease("pixel_worker", supports_pixel_clothing_avatar=True)
                assert task and task.id == queued["id"] and task.workflow_version == "python-agent-v11"
                provider = CloudflarePixelVisionProviderV4(account_id="a" * 32, api_token="test-token", http=cf)
                async with postgres_checkpoints() as saver:
                    await process_task(task, client, object(), default_registry(), saver, "pixel_worker",
                                       pixel_clothing_vision=provider)
                    assert len(requests) == 1
                    async for record in saver.alist(None):
                        snapshot = json.dumps(record.checkpoint, default=str)
                        assert image_b64 not in snapshot and requests[0] not in snapshot
                        private_traits = ("hair_length", "bangs", "hair_layers", "below_shoulder_locks",
                                          "wispy_fringe", "clothing_color", "probabilities")
                        assert not any(f'"{field}"' in snapshot for field in private_traits)
            finally:
                await client.close()
            result = (await owner.get(f"/api/generations/{task.id}")).raise_for_status().json()
            assert result["status"] == "SUCCEEDED" and not result.get("projectId")
            url = result["heroArtwork"]["assetUrl"]
            asset = (await owner.get(url)).raise_for_status()
            assert asset.headers["content-type"] == "image/png"
            with Image.open(io.BytesIO(asset.content)) as candidate:
                assert candidate.size == (1254, 1254)
                assert candidate.mode == "RGBA" and candidate.getpixel((0, 0))[3] == 0
                for point in ((657, 513), (477, 1035)):
                    red, green, blue, alpha = candidate.getpixel(point)
                    assert blue > green > red and alpha == 255
                red, green, blue, alpha = candidate.getpixel((600, 1100))
                assert red > blue > green and alpha == 255
                red, green, blue, alpha = candidate.getpixel((621, 477))
                assert red > green > blue and alpha == 255
            await other.get("/api/session")
            assert (await other.get(url)).status_code == 404
            assert (await owner.get(f"/api/projects/{project['id']}")).json() == project
    finally:
        proc.terminate()
        try:
            await asyncio.wait_for(asyncio.to_thread(proc.wait), timeout=5)
        except asyncio.TimeoutError:
            proc.kill()
            await asyncio.to_thread(proc.wait)


@pytest.mark.asyncio
@pytest.mark.parametrize("scan", [False, True])
async def test_resume_bridge_runs_v8_and_commits_source(scan, monkeypatch, tmp_path):
    from buildurprofile_agent import worker
    from buildurprofile_agent.transport.node_api import LeaseLost
    from test_resume_dual import FakeModel, Formatter, make_pdf

    model = FakeModel()
    build = worker.build_dual_resume_graph
    monkeypatch.setattr(worker, "build_dual_resume_graph", lambda *args, **kwargs: build(*args, model=model, **kwargs))
    token = "r" * 64
    pdf_path = tmp_path / "synthetic.pdf"
    pdf_path.write_bytes(make_pdf(scan))
    proc = subprocess.Popen(
        ["node", "apps/agent/tests/fixtures/bridge-server.mjs"], cwd=ROOT,
        env={**os.environ, "AGENT_SERVICE_TOKEN": token,
             "AGENT_TEST_PDF_PATH": str(pdf_path)},
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        line = await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline), timeout=20)
        assert line, proc.stderr.read()
        endpoint = json.loads(line)
        client = NodeAgentClient(endpoint["baseUrl"], token)
        try:
            task = await client.lease_resume("test_resume")
            assert task.workflow_version == "resume-parse-v8" and task.resume_id == endpoint["resumeId"]
            complete = client.complete_resume
            completions = []
            async def record_completion(*args, **kwargs):
                completions.append(await complete(*args, **kwargs))
                return completions[-1]
            monkeypatch.setattr(client, "complete_resume", record_completion)
            async with postgres_checkpoints() as saver:
                await process_resume_task(task, client, Formatter(), default_registry(), saver)
            assert completions == [True]
            assert "vision" in model.calls
            assert ("pdf_text" in model.calls) is (not scan)
            with pytest.raises(LeaseLost):
                await client.resume_source(task)
            assert await client.lease_resume("test_resume") is None
        finally:
            await client.close()
    finally:
        proc.terminate()
        try:
            await asyncio.wait_for(asyncio.to_thread(proc.wait), timeout=10)
        except asyncio.TimeoutError:
            proc.kill()
            await asyncio.to_thread(proc.wait)
