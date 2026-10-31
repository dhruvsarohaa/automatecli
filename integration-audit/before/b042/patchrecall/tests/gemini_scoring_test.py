import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from gemini_scoring import GeminiScoringClient


class Config:
    def __init__(self, max_output_tokens=3):
        self.max_output_tokens = max_output_tokens

    def model_copy(self, update):
        return Config(**update)


class FakeModels:
    def __init__(self, text="95", error=None):
        self.text = text
        self.error = error
        self.requests = []

    async def generate_content(self, *args, **kwargs):
        self.requests.append(kwargs)
        if self.error:
            raise self.error
        return SimpleNamespace(text=self.text)


class ScoringTests(unittest.IsolatedAsyncioTestCase):
    async def test_budget_is_bounded_without_mutating_other_requests(self):
        models = FakeModels()
        scorer = GeminiScoringClient(SimpleNamespace(aio=SimpleNamespace(models=models)))
        config = Config()
        result = await scorer.aio.models.generate_content(model="fixture", contents="passage", config=config)
        self.assertEqual(result.text, "95")
        self.assertEqual(config.max_output_tokens, 3)
        self.assertEqual(models.requests[0]["config"].max_output_tokens, 64)
        self.assertEqual(models.requests[0]["contents"], "passage")

    async def test_missing_truncated_or_invalid_scores_fail_explicitly(self):
        for text in [None, "", "Looks relevant", "101", "-1", "95 with explanation"]:
            with self.subTest(text=text):
                scorer = GeminiScoringClient(SimpleNamespace(aio=SimpleNamespace(models=FakeModels(text))))
                with self.assertRaises(ValueError):
                    await scorer.aio.models.generate_content(config=Config())

    async def test_zero_is_valid_and_provider_errors_are_preserved(self):
        scorer = GeminiScoringClient(SimpleNamespace(aio=SimpleNamespace(models=FakeModels("0"))))
        self.assertEqual((await scorer.aio.models.generate_content(config=Config())).text, "0")
        scorer = GeminiScoringClient(SimpleNamespace(aio=SimpleNamespace(models=FakeModels(error=RuntimeError("provider unavailable")))))
        with self.assertRaisesRegex(RuntimeError, "provider unavailable"):
            await scorer.aio.models.generate_content(config=Config())

    def test_unbounded_response_budget_is_rejected(self):
        for budget in [3, 0, 10000]:
            with self.assertRaises(ValueError):
                GeminiScoringClient(None, response_tokens=budget)


if __name__ == "__main__":
    unittest.main()
