"""Bounded response budget for Graphiti's Gemini relevance scorer.

Graphiti 0.31.1 requests three output tokens. Some newer Gemini models exhaust
that budget before returning a score. Keep upstream ranking behavior while
requiring a usable response rather than silently treating truncation as zero.
"""
import re
from types import SimpleNamespace


class GeminiScoringClient:
    def __init__(self, client, response_tokens=64):
        if not 16 <= response_tokens <= 256:
            raise ValueError("Scoring response budget must be between 16 and 256 tokens.")
        self._client = client
        self._response_tokens = response_tokens
        self.aio = SimpleNamespace(models=self)

    async def generate_content(self, *args, **kwargs):
        config = kwargs.get("config")
        if config is None:
            raise ValueError("Gemini scoring requires an explicit generation configuration.")
        # Copy the SDK configuration so unrelated requests are not mutated.
        kwargs["config"] = config.model_copy(update={"max_output_tokens": self._response_tokens})
        response = await self._client.aio.models.generate_content(*args, **kwargs)
        text = (response.text or "").strip()
        if not re.fullmatch(r"\d{1,3}", text) or not 0 <= int(text) <= 100:
            raise ValueError("Gemini reranking returned no valid 0–100 score. No relevance score was inferred.")
        return response
