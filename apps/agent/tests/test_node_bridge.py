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

from buildurprofile_agent.graphs import resume_parse
from buildurprofile_agent.skills.registry import default_registry
from buildurprofile_agent.providers.openai_images import GeneratedImage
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
                assert task.workflow_version == ("python-agent-v7" if template_id == "pixel-world-v1" else "python-agent-v6")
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
async def test_real_node_bridge_pixel_avatar_stays_private(tmp_path):
    import base64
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
                assert await client.lease("legacy_worker") is None
                assert await client.lease("v8_worker", supports_pixel_layer_avatar=True) is None
                assert await client.lease("v9_worker", supports_pixel_detailed_avatar=True) is None
                assert await client.lease("v10_worker", supports_pixel_layered_hair_avatar=True) is None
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
async def test_real_node_bridge_text_only():
    token = "b" * 64
    proc = subprocess.Popen(["node", "apps/agent/tests/fixtures/bridge-server.mjs"], cwd=ROOT,
                            env={**os.environ, "AGENT_SERVICE_TOKEN": token},
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True)
    try:
        line = await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline), timeout=10)
        if not line:
            raise AssertionError(proc.stderr.read())
        endpoint = json.loads(line)
        client = NodeAgentClient(endpoint["baseUrl"], token)
        try:
            task = await client.lease("python_integration")
            assert task and task.id == endpoint["taskId"]
            await process_task(task, client, object(), default_registry(), MemorySaver(), "python_integration")
            photo_task = await client.lease("python_integration")
            assert photo_task and photo_task.id == endpoint["portraitTaskId"]

            class MockImageProvider:
                calls = 0

                async def edit(self, portrait, recipe, *, task_id):
                    self.calls += 1
                    assert portrait.mime in ("image/png", "image/jpeg", "image/webp")
                    assert recipe["id"] == "lofi-print-anime"
                    output = io.BytesIO()
                    with Image.open(io.BytesIO(portrait.bytes)) as source:
                        source.convert("RGB").resize((1024, 1024), Image.Resampling.LANCZOS).save(output, format="PNG")
                    assert len(output.getvalue()) <= 10 * 1024 * 1024
                    return GeneratedImage(output.getvalue())

            provider = MockImageProvider()
            await process_task(photo_task, client, provider, default_registry(), MemorySaver(), "python_integration")
            assert provider.calls == 1
            assert await client.lease("python_integration") is None
            resume_task = await client.lease_resume("python_resume_integration")
            assert resume_task and resume_task.resume_id == endpoint["resumeId"]
            assert (await client.resume_source(resume_task)).startswith(b"%PDF-")
            assert (await client.resume_plan(resume_task))["version"] == "resume-parse-plan-v1"

            class MockTextModel:
                async def generate_json(self, name, schema, prompt):
                    assert name == "resume_format_v1"
                    assert "Synthetic fixture" in prompt
                    return {"items": [{"anchorId": "a0", "kind": "other",
                                       "title": "Synthetic fixture", "details": "Synthetic fixture",
                                       "confidence": .95}]}

            await process_resume_task(resume_task, client, MockTextModel(), default_registry(),
                                      MemorySaver(), "python_resume_integration")
            from buildurprofile_agent.transport.node_api import LeaseLost
            with pytest.raises(LeaseLost):
                await client.resume_source(resume_task)
            assert await client.lease_resume("python_resume_integration") is None
        finally:
            await client.close()
    finally:
        proc.terminate()
        try:
            await asyncio.wait_for(asyncio.to_thread(proc.wait), timeout=5)
        except asyncio.TimeoutError:
            proc.kill()
            await asyncio.to_thread(proc.wait)


@pytest.mark.asyncio
async def test_real_node_bridge_ocr_private_plan_and_completion(monkeypatch):
    token = "o" * 64
    tsv = ("level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
           "5\t1\t1\t1\t1\t1\t20\t30\t120\t18\t64\tSynthetic fixture\n")
    monkeypatch.setattr(subprocess, "run", lambda *args, **kwargs: type("Result", (), {
        "returncode": 0, "stdout": tsv.encode(), "stderr": b""})())
    proc = subprocess.Popen(["node", "apps/agent/tests/fixtures/bridge-server.mjs"], cwd=ROOT,
                            env={**os.environ, "AGENT_SERVICE_TOKEN": token, "AGENT_TEST_OCR": "1"},
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True)
    try:
        line = await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline), timeout=10)
        assert line, proc.stderr.read()
        endpoint = json.loads(line)
        client = NodeAgentClient(endpoint["baseUrl"], token)
        try:
            task = await client.lease_resume("python_ocr_integration")
            assert task and task.workflow_version == "resume-parse-v5" and task.ocr_pages == [1]

            class MockTextModel:
                async def generate_json(self, name, schema, prompt):
                    assert "Synthetic fixture" in prompt
                    return {"items": [{"anchorId": "a0", "kind": "other",
                        "title": "Synthetic fixture", "details": "Synthetic fixture", "confidence": .95}]}

            await process_resume_task(task, client, MockTextModel(), default_registry(),
                                      MemorySaver(), "python_ocr_integration")
            from buildurprofile_agent.transport.node_api import LeaseLost
            with pytest.raises(LeaseLost):
                await client.resume_source(task)
            assert await client.lease_resume("python_ocr_integration") is None
        finally:
            await client.close()
    finally:
        proc.terminate()
        try:
            await asyncio.wait_for(asyncio.to_thread(proc.wait), timeout=5)
        except asyncio.TimeoutError:
            proc.kill()
            await asyncio.to_thread(proc.wait)


@pytest.mark.asyncio
async def test_resume_transport_keeps_private_protocol_separate_and_fences_old_lease():
    import httpx
    from buildurprofile_agent.transport.node_api import LeaseLost

    requests = []

    def handle(request):
        requests.append(request)
        assert request.url.path.startswith('/_internal/agent/resume-tasks/')
        if request.url.path.endswith('/lease'):
            return httpx.Response(200, json={"id": "parse-task", "leaseToken": "current-lease",
                "workflowVersion": "resume-parse-v2", "resumeId": "resume-one", "fileId": "file-one",
                "pageCount": 1, "uploadedAt": "2026-11-09T00:00:00Z", "expiresAt": "2026-12-09T00:00:00Z"})
        if request.url.path.endswith('/source'):
            assert request.headers['x-agent-lease'] == 'current-lease'
            return httpx.Response(200, content=b'%PDF-synthetic', headers={'content-type': 'application/pdf'})
        if request.url.path.endswith('/plan'):
            assert request.headers['x-agent-lease'] == 'current-lease'
            return httpx.Response(200, json={"version": "resume-parse-plan-v1", "anchors": [
                {"anchorId": "a0", "kind": "other", "page": 1, "text": "Synthetic fixture"}]})
        body = json.loads(request.content)
        if body['leaseToken'] == 'stale':
            return httpx.Response(409, json={'errorCode': 'LEASE_LOST'})
        assert body['leaseToken'] == 'current-lease'
        return httpx.Response(200, json={'ok': True, 'cancelRequested': False})

    async with httpx.AsyncClient(base_url='http://node.test', transport=httpx.MockTransport(handle)) as http:
        client = NodeAgentClient('http://node.test', 's' * 64, http=http)
        task = await client.lease_resume('parse_worker')
        assert task.workflow_version == 'resume-parse-v2'
        assert task.resume_id == 'resume-one' and task.file_id == 'file-one'
        assert (await client.resume_source(task)) == b'%PDF-synthetic'
        assert (await client.resume_plan(task))["anchors"][0]["anchorId"] == "a0"
        assert not (await client.heartbeat_resume(task, stage='extract_layout', progress=10))['cancelRequested']
        source, draft = {'version': 'resume-source-v1'}, {'version': 'resume-draft-v1'}
        assert await client.complete_resume(task, source, draft)
        complete_body = json.loads(requests[-1].content)
        assert complete_body['source'] == source and complete_body['draft'] == draft
        assert await client.fail_resume(task, 'PARSE_FAILED', retryable=True)
        assert await client.ack_cancel_resume(task)
        from dataclasses import replace
        with pytest.raises(LeaseLost):
            await client.heartbeat_resume(replace(task, lease_token='stale'))


@pytest.mark.asyncio
async def test_real_node_v3_bridge_creates_unpaid_project_with_image_references():
    token = 'v' * 64
    proc = subprocess.Popen(['node', 'apps/agent/tests/fixtures/v3-bridge-server.mjs'], cwd=ROOT,
                            env={**os.environ, 'AGENT_SERVICE_TOKEN': token},
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        line = await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline), timeout=10)
        assert line, proc.stderr.read()
        endpoint = json.loads(line)
        client = NodeAgentClient(endpoint['baseUrl'], token)
        try:
            task = await client.lease('v3_integration')
            assert task and task.workflow_version == 'python-agent-v3'
            await process_task(task, client, object(), default_registry(), MemorySaver(), 'v3_integration')
            line = await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline), timeout=10)
            result = json.loads(line)
            golden = json.loads((ROOT / 'packages/contracts/fixtures/agent-golden.v2.json').read_text())
            assert result['config'] == golden['expected']['config']
            assert result['projectId'] and result['projects'] == 1 and result['paid'] == 0
            assert result['config']['content']['resume']['sections'][0]['items'][0]['supplement']['images'][0]['imageId'] == 'image_synthetic'
            assert await client.lease('v3_integration') is None
        finally:
            await client.close()
    finally:
        proc.terminate()
        try:
            await asyncio.wait_for(asyncio.to_thread(proc.wait), timeout=5)
        except asyncio.TimeoutError:
            proc.kill()
            await asyncio.to_thread(proc.wait)


@pytest.mark.asyncio
@pytest.mark.parametrize("variant", ["native", "scan", "blank"])
async def test_real_node_canonical_graph_commits_private_draft(monkeypatch, variant):
    import base64
    from test_canonical_layout import append_pdf_operators, pdf_pages

    ocr = variant != "native"
    env = {**os.environ, "AGENT_SERVICE_TOKEN": "c"*64, "RESUME_CANONICAL_ENABLED": "1", "RESUME_SEMANTIC_ENABLED": "0",
           "AGENT_TEST_OCR": "1" if ocr else "0"}
    ocr_calls = []
    if ocr:
        pdf = pdf_pages([[(20, 200, "Native experience")], []] + ([[]] if variant == "scan" else []))
        if variant == "scan":
            pdf = append_pdf_operators(pdf, 2, b"q 380 0 0 200 10 20 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x00 EI Q")
        env["AGENT_TEST_PDF_BASE64"] = base64.b64encode(pdf).decode()
        tsv = ("level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
               "5\t1\t1\t1\t1\t1\t10\t10\t10\t10\t95\tSynthetic\n")

        def recognize(*args, **kwargs):
            ocr_calls.append(args[0][0])
            return subprocess.CompletedProcess([], 0, tsv.encode(), b"")

        monkeypatch.setattr(subprocess, "run", recognize)
    proc = subprocess.Popen(["node", "apps/agent/tests/fixtures/bridge-server.mjs"], cwd=ROOT,
                            env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        line = await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline), timeout=15)
        endpoint = json.loads(line)
        client = NodeAgentClient(endpoint["baseUrl"], "c"*64)
        try:
            task = await client.lease_resume("canonical_bridge")
            assert task.workflow_version == ("resume-parse-v7" if ocr else "resume-parse-v6")
            if ocr:
                assert task.ocr_pages == ([2, 3] if variant == "scan" else [2])
            assert await client.resume_layout_plan(task) is None

            class Model:
                async def generate_json(self, name, schema, prompt):
                    anchors = json.loads(prompt.split("\n", 1)[1])
                    return {"items": [dict(anchorId=a["anchorId"], kind=a["kind"], title=a["text"],
                                           details="", confidence=1) for a in anchors]}

            graph = resume_parse.build_resume_parse_graph(task, client, Model())
            state = dict(task_id=task.id, file_id=task.file_id, resume_id=task.resume_id,
                         workflow_version=task.workflow_version, stage="queued")
            await graph.graph.ainvoke(state)
            assert graph.source.version == "resume-source-v3"
            expected_pages = {(1, "pdf"), (3, "ocr")} if variant == "scan" else {(1, "pdf")}
            assert {(block.page, block.sourceType) for block in graph.source.blocks} == expected_pages
            snapshot = await client.resume_layout_plan(task)
            assert snapshot["layout"]["fileId"] == task.file_id

            def reject_reextraction(*args, **kwargs):
                pytest.fail("a retry must reuse the persisted layout and plan")

            monkeypatch.setattr(resume_parse, "extract_resume_layout", reject_reextraction)
            retry = resume_parse.build_resume_parse_graph(task, client, Model())
            await retry.graph.ainvoke(state)
            assert retry.source == graph.source
            assert retry.draft == graph.draft
            assert ocr_calls == (["tesseract"] if variant == "scan" else [])
            assert await client.complete_resume(task, retry.source.model_dump(), retry.draft.model_dump(exclude_none=True))
        finally:
            await client.close()
    finally:
        proc.terminate()
        await asyncio.wait_for(asyncio.to_thread(proc.wait), timeout=10)


@pytest.mark.asyncio
@pytest.mark.parametrize('version,grouping', [('resume-parse-v8','0'),('resume-parse-v10','1')])
async def test_real_node_semantic_graph_prepares_compiles_and_commits_source_bound_draft(version,grouping):
    from buildurprofile_agent.providers.text_model import ResumeTextModelError
    token="s"*64
    env={**os.environ,"AGENT_SERVICE_TOKEN":token,"RESUME_CANONICAL_ENABLED":"1","RESUME_SEMANTIC_ENABLED":"1",
         "RESUME_SKILL_GROUPING_ENABLED":grouping,"AGENT_TEST_OCR":"0"}
    proc=subprocess.Popen(["node","apps/agent/tests/fixtures/bridge-server.mjs"],cwd=ROOT,env=env,
                          stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    try:
        endpoint=json.loads(await asyncio.wait_for(asyncio.to_thread(proc.stdout.readline),timeout=15))
        client=NodeAgentClient(endpoint["baseUrl"],token)
        try:
            task=await client.lease_resume("semantic_bridge")
            assert task.workflow_version==version
            assert await client.resume_layout_plan(task) is None
            calls=[];inputs=[]
            original_input=client.resume_structure_input
            async def observe_input(task,layout):
                result=await original_input(task,layout)
                inputs.append(result['version'])
                if version=='resume-parse-v10':assert isinstance(result['skillGroups'],list)
                return result
            client.resume_structure_input=observe_input
            class Offline:
                async def generate_json(self,name,schema,prompt):
                    calls.append(name)
                    raise ResumeTextModelError(reason="NETWORK_ERROR",retryable=True)
            graph=resume_parse.build_resume_parse_graph(task,client,Offline())
            state=dict(task_id=task.id,file_id=task.file_id,resume_id=task.resume_id,
                       workflow_version=task.workflow_version,stage="queued")
            await graph.graph.ainvoke(state)
            assert "resume_structure_v1" in calls
            assert inputs==['resume-structure-input-v2' if version=='resume-parse-v10' else 'resume-structure-input-v1']
            snapshot=await client.resume_layout_plan(task)
            assert snapshot["plan"]["version"]=="resume-parse-plan-v3"
            assert snapshot["plan"]["planning"]==dict(method="rules-fallback",reasonCode="MODEL_UNAVAILABLE")
            assert snapshot["layout"]["fileId"]==task.file_id
            covered=[bid for s in graph.draft.sections for item in s.items for bid in item.sourceBlockIds]
            assert len(covered)==len(set(covered))==len(graph.source.blocks)
            for section in graph.draft.sections:
                for item in section.items:
                    assert not item.included and all(not f.included for f in item.facts)
                    assert item.details==("" if section.kind=="basicInfo" else item.sourceText)
            assert await client.complete_resume(task,graph.source.model_dump(),graph.draft.model_dump(exclude_none=True))
        finally:
            await client.close()
    finally:
        proc.terminate()
        await asyncio.wait_for(asyncio.to_thread(proc.wait),timeout=10)
