from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient

import main


def payload():
    return {
        "question": "How should I prepare?",
        "history": [{"role": "assistant", "content": "Previous Journey turn"}],
        "context": {
            "journey": {"id": "journey-1", "name": "Synthetic Journey", "role": "Engineer",
                        "company": "Example", "defaultJd": "Current JD"},
            "eligibleCount": 2, "omitted": True,
            "interviews": [{
                "id": "member-1", "round": "Round 1", "date": "2026-11-20",
                "role": "Engineer", "jd": "Historic JD", "review": "Review",
                "qa": [{"question": "How?", "answer": "I verified routing.", "feedback": "Feedback"}],
            }],
        },
    }


class JourneyCoachTests(TestCase):
    def test_stream_reuses_one_model_call_with_scope_and_previous_turns(self):
        delta = SimpleNamespace(status_code=200, output=SimpleNamespace(choices=[
            SimpleNamespace(message=SimpleNamespace(content="Try a smaller example."))
        ]))
        for count in (1, 2):
            body = payload()
            body["context"]["eligibleCount"] = count
            with self.subTest(count=count), TestClient(main.app) as client, patch.object(
                main.dashscope.Generation, "call", return_value=[delta]
            ) as call:
                response = client.post("/api/journeys/coach", json=body)
            self.assertEqual(response.status_code, 200)
            self.assertIn("event: delta", response.text)
            self.assertIn("event: done", response.text)
            call.assert_called_once()
            self.assertEqual(call.call_args.kwargs["model"], "qwen-plus")
            messages = call.call_args.kwargs["messages"]
            self.assertEqual(messages[1], body["history"][0])
            for term in ("member-1", "Current JD", "Historic JD", "I verified routing.",
                         "只有一场可用时不得做跨轮结论", "omitted", "不得声称完整阅读"):
                self.assertIn(term, messages[0]["content"])

    def test_scope_smuggling_limits_and_empty_context_rejected_before_model_call(self):
        oversized = payload()
        oversized["context"]["interviews"][0]["qa"][0]["answer"] = "汉" * 9000
        oversized_history = payload()
        oversized_history["history"][0]["content"] = "x" * 8001
        invalid = payload()
        invalid["context"]["interviews"] = []
        duplicate = payload()
        duplicate["context"]["interviews"] *= 2
        with TestClient(main.app) as client, patch.object(main.dashscope.Generation, "call") as call:
            for body, status in (
                ({**payload(), "transcript": "different interview"}, 422),
                (oversized, 413), (oversized_history, 413), (invalid, 422), (duplicate, 422),
            ):
                with self.subTest(status=status):
                    self.assertEqual(client.post("/api/journeys/coach", json=body).status_code, status)
            self.assertEqual(client.post("/api/interviews/coach", json=payload()).status_code, 400)
            interview = {"question": "Help?", "reference": "Question 1", "transcript": "Whole interview",
                         "analysis": {"reference_detail": {"question": "How?", "answer": "I tested it."}}}
            self.assertEqual(client.post("/api/interviews/coach", json=interview).status_code, 400)
            call.assert_not_called()

    def test_provider_interruption_emits_safe_error_and_no_done(self):
        with TestClient(main.app) as client, patch.object(
            main.dashscope.Generation, "call", side_effect=RuntimeError("PRIVATE")
        ) as call:
            response = client.post("/api/journeys/coach", json=payload())
        call.assert_called_once()
        self.assertIn("event: error", response.text)
        self.assertNotIn("event: done", response.text)
        self.assertNotIn("PRIVATE", response.text)
