"""SiliconFlow requests for the new parser, independent of the formatter chain."""

import asyncio
import json
import logging
import os
import re

from openai import APIConnectionError, APIStatusError, APITimeoutError, AsyncOpenAI

from buildurprofile_agent.logging_config import event
from buildurprofile_agent.providers.text_model import (
    DEFAULT_RESUME_MODEL, SILICONFLOW_BASE_URL, SILICONFLOW_KEY_ENV,
)

REQUEST_TIMEOUT_SECONDS = 60.0
MODEL_ENV_BY_STAGE = {
    "pdf_text": "RESUME_PDF_TEXT_MODEL",
    "vision": "RESUME_PDF_VISION_MODEL",
    "judge": "RESUME_PDF_JUDGE_MODEL",
}
log = logging.getLogger(__name__)


class ModelFailure(Exception):
    def __init__(self, reason, retryable=False):
        super().__init__(reason)
        self.retryable = retryable


def _unique_object(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return value


def parse_json(content):
    text = (content or "").strip()
    fenced = re.fullmatch(r"```(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n```", text, re.I)
    try:
        return json.loads(fenced[1] if fenced else text, object_pairs_hook=_unique_object)
    except (ValueError, TypeError):
        raise ModelFailure("INVALID_OUTPUT", retryable=True) from None


class SiliconFlowResumeModel:
    def __init__(self, client, task_id):
        self.client = client
        self.task_id = task_id
        self.models = {
            stage: os.getenv(env_name, "").strip() or DEFAULT_RESUME_MODEL
            for stage, env_name in MODEL_ENV_BY_STAGE.items()
        }

    @classmethod
    def connect(cls, task_id):
        key = os.getenv(SILICONFLOW_KEY_ENV)
        if not key:
            raise ModelFailure("CONFIG_MISSING")
        client = AsyncOpenAI(api_key=key, base_url=SILICONFLOW_BASE_URL,
                             max_retries=0, timeout=REQUEST_TIMEOUT_SECONDS)
        return cls(client, task_id)

    async def request(self, stage, instructions, evidence, images=None, max_tokens=8192):
        content = json.dumps(evidence, ensure_ascii=False)
        if images:
            parts = []
            for page, encoded in images.items():
                parts.extend([{"type": "text", "text": f"Page {page}"},
                              {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{encoded}"}}])
            content = [{"type": "text", "text": content}, *parts]
        try:
            async with asyncio.timeout(REQUEST_TIMEOUT_SECONDS):
                response = await self.client.chat.completions.create(
                    model=self.models[stage], response_format={"type": "json_object"}, max_tokens=max_tokens,
                    extra_body={"enable_thinking": False},
                    messages=[{"role": "system", "content": instructions}, {"role": "user", "content": content}],
                )
        except APIStatusError as error:
            raise ModelFailure(f"HTTP_{error.status_code}",
                               retryable=error.status_code == 429 or error.status_code >= 500) from None
        except (APITimeoutError, TimeoutError):
            raise ModelFailure("REQUEST_TIMEOUT", retryable=True) from None
        except APIConnectionError:
            raise ModelFailure("NETWORK_ERROR", retryable=True) from None
        usage = response.usage
        if usage:
            event(log, logging.INFO, "resume_model_usage", task_id=self.task_id, stage=stage,
                  provider="siliconflow", input_tokens=usage.prompt_tokens,
                  output_tokens=usage.completion_tokens,
                  reasoning_tokens=getattr(usage.completion_tokens_details, "reasoning_tokens", None))
        if not response.choices:
            raise ModelFailure("INVALID_OUTPUT", retryable=True)
        choice = response.choices[0]
        if choice.finish_reason != "stop" or getattr(choice.message, "refusal", None):
            code = {"length": "OUTPUT_TRUNCATED", "content_filter": "CONTENT_FILTER"}.get(
                choice.finish_reason, "INVALID_OUTPUT")
            raise ModelFailure(code, retryable=code == "OUTPUT_TRUNCATED")
        return parse_json(choice.message.content)
