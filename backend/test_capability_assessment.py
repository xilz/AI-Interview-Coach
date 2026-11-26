import asyncio
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import main


class CapabilityAssessmentTests(unittest.TestCase):
    def setUp(self):
        self.qa = [{"question": "How did you resolve it?", "answer": "I aligned the team\n and shipped the fix."}]

    def test_quote_validation_normalizes_whitespace_and_discards_invalid(self):
        result = main._validate_capability_assessments([{
            "capability_name": "Collaboration", "jd_requirement": "Align teams", "status": "clearly_demonstrated",
            "evidence": [
                {"question": "How did you resolve it?", "quote": "I aligned the team and shipped", "relevance": "Shows coordination"},
                {"question": "How did you resolve it?", "quote": "Invented result", "relevance": "No"},
                {"question": "How did you resolve it?", "quote": "I aligned the team and shipped", "relevance": "Duplicate"},
            ], "reasoning": "Evidence supports the skill", "improvement_suggestion": None,
        }], self.qa)
        self.assertEqual(len(result[0]["evidence"]), 1)

    def test_all_invalid_evidence_degrades_to_insufficient(self):
        result = main._validate_capability_assessments([{
            "capability_name": "Skill", "jd_requirement": "Requirement", "status": "contradictory_evidence",
            "evidence": [{"question": self.qa[0]["question"], "quote": "How did you resolve it?", "relevance": "bad source"}],
            "reasoning": "Claim", "improvement_suggestion": None,
        }], self.qa)[0]
        self.assertEqual(result["status"], "insufficient_evidence")
        self.assertEqual(result["evidence"], [])

    def test_old_request_skips_capability_and_new_request_calls_it(self):
        with patch.object(main, "analyze_interview", return_value={"qa_pairs": self.qa, "qa_analysis": []}), patch.object(main, "analyze_capabilities") as capability:
            legacy_response = asyncio.run(main.analyze_transcript({"transcript": self.qa[0]["answer"]}))
            self.assertNotIn("capability_assessment_status", legacy_response)
            self.assertNotIn("capability_assessments", legacy_response)
            capability.assert_not_called()
            capability.return_value = []
            response = asyncio.run(main.analyze_transcript({"transcript": self.qa[0]["answer"], "jd": " Role requirement ", "role": "PM", "round": "Case"}))
            self.assertEqual(capability.call_args.args[:3], ("Role requirement", "PM", "Case"))
            self.assertEqual(response["capability_assessments"], [])
            self.assertEqual(response["capability_assessment_status"], "completed")

    def test_capability_failure_is_explicit_and_preserves_general_result(self):
        general = {"qa_pairs": [], "qa_analysis": [{"question": "Q", "answer": "A"}]}
        with patch.object(main, "analyze_interview", return_value=general), patch.object(main, "analyze_capabilities", side_effect=RuntimeError("offline")):
            response = asyncio.run(main.analyze_transcript({"transcript": self.qa[0]["answer"], "jd": "Requirement"}))
        self.assertEqual(response["capability_assessment_status"], "failed")
        self.assertEqual(response["capability_assessments"], [])
        self.assertEqual(response["qa_analysis"], general["qa_analysis"])

    def test_real_capability_path_builds_prompt_and_validates_model_evidence(self):
        import json
        from types import SimpleNamespace
        item = {"capability_name": "Collaboration", "jd_requirement": "Align teams",
                "status": "clearly_demonstrated", "reasoning": "Shows coordination",
                "evidence": [{"question": self.qa[0]["question"],
                              "quote": "I aligned the team", "relevance": "Coordination"}]}
        model_response = SimpleNamespace(status_code=200, output=SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps([item])))]))
        general = {"qa_pairs": self.qa, "qa_analysis": [{"summary": "preserved"}]}
        with patch.object(main, "analyze_interview", return_value=general), patch.object(
                main.dashscope.Generation, "call", return_value=model_response) as call:
            response = asyncio.run(main.analyze_transcript({"transcript": self.qa[0]["answer"], "jd": "Align teams"}))
        call.assert_called_once()
        self.assertIn("speaker_verification 不要输出", call.call_args.kwargs["prompt"])
        self.assertEqual(response["capability_assessment_status"], "completed")
        self.assertEqual(response["capability_assessments"][0]["evidence"], item["evidence"])
        self.assertEqual(response["qa_analysis"], general["qa_analysis"])

    def test_invalid_optional_metadata_is_client_error(self):
        for field in ("jd", "role", "round"):
            response = asyncio.run(main.analyze_transcript({"transcript": self.qa[0]["answer"], field: 4}))
            self.assertEqual(response.status_code, 400)


if __name__ == "__main__":
    unittest.main()
