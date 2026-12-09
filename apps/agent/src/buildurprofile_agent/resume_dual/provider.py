"""SiliconFlow requests for the new parser, independent of the formatter chain."""

import asyncio
import json
import logging
import os
import re

from openai import APIConnectionError, APIStatusError, AsyncOpenAI

from buildurprofile_agent.providers.text_model import BASE_URL_BY_PROVIDER, KEY_ENV_BY_PROVIDER

MODEL = "deepseek-ai/DeepSeek-V4.1-Flash"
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

    @classmethod
    def connect(cls, task_id):
        key = os.getenv(KEY_ENV_BY_PROVIDER["siliconflow"])
        if not key:
            raise ModelFailure("CONFIG_MISSING")
        client = AsyncOpenAI(api_key=key, base_url=BASE_URL_BY_PROVIDER["siliconflow"],
                             max_retries=0, timeout=35.0)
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
            response = await self.client.chat.completions.create(
                model=MODEL, response_format={"type": "json_object"}, max_tokens=max_tokens,
                extra_body={"enable_thinking": False},
                messages=[{"role": "system", "content": instructions}, {"role": "user", "content": content}],
            )
        except APIStatusError as error:
            raise ModelFailure(f"HTTP_{error.status_code}",
                               retryable=error.status_code == 429 or error.status_code >= 500) from None
        except (APIConnectionError, asyncio.TimeoutError):
            raise ModelFailure("NETWORK_ERROR", retryable=True) from None
        usage = response.usage
        if usage:
            log.info("resume_parse id=%s node=%s input_tokens=%s output_tokens=%s reasoning_tokens=%s",
                     self.task_id, stage, usage.prompt_tokens, usage.completion_tokens,
                     getattr(usage.completion_tokens_details, "reasoning_tokens", None))
        if not response.choices:
            raise ModelFailure("INVALID_OUTPUT", retryable=True)
        choice = response.choices[0]
        if choice.finish_reason != "stop" or getattr(choice.message, "refusal", None):
            raise ModelFailure(choice.finish_reason or "INVALID_OUTPUT", choice.finish_reason == "length")
        return parse_json(choice.message.content)
